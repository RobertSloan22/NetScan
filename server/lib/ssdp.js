import dgram from 'node:dgram';

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;

const SEARCH_TARGETS = [
  'ssdp:all',
  'upnp:rootdevice',
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:device:MediaRenderer:1',
  'urn:schemas-upnp-org:device:MediaServer:1',
  'urn:dial-multiscreen-org:service:dial:1',
];

/**
 * UPnP/SSDP discovery. Routers, smart TVs, consoles, printers and media players
 * announce themselves here, and the LOCATION header points at an XML description
 * that usually names the exact model — the single richest identification source
 * available without authenticating to anything.
 */
export function discoverSsdp({ duration = 6000, onDevice } = {}) {
  return new Promise((resolve) => {
    const byIp = new Map();
    let socket;

    const finish = async () => {
      clearInterval(ticker);
      clearTimeout(stopper);
      try { socket?.close(); } catch { /* already closed */ }
      await Promise.all([...byIp.values()].map((d) => enrichFromLocation(d)));
      resolve(byIp);
    };

    try {
      socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch {
      resolve(new Map());
      return;
    }

    socket.on('error', () => finish());

    socket.on('message', (msg, rinfo) => {
      const headers = parseHeaders(msg.toString('utf8'));
      if (!headers) return;
      if (!byIp.has(rinfo.address)) {
        byIp.set(rinfo.address, {
          ip: rinfo.address,
          server: null,
          locations: new Set(),
          targets: new Set(),
          usn: new Set(),
          description: null,
        });
      }
      const entry = byIp.get(rinfo.address);
      if (headers.server) entry.server = headers.server;
      if (headers.location) entry.locations.add(headers.location);
      if (headers.st) entry.targets.add(headers.st);
      if (headers.nt) entry.targets.add(headers.nt);
      if (headers.usn) entry.usn.add(headers.usn);
      if (onDevice) onDevice(rinfo.address);
    });

    socket.bind(() => {
      try {
        socket.setBroadcast(true);
        socket.setMulticastTTL(4);
      } catch { /* not fatal */ }
      search();
    });

    const search = () => {
      for (const st of SEARCH_TARGETS) {
        const msg = Buffer.from(
          'M-SEARCH * HTTP/1.1\r\n' +
          `HOST: ${SSDP_ADDR}:${SSDP_PORT}\r\n` +
          'MAN: "ssdp:discover"\r\n' +
          'MX: 2\r\n' +
          `ST: ${st}\r\n\r\n`,
          'utf8',
        );
        try { socket.send(msg, SSDP_PORT, SSDP_ADDR); } catch { /* transient */ }
      }
    };

    const ticker = setInterval(search, 2200);
    const stopper = setTimeout(finish, duration);
  });
}

function parseHeaders(text) {
  const lines = text.split(/\r?\n/);
  if (!lines.length) return null;
  const first = lines[0].toUpperCase();
  if (!first.startsWith('HTTP/1.1 200') && !first.startsWith('NOTIFY')) return null;
  const headers = {};
  for (const line of lines.slice(1)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    headers[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
  }
  return headers;
}

/** Fetch and parse the UPnP device description XML for model/manufacturer strings. */
async function enrichFromLocation(entry) {
  const location = [...entry.locations][0];
  if (!location) return;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(location, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return;
    const xml = (await res.text()).slice(0, 64 * 1024);
    entry.description = {
      friendlyName: tag(xml, 'friendlyName'),
      manufacturer: tag(xml, 'manufacturer'),
      modelName: tag(xml, 'modelName'),
      modelNumber: tag(xml, 'modelNumber'),
      modelDescription: tag(xml, 'modelDescription'),
      deviceType: tag(xml, 'deviceType'),
      serialNumber: tag(xml, 'serialNumber'),
      presentationURL: tag(xml, 'presentationURL'),
    };
  } catch {
    // Unreachable description URLs are common; the SERVER header still helps.
  }
}

function tag(xml, name) {
  const m = xml.match(new RegExp(`<${name}[^>]*>([^<]*)</${name}>`, 'i'));
  return m ? m[1].trim() : null;
}

/** Flatten an SSDP entry into the shape the device record expects. */
export function summarizeSsdp(entry) {
  if (!entry) return null;
  return {
    server: entry.server,
    targets: [...entry.targets].slice(0, 12),
    location: [...entry.locations][0] || null,
    ...(entry.description || {}),
  };
}
