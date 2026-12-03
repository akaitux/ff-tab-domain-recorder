/* global tldts */

"use strict";

const STORAGE_PREFIX = "domainWatch.tab.";
const STOP_ALARM_PREFIX = "domainWatch.stop.";
const RECORDING_LIMIT_MS = 5 * 60 * 1000;
const WRITE_DEBOUNCE_MS = 300;
const tabStorage = browser.storage.session;

const tabCache = new Map();
const tabMutationQueues = new Map();
const persistTimers = new Map();
const dirtyTabs = new Set();
const pendingRequests = new Map();

let storageWriteQueue = Promise.resolve();
function storageKey(tabId) {
  return `${STORAGE_PREFIX}${tabId}`;
}

function emptyTabData(tabId) {
  return {
    tabId,
    pageUrl: "",
    pageDomain: "",
    startedAt: null,
    stoppedAt: null,
    totalRequests: 0,
    domains: Object.create(null)
  };
}

function sanitizePageUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.origin !== "null") return url.origin;
    return url.protocol === "file:" ? "file://" : url.protocol;
  } catch {
    return "";
  }
}

function parseTarget(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!url.hostname) return null;

    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    const domain =
      tldts.getDomain(host, { allowPrivateDomains: true }) || host;

    return {
      host,
      domain,
      scheme: url.protocol.replace(":", "")
    };
  } catch {
    return null;
  }
}

async function readTab(tabId) {
  if (tabCache.has(tabId)) {
    return tabCache.get(tabId);
  }

  const key = storageKey(tabId);
  const stored = await tabStorage.get(key);
  const data = stored[key] ?? emptyTabData(tabId);
  Object.setPrototypeOf(data.domains, null);
  for (const domain of Object.values(data.domains)) {
    Object.setPrototypeOf(domain.hosts, null);
  }
  tabCache.set(tabId, data);
  return data;
}

function queueStorageWrite(task) {
  const operation = storageWriteQueue
    .catch(() => {})
    .then(task);

  storageWriteQueue = operation.catch(error => {
    console.error("Tab Domain Recorder storage error:", error);
  });

  return operation;
}

function queueTabMutation(tabId, task) {
  const previous = tabMutationQueues.get(tabId) || Promise.resolve();
  const operation = previous
    .catch(error => {
      console.error(`Tab Domain Recorder tab ${tabId} update error:`, error);
    })
    .then(task);

  tabMutationQueues.set(tabId, operation);

  const clearQueue = () => {
    if (tabMutationQueues.get(tabId) === operation) {
      tabMutationQueues.delete(tabId);
    }
  };

  operation.then(clearQueue, clearQueue);
  return operation;
}

function cancelScheduledPersist(tabId) {
  const timer = persistTimers.get(tabId);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    persistTimers.delete(tabId);
  }
}

async function persistTab(tabId) {
  persistTimers.delete(tabId);

  if (!dirtyTabs.has(tabId) || !tabCache.has(tabId)) return;

  dirtyTabs.delete(tabId);
  const snapshot = structuredClone(tabCache.get(tabId));
  let writeFailed = false;

  try {
    await queueStorageWrite(() =>
      tabStorage.set({ [storageKey(tabId)]: snapshot })
    );
  } catch (error) {
    dirtyTabs.add(tabId);
    writeFailed = true;
    throw error;
  } finally {
    if (
      !writeFailed &&
      dirtyTabs.has(tabId) &&
      !persistTimers.has(tabId)
    ) {
      schedulePersist(tabId);
    }
  }
}

function schedulePersist(tabId) {
  dirtyTabs.add(tabId);

  // Keep the first timer instead of postponing it for every request. This
  // guarantees periodic snapshots even on pages with continuous traffic.
  if (persistTimers.has(tabId)) return;

  persistTimers.set(
    tabId,
    window.setTimeout(() => {
      persistTab(tabId).catch(error => {
        console.error(`Tab Domain Recorder could not save tab ${tabId}:`, error);
      });
    }, WRITE_DEBOUNCE_MS)
  );
}

async function persistTabImmediately(tabId) {
  cancelScheduledPersist(tabId);
  dirtyTabs.delete(tabId);

  const data = tabCache.get(tabId);
  if (!data) return;

  const snapshot = structuredClone(data);
  await queueStorageWrite(() =>
    tabStorage.set({ [storageKey(tabId)]: snapshot })
  );
}

function isRecording(data) {
  return data.startedAt !== null && data.stoppedAt === null;
}

function updateBadge(data) {
  const count = Object.keys(data.domains).length;
  browser.browserAction.setBadgeText({
    tabId: data.tabId,
    text: isRecording(data) ? (count ? String(count) : "REC") : ""
  }).catch(() => {});
}

async function saveRecordingState(data) {
  tabCache.set(data.tabId, data);
  await persistTabImmediately(data.tabId);
  updateBadge(data);
}

async function stopExpiredRecording(data) {
  if (!isRecording(data)) return data;

  const deadline = data.startedAt + RECORDING_LIMIT_MS;
  if (Date.now() < deadline) return data;

  const stopped = { ...data, stoppedAt: deadline };
  forgetRequests(data.tabId);
  await saveRecordingState(stopped);
  await browser.alarms.clear(STOP_ALARM_PREFIX + data.tabId);
  return stopped;
}

browser.alarms.onAlarm.addListener(({ name }) => {
  if (!name.startsWith(STOP_ALARM_PREFIX)) return;
  const tabId = Number(name.slice(STOP_ALARM_PREFIX.length));
  if (!Number.isInteger(tabId)) return;

  return queueTabMutation(tabId, async () => {
    await stopExpiredRecording(await readTab(tabId));
  }).catch(error => {
    console.error(`Tab Domain Recorder could not stop tab ${tabId} automatically:`, error);
  });
});

function recordRequest(details) {
  if (details.tabId < 0) return;

  queueTabMutation(details.tabId, async () => {
    const data = await readTab(details.tabId);
    const timestamp = details.timeStamp ?? Date.now();
    if (
      !isRecording(data) ||
      timestamp < data.startedAt ||
      timestamp >= data.startedAt + RECORDING_LIMIT_MS
    ) return;

    const target = parseTarget(details.url);
    if (!target) return;

    if (details.type === "main_frame") {
      data.pageUrl = sanitizePageUrl(details.url);
      data.pageDomain = target.domain;
    }

    const domainRecord = data.domains[target.domain] || {
      name: target.domain,
      count: 0,
      firstSeen: timestamp,
      lastSeen: timestamp,
      hosts: Object.create(null),
      types: {},
      schemes: {}
    };

    domainRecord.count += 1;
    domainRecord.lastSeen = timestamp;
    domainRecord.types[details.type] =
      (domainRecord.types[details.type] || 0) + 1;
    domainRecord.schemes[target.scheme] =
      (domainRecord.schemes[target.scheme] || 0) + 1;

    const hostRecord = domainRecord.hosts[target.host] || {
      name: target.host,
      count: 0,
      types: {}
    };

    hostRecord.count += 1;
    hostRecord.types[details.type] =
      (hostRecord.types[details.type] || 0) + 1;

    if (details.requestId) {
      pendingRequests.set(details.requestId, {
        tabId: details.tabId, url: details.url, startedAt: data.startedAt
      });
    }

    domainRecord.hosts[target.host] = hostRecord;
    data.domains[target.domain] = domainRecord;
    data.totalRequests += 1;
    schedulePersist(details.tabId);
    updateBadge(data);
  }).catch(error => {
    console.error("Tab Domain Recorder could not record a request:", error);
  });
}

// Firefox can wake the background page and restore a recording from session storage.
browser.webRequest.onBeforeRequest.addListener(recordRequest, { urls: ["<all_urls>"] });

function recordResponse(details) {
  if (details.tabId < 0) return;
  return queueTabMutation(details.tabId, async () => {
    const pending = pendingRequests.get(details.requestId);
    pendingRequests.delete(details.requestId);
    if (!pending || pending.tabId !== details.tabId || pending.url !== details.url) return;
    const data = await readTab(details.tabId);
    const timestamp = details.timeStamp ?? Date.now();
    if (!isRecording(data) || pending.startedAt !== data.startedAt ||
        timestamp < data.startedAt || timestamp >= data.startedAt + RECORDING_LIMIT_MS) return;
    // A proxy endpoint must not be presented as the destination domain's IP.
    if (details.proxyInfo && details.proxyInfo.type !== "direct") return;
    const ip = normalizeIP(details.ip);
    if (!ip) return;
    const target = parseTarget(details.url);
    const host = target && data.domains[target.domain]?.hosts[target.host];
    if (!host) return;
    host.ips ??= Object.create(null);
    host.ips[ip] = (host.ips[ip] || 0) + 1;
    schedulePersist(details.tabId);
  }).catch(error => {
    console.error("Tab Domain Recorder could not record an IP:", error);
  });
}

browser.webRequest.onResponseStarted.addListener(recordResponse, { urls: ["<all_urls>"] });
browser.webRequest.onBeforeRedirect.addListener(recordResponse, { urls: ["<all_urls>"] });

function forgetRequests(tabId) {
  for (const [id, request] of pendingRequests) {
    if (request.tabId === tabId) pendingRequests.delete(id);
  }
}

function finishRequest(details) {
  if (details.tabId < 0) return;
  return queueTabMutation(details.tabId, () => { pendingRequests.delete(details.requestId); });
}

browser.webRequest.onCompleted.addListener(finishRequest, { urls: ["<all_urls>"] });
browser.webRequest.onErrorOccurred.addListener(finishRequest, { urls: ["<all_urls>"] });

browser.tabs.onRemoved.addListener(tabId => {
  queueTabMutation(tabId, async () => {
    forgetRequests(tabId);
    cancelScheduledPersist(tabId);
    dirtyTabs.delete(tabId);
    tabCache.delete(tabId);
    await browser.alarms.clear(STOP_ALARM_PREFIX + tabId);
    await queueStorageWrite(() =>
      tabStorage.remove(storageKey(tabId))
    );
  }).catch(error => {
    console.error(`Tab Domain Recorder could not remove tab ${tabId}:`, error);
  });
});

browser.runtime.onMessage.addListener(message => {
  if (!Number.isInteger(message?.tabId)) return undefined;
  const { tabId, type } = message;
  if (!["getTabData", "startRecording", "stopRecording", "clearTabData"].includes(type)) {
    return undefined;
  }

  return queueTabMutation(tabId, async () => {
    const existing = await stopExpiredRecording(await readTab(tabId));
    let data = existing;

    if (type === "startRecording" && !isRecording(existing)) {
      const tab = await browser.tabs.get(tabId);
      data = emptyTabData(tabId);
      data.startedAt = Date.now();
      data.pageUrl = sanitizePageUrl(tab.url);
      data.pageDomain = parseTarget(tab.url)?.domain ?? "";
    } else if (type === "stopRecording" && isRecording(existing)) {
      data = { ...existing, stoppedAt: Math.min(Date.now(), existing.startedAt + RECORDING_LIMIT_MS) };
    } else if (type === "clearTabData" && !isRecording(existing)) {
      data = emptyTabData(tabId);
    }

    if (data !== existing) {
      forgetRequests(tabId);
      await saveRecordingState(data);
      if (isRecording(data)) {
        await browser.alarms.create(STOP_ALARM_PREFIX + tabId, {
          when: data.startedAt + RECORDING_LIMIT_MS
        });
      } else if (isRecording(existing)) {
        await browser.alarms.clear(STOP_ALARM_PREFIX + tabId);
      }
    }

    return data;
  });
});
