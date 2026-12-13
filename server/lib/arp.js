import { execFile } from 'node:child_process';
import dgram from 'node:dgram';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const MAC_RE = /([0-9a-f]{2}[:-]){5}[0-9a-f]{2}/i;
const IP_RE = /\b(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\b/;

export function normalizeMac(raw) {
  if (!raw) return null;
  const hex = raw.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
  if (hex.length !== 12) return null;
  return hex.match(/.{2}/g).join(':');
}

/**
 * Read the OS neighbour cache. This is the single most reliable signal we have:
 * anything with an ARP entry answered an ARP request on this L2 segment, which no
 * amount of ICMP filtering can hide.
 *
 * Windows: `arp -a`  →  "  192.168.1.1           a4-2b-b0-11-22-33     dynamic"
 * Linux:   `ip neigh` →  "192.168.1.1 dev wlan0 lladdr a4:2b:b0:11:22:33 REACHABLE"
 * macOS:   `arp -an`  →  "? (192.168.1.1) at a4:2b:b0:11:22:33 on en0 ifscope [ethernet]"
 */
export async function readArpTable() {
  const attempts = process.platform === 'win32'
    ? [['arp', ['-a']]]
    : [['ip', ['neigh']], ['arp', ['-an']]];

  for (const [cmd, args] of attempts) {
    try {
      const { stdout } = await execFileAsync(cmd, args, {
        timeout: 8000,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      });
      const entries = parseArpOutput(stdout);
      if (entries.length) return entries;
    } catch {
      // Try the next command form.
    }
  }
  return [];
}

export function parseArpOutput(stdout) {
  const out = new Map();
  for (const line of stdout.split(/\r?\n/)) {
    const macMatch = line.match(MAC_RE);
    const ipMatch = line.match(IP_RE);
    if (!macMatch || !ipMatch) continue;
    const mac = normalizeMac(macMatch[0]);
    const ip = ipMatch[1];
    if (!mac || mac === '00:00:00:00:00:00' || mac === 'ff:ff:ff:ff:ff:ff') continue;
    // "static" entries on Windows are multicast/broadcast mappings, not real hosts.
    const isMulticast = (parseInt(mac.slice(0, 2), 16) & 1) === 1;
    if (isMulticast) continue;
    const type = /static/i.test(line) ? 'static' : 'dynamic';
    out.set(ip, { ip, mac, type });
  }
  return [...out.values()];
}

/**
 * Force the kernel to ARP for a batch of addresses by sending them a UDP datagram.
 * The packet itself is meaningless (port 9 = discard); the point is the side effect —
 * to route it, the OS must resolve the target's MAC, which populates the ARP cache
 * even for hosts that drop ICMP and refuse every TCP port.
 */
export async function primeArp(ips, { concurrency = 128, payload = Buffer.from('netscan') } = {}) {
  const socket = dgram.createSocket('udp4');
  socket.on('error', () => {});
  await new Promise((resolve) => socket.bind(resolve));

  let cursor = 0;
  const worker = async () => {
    while (cursor < ips.length) {
      const ip = ips[cursor];
      cursor += 1;
      await new Promise((resolve) => {
        try {
          socket.send(payload, 9, ip, () => resolve());
        } catch {
          resolve();
        }
      });
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, ips.length || 1) }, worker));
  await new Promise((resolve) => socket.close(resolve));
}
