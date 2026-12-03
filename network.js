"use strict";

function normalizeIP(value) {
  if (typeof value !== "string" || !value) return null;
  if (value.includes(":")) {
    if (!/^[0-9a-f:.]+$/i.test(value)) return null;
    try {
      const host = new URL(`http://[${value}]/`).hostname;
      return host.slice(1, -1);
    } catch {
      return null;
    }
  }
  const parts = value.split(".");
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return null;
  return parts.map(Number).join(".");
}

function networkRows(data, subnets = false) {
  const rows = new Map();
  for (const domain of Object.values(data?.domains || {})) {
    for (const host of Object.values(domain.hosts || {})) {
      for (const [address, count] of Object.entries(host.ips || {})) {
        const ip = normalizeIP(address);
        if (!ip || (subnets && ip.includes(":"))) continue;
        const name = subnets ? `${ip.split(".").slice(0, 3).join(".")}.0/24` : ip;
        if (!rows.has(name)) rows.set(name, {
          name, count: 0, hosts: new Set(), addresses: new Set(), firstParty: false
        });
        const row = rows.get(name);
        row.count += count;
        row.hosts.add(host.name);
        row.addresses.add(ip);
        row.firstParty ||= domain.name === data.pageDomain;
      }
    }
  }
  return Array.from(rows.values(), row => ({
    ...row,
    hosts: Array.from(row.hosts).sort(),
    addresses: Array.from(row.addresses).sort()
  }));
}
