import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Convert a dotted-quad IPv4 string to a uint32. */
export function ipToInt(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    const v = Number(p);
    if (!Number.isInteger(v) || v < 0 || v > 255) return null;
    n = (n * 256) + v;
  }
  return n >>> 0;
}

/** Convert a uint32 back to a dotted-quad IPv4 string. */
export function intToIp(n) {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

/** Count the leading 1-bits of a dotted-quad netmask. */
export function maskToPrefix(mask) {
  const n = ipToInt(mask);
  if (n === null) return null;
  let bits = 0;
  for (let i = 31; i >= 0; i -= 1) {
    if ((n >>> i) & 1) bits += 1;
    else break;
  }
  return bits;
}

export function prefixToMask(prefix) {
  if (prefix === 0) return '0.0.0.0';
  return intToIp(((0xffffffff << (32 - prefix)) >>> 0));
}

/**
 * Every usable IPv4 interface on this machine, annotated with its subnet.
 * Loopback and link-local (169.254/16) addresses are excluded — nothing to scan there.
 */
export function localInterfaces() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const a of addrs || []) {
      const family = typeof a.family === 'string' ? a.family : `IPv${a.family}`;
      if (family !== 'IPv4' || a.internal) continue;
      if (a.address.startsWith('169.254.')) continue;
      const prefix = maskToPrefix(a.netmask);
      if (prefix === null || prefix < 8) continue;
      const ipInt = ipToInt(a.address);
      const maskInt = ipToInt(a.netmask);
      const network = (ipInt & maskInt) >>> 0;
      const broadcast = (network | (~maskInt >>> 0)) >>> 0;
      out.push({
        name,
        address: a.address,
        netmask: a.netmask,
        mac: (a.mac || '').toLowerCase(),
        prefix,
        cidr: `${intToIp(network)}/${prefix}`,
        network: intToIp(network),
        broadcast: intToIp(broadcast),
        hostCount: Math.max(0, broadcast - network - 1),
      });
    }
  }
  return out;
}

/**
 * The interface most likely carrying real LAN traffic: prefer a /16..(/30) private
 * subnet with a plausible host count, and prefer Wi-Fi/Ethernet names over virtual
 * adapters (Hyper-V, WSL, VirtualBox and friends all show up here too).
 */
export function primaryInterface(ifaces = localInterfaces()) {
  const score = (i) => {
    let s = 0;
    if (isPrivate(i.address)) s += 100;
    if (i.prefix >= 22 && i.prefix <= 30) s += 50;
    else if (i.prefix >= 16) s += 20;
    const n = i.name.toLowerCase();
    if (/(wi-?fi|wlan|wireless|ethernet|eth\d|en\d|local area)/.test(n)) s += 40;
    if (/(vethernet|hyper-v|vmware|virtualbox|vbox|wsl|docker|loopback|tailscale|zerotier|tap|tun)/.test(n)) s -= 80;
    return s;
  };
  return [...ifaces].sort((a, b) => score(b) - score(a))[0] || null;
}

export function isPrivate(ip) {
  const n = ipToInt(ip);
  if (n === null) return false;
  return (
    (n >= ipToInt('10.0.0.0') && n <= ipToInt('10.255.255.255')) ||
    (n >= ipToInt('172.16.0.0') && n <= ipToInt('172.31.255.255')) ||
    (n >= ipToInt('192.168.0.0') && n <= ipToInt('192.168.255.255'))
  );
}

/**
 * Expand a subnet into its usable host addresses.
 * `maxHosts` guards against someone pointing this at a /8 — we cap and report truncation.
 */
export function enumerateHosts(cidr, maxHosts = 1024) {
  const [base, prefixStr] = cidr.split('/');
  const prefix = Number(prefixStr);
  const baseInt = ipToInt(base);
  if (baseInt === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    throw new Error(`Invalid CIDR: ${cidr}`);
  }
  const maskInt = ipToInt(prefixToMask(prefix));
  const network = (baseInt & maskInt) >>> 0;
  const broadcast = (network | (~maskInt >>> 0)) >>> 0;

  if (prefix >= 31) {
    const hosts = [];
    for (let n = network; n <= broadcast; n += 1) hosts.push(intToIp(n >>> 0));
    return { hosts, truncated: false, total: hosts.length };
  }

  const total = broadcast - network - 1;
  const hosts = [];
  for (let n = network + 1; n < broadcast && hosts.length < maxHosts; n += 1) {
    hosts.push(intToIp(n >>> 0));
  }
  return { hosts, truncated: total > hosts.length, total };
}

/**
 * The actual default gateway, read from the routing table.
 * Guessing `.1` is wrong often enough to matter — plenty of ISP routers sit at .254.
 */
export async function defaultGateway(iface) {
  const attempts = process.platform === 'win32'
    ? [['netstat', ['-rn']], ['route', ['print', '-4']]]
    : [['ip', ['route', 'show', 'default']], ['netstat', ['-rn']]];

  for (const [cmd, args] of attempts) {
    try {
      const { stdout } = await execFileAsync(cmd, args, {
        timeout: 6000, windowsHide: true, maxBuffer: 2 * 1024 * 1024,
      });
      const gw = parseGateway(stdout, iface);
      if (gw) return gw;
    } catch {
      // Try the next command form.
    }
  }
  // Last resort: the .1 convention.
  return intToIp((ipToInt(iface.network) + 1) >>> 0);
}

export function parseGateway(stdout, iface) {
  const maskInt = ipToInt(iface.netmask);
  const netInt = ipToInt(iface.network);
  const onSubnet = (ip) => {
    const n = ipToInt(ip);
    return n !== null && ((n & maskInt) >>> 0) === netInt && ip !== iface.address;
  };

  for (const line of stdout.split(/\r?\n/)) {
    // Linux: "default via 192.168.1.254 dev wlan0"
    const via = line.match(/default\s+via\s+(\d{1,3}(?:\.\d{1,3}){3})/i);
    if (via && onSubnet(via[1])) return via[1];

    // Windows netstat -rn / route print: "0.0.0.0  0.0.0.0  192.168.1.254  192.168.1.224  35"
    // macOS/BSD netstat -rn:        "default  192.168.1.254  UGSc  en0"
    const trimmed = line.trim();
    if (!/^(0\.0\.0\.0|default)\b/i.test(trimmed)) continue;
    const ips = trimmed.match(/\d{1,3}(?:\.\d{1,3}){3}/g) || [];
    for (const ip of ips) {
      if (ip === '0.0.0.0' || ip === '255.255.255.255') continue;
      if (onSubnet(ip)) return ip;
    }
  }
  return null;
}
