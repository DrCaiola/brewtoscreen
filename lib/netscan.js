// Small helpers for finding things on the local network by probing a TCP port.

import net from 'node:net';
import os from 'node:os';

export function localSubnets() {
  const out = [];
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const i of ifaces ?? []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      const base = i.address.split('.').slice(0, 3).join('.');
      if (!out.some((s) => s.base === base)) out.push({ base, self: i.address });
    }
  }
  return out;
}

// Resolves { host, banner } if the port accepts a connection, else null.
// With readBanner, waits briefly for the first line the server sends (SSH does).
export function probePort(host, port, { timeoutMs = 900, readBanner = false } = {}) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let banner = '';
    let connected = false;
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(connected ? { host, banner: banner.split('\n')[0].trim() } : null);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => {
      connected = true;
      if (!readBanner) return done();
      sock.setTimeout(1500);
    });
    sock.on('data', (d) => { banner += d.toString('latin1'); if (banner.includes('\n')) done(); });
    sock.once('timeout', done);
    sock.once('error', done);
    sock.connect(port, host);
  });
}

// Every host on this machine's /24 networks with `port` open, except itself.
export async function scanPort(port, opts = {}) {
  const found = [];
  for (const { base, self } of localSubnets()) {
    const hosts = [];
    for (let n = 1; n < 255; n++) { const h = `${base}.${n}`; if (h !== self) hosts.push(h); }
    for (let i = 0; i < hosts.length; i += 48) {
      const results = await Promise.all(hosts.slice(i, i + 48).map((h) => probePort(h, port, opts)));
      for (const r of results) if (r) found.push(r);
    }
  }
  return found.sort((a, b) => a.host.localeCompare(b.host, undefined, { numeric: true }));
}
