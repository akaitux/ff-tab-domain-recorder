const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const context = vm.createContext({ URL });
vm.runInContext(fs.readFileSync(path.join(__dirname, "../network.js"), "utf8"), context);
const { normalizeIP, networkRows } = context;

test("validates and normalizes IPv4 and IPv6", () => {
  assert.equal(normalizeIP("203.0.113.17"), "203.0.113.17");
  assert.equal(normalizeIP("2001:0DB8:0:0::1"), "2001:db8::1");
  for (const value of [undefined, "", "999.1.1.1", "127.1", "example.com", "1:2:3", "::1]/path"]) {
    assert.equal(normalizeIP(value), null);
  }
});

test("groups observed IPv4 into /24 and keeps IPv6 only in the IP view", () => {
  const data = { pageDomain: "example.com", domains: {
    "example.com": { name: "example.com", hosts: {
      a: { name: "a.example.com", ips: { "203.0.113.17": 2, "2001:db8::1": 1 } },
      b: { name: "b.example.com", ips: { "203.0.113.17": 1, "203.0.113.90": 4, "203.0.114.1": 1 } },
      legacy: { name: "legacy.example.com" }
    } }
  } };
  const ips = networkRows(data);
  assert.equal(ips.length, 4);
  assert.equal(ips.find(row => row.name === "203.0.113.17").count, 3);
  const subnets = networkRows(data, true);
  assert.equal(subnets.length, 2);
  const row = subnets.find(row => row.name === "203.0.113.0/24");
  assert.equal(row.count, 7);
  assert.equal(row.hosts.join(","), "a.example.com,b.example.com");
  assert.equal(row.addresses.length, 2);
  assert.equal(row.firstParty, true);
  assert.equal(networkRows(null).length, 0);
});
