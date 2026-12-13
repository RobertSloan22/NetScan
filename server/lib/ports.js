import net from 'node:net';

/**
 * Ports that answer often enough to be worth probing, each tagged with what its
 * presence implies. The classifier reads these tags rather than raw port numbers.
 */
export const PORT_CATALOG = [
  { port: 21, name: 'ftp', hint: 'nas' },
  { port: 22, name: 'ssh', hint: 'unix' },
  { port: 23, name: 'telnet', hint: 'embedded' },
  { port: 25, name: 'smtp', hint: 'server' },
  { port: 53, name: 'dns', hint: 'router' },
  { port: 80, name: 'http', hint: 'web' },
  { port: 111, name: 'rpcbind', hint: 'unix' },
  { port: 135, name: 'msrpc', hint: 'windows' },
  { port: 139, name: 'netbios-ssn', hint: 'windows' },
  { port: 143, name: 'imap', hint: 'server' },
  { port: 443, name: 'https', hint: 'web' },
  { port: 445, name: 'smb', hint: 'windows' },
  { port: 515, name: 'lpd', hint: 'printer' },
  { port: 548, name: 'afp', hint: 'apple' },
  { port: 554, name: 'rtsp', hint: 'camera' },
  { port: 631, name: 'ipp', hint: 'printer' },
  { port: 993, name: 'imaps', hint: 'server' },
  { port: 1400, name: 'sonos', hint: 'media' },
  { port: 1433, name: 'mssql', hint: 'server' },
  { port: 1723, name: 'pptp', hint: 'router' },
  { port: 1883, name: 'mqtt', hint: 'iot' },
  { port: 2049, name: 'nfs', hint: 'nas' },
  { port: 2323, name: 'telnet-alt', hint: 'iot' },
  { port: 3000, name: 'http-dev', hint: 'web' },
  { port: 3306, name: 'mysql', hint: 'server' },
  { port: 3389, name: 'rdp', hint: 'windows' },
  { port: 4370, name: 'hikvision', hint: 'camera' },
  { port: 5000, name: 'upnp-http', hint: 'nas' },
  { port: 5001, name: 'synology-https', hint: 'nas' },
  { port: 5060, name: 'sip', hint: 'voip' },
  { port: 5353, name: 'mdns', hint: 'apple' },
  { port: 5432, name: 'postgres', hint: 'server' },
  { port: 5555, name: 'adb', hint: 'android' },
  { port: 5900, name: 'vnc', hint: 'desktop' },
  { port: 6379, name: 'redis', hint: 'server' },
  { port: 7000, name: 'airplay', hint: 'apple' },
  { port: 8006, name: 'proxmox', hint: 'server' },
  { port: 8008, name: 'chromecast', hint: 'media' },
  { port: 8009, name: 'cast', hint: 'media' },
  { port: 8080, name: 'http-alt', hint: 'web' },
  { port: 8081, name: 'http-alt2', hint: 'web' },
  { port: 8443, name: 'https-alt', hint: 'web' },
  { port: 8883, name: 'mqtts', hint: 'iot' },
  { port: 9000, name: 'http-admin', hint: 'nas' },
  { port: 9100, name: 'jetdirect', hint: 'printer' },
  { port: 32400, name: 'plex', hint: 'media' },
  { port: 47808, name: 'bacnet', hint: 'building' },
  { port: 49152, name: 'upnp-dyn', hint: 'iot' },
  { port: 62078, name: 'ios-lockdown', hint: 'ios' },
];

/** A small, fast subset used purely to decide "is anything at this address?". */
export const DISCOVERY_PORTS = [80, 443, 22, 445, 139, 8080, 53, 631, 9100, 5000, 3389, 62078, 8009, 1400];

/**
 * One TCP connect attempt. Both "connected" and "refused" prove the host exists —
 * a refusal means something sent us a RST, which only a live IP stack does.
 */
export function probePort(host, port, timeout = 900) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (state) => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve(state);
    };

    socket.setTimeout(timeout);
    socket.once('connect', () => done('open'));
    socket.once('timeout', () => done('filtered'));
    socket.once('error', (err) => {
      done(err.code === 'ECONNREFUSED' ? 'closed' : 'filtered');
    });

    try {
      socket.connect(port, host);
    } catch {
      done('filtered');
    }
  });
}

/** Probe a list of ports on one host, returning only those that are open. */
export async function scanPorts(host, ports, { timeout = 900, concurrency = 24 } = {}) {
  const open = [];
  let cursor = 0;
  const worker = async () => {
    while (cursor < ports.length) {
      const entry = ports[cursor];
      cursor += 1;
      const port = typeof entry === 'number' ? entry : entry.port;
      const state = await probePort(host, port, timeout);
      if (state === 'open') {
        const meta = PORT_CATALOG.find((p) => p.port === port);
        open.push({ port, name: meta?.name || 'unknown', hint: meta?.hint || null });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, ports.length || 1) }, worker));
  return open.sort((a, b) => a.port - b.port);
}

/**
 * Liveness check. Resolves as soon as any probe proves the host is up, so a
 * responsive device costs one round-trip rather than the full port list.
 */
export async function isHostAlive(host, { timeout = 700, ports = DISCOVERY_PORTS } = {}) {
  return new Promise((resolve) => {
    let pending = ports.length;
    let resolved = false;
    for (const port of ports) {
      probePort(host, port, timeout).then((state) => {
        if (!resolved && (state === 'open' || state === 'closed')) {
          resolved = true;
          resolve({ alive: true, via: state === 'open' ? `tcp/${port} open` : `tcp/${port} refused` });
        }
        pending -= 1;
        if (pending === 0 && !resolved) {
          resolved = true;
          resolve({ alive: false, via: null });
        }
      });
    }
    if (!ports.length) resolve({ alive: false, via: null });
  });
}
