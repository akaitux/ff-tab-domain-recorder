const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const scripts = ["vendor/tldts.umd.min.js", "network.js", "background.js"].map(file =>
  new vm.Script(fs.readFileSync(path.join(root, file), "utf8"), { filename: file })
);

function launchBackground(stored = {}, alarms = new Map(), now = Date.now) {
  let onRequest;
  let onResponse;
  let onRedirect;
  let onCompleted;
  let onError;
  let onMessage;
  let onRemoved;
  let onAlarm;
  const browser = {
    storage: {
      session: {
        get: async key => ({ [key]: structuredClone(stored[key]) }),
        set: async values => Object.assign(stored, structuredClone(values)),
        remove: async key => delete stored[key]
      }
    },
    alarms: {
      create: (name, { when }) => alarms.set(name, when),
      clear: async name => alarms.delete(name),
      onAlarm: { addListener: listener => { onAlarm = listener; } }
    },
    browserAction: { setBadgeText: async () => {} },
    tabs: {
      get: async () => ({ url: "https://shop.example.com/path?private=1" }),
      onRemoved: { addListener: listener => { onRemoved = listener; } }
    },
    webRequest: {
      onBeforeRequest: { addListener: listener => { onRequest = listener; } },
      onResponseStarted: { addListener: listener => { onResponse = listener; } },
      onBeforeRedirect: { addListener: listener => { onRedirect = listener; } },
      onCompleted: { addListener: listener => { onCompleted = listener; } },
      onErrorOccurred: { addListener: listener => { onError = listener; } }
    },
    runtime: { onMessage: { addListener: listener => { onMessage = listener; } } }
  };

  const context = vm.createContext({
    browser, URL, structuredClone, console, Date: { now },
    window: { setTimeout, clearTimeout }
  });
  for (const script of scripts) script.runInContext(context);

  return {
    before: details => onRequest(details),
    response: details => onResponse(details),
    redirect: details => onRedirect(details),
    complete: details => onCompleted(details),
    error: details => onError(details),
    send: (type, tabId) => onMessage({ type, tabId }),
    close: tabId => onRemoved(tabId),
    fireAlarm: name => {
      alarms.delete(name);
      return onAlarm({ name });
    },
    request: (tabId, url, type = "fetch", timeStamp = now()) =>
      onRequest({ tabId, url, type, timeStamp })
  };
}

test("records independently across navigation and freezes results after Stop", async () => {
  const { send, request } = launchBackground();
  request(1, "https://before.example.com/");
  const first = await send("startRecording", 1);
  assert.equal(first.pageUrl, "https://shop.example.com");
  request(1, "https://late.example.com/", "fetch", first.startedAt - 1);
  request(2, "https://unrecorded.example.com/");
  request(1, "https://api.example.com/");
  await send("startRecording", 2);
  request(1, "https://shop.example.com/next", "main_frame");
  request(1, "https://cdn.example.com/");
  request(2, "https://other.net/");
  const stopped = await send("stopRecording", 1);
  request(1, "https://after.example.com/");
  request(2, "https://other.net/more");
  assert.ok(stopped.stoppedAt >= first.startedAt);
  assert.equal((await send("getTabData", 1)).totalRequests, 3);
  assert.deepEqual(Object.keys(stopped.domains["example.com"].hosts),
    ["api.example.com", "shop.example.com", "cdn.example.com"]);
  assert.equal((await send("stopRecording", 2)).totalRequests, 2);
  assert.equal((await send("startRecording", 1)).totalRequests, 0);
});

test("restores a recording after background restart and removes it when the tab closes", async () => {
  const stored = {};
  await launchBackground(stored).send("startRecording", 1);
  const { send, request, close } = launchBackground(stored);
  request(1, "https://img.shop.co.uk/foo");
  const stopped = await send("stopRecording", 1);
  assert.equal(stopped.domains["shop.co.uk"].count, 1);
  close(1);
  assert.equal((await send("getTabData", 1)).startedAt, null);
  assert.equal(Object.keys(stored).length, 0);
});

test("stops after five minutes even when the background restarts and the alarm is late", async () => {
  const stored = {};
  const alarms = new Map();
  let time = 1000;
  const now = () => time;
  const first = launchBackground(stored, alarms, now);
  const { startedAt } = await first.send("startRecording", 1);
  time += 1000;
  await first.send("startRecording", 2);
  const deadline = startedAt + 5 * 60 * 1000;
  assert.equal(alarms.get("domainWatch.stop.1"), deadline);

  const { send, request, fireAlarm } = launchBackground(stored, alarms, now);
  time = deadline + 500;
  request(1, "https://before.example.com/", "fetch", deadline - 1);
  request(1, "https://late.example.com/", "fetch", deadline);
  request(2, "https://other.net/");
  await fireAlarm("domainWatch.stop.1");

  assert.equal(stored["domainWatch.tab.1"].stoppedAt, deadline);
  const stopped = await send("getTabData", 1);
  assert.deepEqual(Object.keys(stopped.domains["example.com"].hosts), ["before.example.com"]);
  assert.equal((await send("getTabData", 2)).stoppedAt, null);
  assert.equal((await send("stopRecording", 2)).totalRequests, 1);
  assert.equal(alarms.size, 0);
});


test("collects response IPs once without changing request counts, including redirects", async () => {
  const app = launchBackground();
  const { startedAt } = await app.send("startRecording", 1);
  const details = { tabId: 1, requestId: "r1", url: "https://api.example.com/", type: "fetch", timeStamp: startedAt };
  app.before(details);
  await app.redirect({ ...details, ip: "203.0.113.17" });
  const next = { ...details, url: "https://cdn.example.net/" };
  app.before(next);
  await app.response({ ...next, ip: "2001:0db8::1" });
  await app.response({ ...next, ip: "2001:db8::1" });
  const data = await app.send("stopRecording", 1);
  assert.equal(data.totalRequests, 2);
  assert.equal(data.domains["example.com"].hosts["api.example.com"].ips["203.0.113.17"], 1);
  assert.equal(data.domains["example.net"].hosts["cdn.example.net"].ips["2001:db8::1"], 1);
});

test("omits missing, invalid, proxied, untracked, failed and stopped responses", async () => {
  let time = 1000;
  const app = launchBackground({}, new Map(), () => time);
  await app.send("startRecording", 1);
  const base = { tabId: 1, url: "https://api.example.com/", type: "fetch", timeStamp: time };
  for (const [requestId, extra] of Object.entries({ missing: {}, invalid: { ip: "999.1.1.1" }, proxy: { ip: "203.0.113.1", proxyInfo: { type: "socks" } } })) {
    app.before({ ...base, requestId });
    await app.response({ ...base, requestId, ...extra });
  }
  await app.response({ ...base, requestId: "unknown", ip: "203.0.113.1" });
  app.before({ ...base, requestId: "failed" });
  await app.error({ ...base, requestId: "failed" });
  await app.response({ ...base, requestId: "failed", ip: "203.0.113.1" });
  app.before({ ...base, requestId: "late" });
  await app.send("stopRecording", 1);
  await app.response({ ...base, requestId: "late", ip: "203.0.113.1" });
  assert.equal((await app.send("getTabData", 1)).domains["example.com"].hosts["api.example.com"].ips, undefined);
  time++;
  await app.send("startRecording", 1);
  await app.response({ ...base, requestId: "late", ip: "203.0.113.1" });
  assert.equal((await app.send("getTabData", 1)).totalRequests, 0);
});

test("persists collected IPs across background restarts", async () => {
  const stored = {};
  const app = launchBackground(stored);
  const { startedAt } = await app.send("startRecording", 1);
  const details = { tabId: 1, requestId: "r", url: "https://api.example.com/", type: "fetch", timeStamp: startedAt };
  app.before(details);
  await app.response({ ...details, ip: "203.0.113.17" });
  await app.send("stopRecording", 1);
  const data = await launchBackground(stored).send("getTabData", 1);
  assert.equal(data.domains["example.com"].hosts["api.example.com"].ips["203.0.113.17"], 1);
});
