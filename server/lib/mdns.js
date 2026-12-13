import dgram from 'node:dgram';
import { decode, encodeQuery, TYPE } from './dns-wire.js';

const MDNS_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;

/**
 * Service types worth asking about by name. `_services._dns-sd._udp.local` enumerates
 * whatever else is on the wire, but explicit queries get answers from devices that
 * only respond to direct questions.
 */
const SERVICE_QUERIES = [
  '_services._dns-sd._udp.local',
  '_http._tcp.local',
  '_https._tcp.local',
  '_workstation._tcp.local',
  '_device-info._tcp.local',
  '_companion-link._tcp.local',
  '_airplay._tcp.local',
  '_raop._tcp.local',
  '_homekit._tcp.local',
  '_hap._tcp.local',
  '_googlecast._tcp.local',
  '_spotify-connect._tcp.local',
  '_sonos._tcp.local',
  '_ipp._tcp.local',
  '_ipps._tcp.local',
  '_printer._tcp.local',
  '_pdl-datastream._tcp.local',
  '_scanner._tcp.local',
  '_smb._tcp.local',
  '_afpovertcp._tcp.local',
  '_nfs._tcp.local',
  '_ssh._tcp.local',
  '_sftp-ssh._tcp.local',
  '_rfb._tcp.local',
  '_daap._tcp.local',
  '_nvstream._tcp.local',
  '_esphomelib._tcp.local',
  '_hue._tcp.local',
  '_matter._tcp.local',
  '_matterc._udp.local',
  '_dosvc._tcp.local',
  '_apple-mobdev2._tcp.local',
];

/** Human labels for the service types we recognise, used in the UI and classifier. */
export const SERVICE_LABELS = {
  '_airplay._tcp': 'AirPlay',
  '_raop._tcp': 'AirPlay Audio',
  '_companion-link._tcp': 'Apple Companion',
  '_apple-mobdev2._tcp': 'Apple Mobile Device',
  '_googlecast._tcp': 'Google Cast',
  '_spotify-connect._tcp': 'Spotify Connect',
  '_sonos._tcp': 'Sonos',
  '_hap._tcp': 'HomeKit',
  '_homekit._tcp': 'HomeKit',
  '_matter._tcp': 'Matter',
  '_matterc._udp': 'Matter Commissioning',
  '_ipp._tcp': 'IPP Printing',
  '_ipps._tcp': 'IPP Printing (TLS)',
  '_printer._tcp': 'LPR Printing',
  '_pdl-datastream._tcp': 'Raw Printing',
  '_scanner._tcp': 'Network Scanner',
  '_smb._tcp': 'SMB File Sharing',
  '_afpovertcp._tcp': 'Apple File Sharing',
  '_nfs._tcp': 'NFS',
  '_ssh._tcp': 'SSH',
  '_sftp-ssh._tcp': 'SFTP',
  '_rfb._tcp': 'VNC',
  '_http._tcp': 'Web UI',
  '_https._tcp': 'Web UI (TLS)',
  '_workstation._tcp': 'Workstation',
  '_device-info._tcp': 'Device Info',
  '_daap._tcp': 'iTunes Sharing',
  '_esphomelib._tcp': 'ESPHome',
  '_hue._tcp': 'Philips Hue',
  '_nvstream._tcp': 'NVIDIA GameStream',
};

/**
 * Listen on the mDNS multicast group while periodically re-querying, and collect
 * everything responders volunteer. Returns a map keyed by IP.
 *
 * Binding 5353 with reuseAddr coexists with the OS resolver (Bonjour / avahi /
 * Windows DNS Client) rather than fighting it for the port.
 */
export function discoverMdns({ duration = 6000, onRecord } = {}) {
  return new Promise((resolve) => {
    const byName = new Map();   // instance/host name -> partial record
    const addresses = new Map(); // hostname (foo.local) -> ip
    const raw = [];
    let socket;

    const finish = () => {
      clearInterval(ticker);
      clearTimeout(stopper);
      try { socket?.close(); } catch { /* already closed */ }
      resolve(collate(byName, addresses, raw));
    };

    try {
      socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch {
      resolve(new Map());
      return;
    }

    socket.on('error', () => finish());

    socket.on('message', (msg, rinfo) => {
      const packet = decode(msg);
      if (!packet) return;
      for (const rec of packet.records) {
        raw.push({ from: rinfo.address, name: rec.name, type: rec.typeName, data: rec.data });
        ingest(byName, addresses, rec, rinfo.address);
      }
      if (onRecord) onRecord(rinfo.address);
    });

    socket.bind(MDNS_PORT, () => {
      try {
        socket.setMulticastTTL(255);
        socket.addMembership(MDNS_ADDR);
      } catch {
        // Membership can fail on odd adapters; unicast responses still arrive.
      }
      query();
    });

    const query = () => {
      for (const name of SERVICE_QUERIES) {
        const buf = encodeQuery([{ name, type: TYPE.PTR, class: 1 }]);
        try { socket.send(buf, MDNS_PORT, MDNS_ADDR); } catch { /* transient */ }
      }
    };

    const ticker = setInterval(query, 1800);
    const stopper = setTimeout(finish, duration);
  });
}

function ingest(byName, addresses, rec, fromIp) {
  const entry = (key) => {
    if (!byName.has(key)) {
      byName.set(key, { instance: key, services: new Set(), txt: {}, host: null, port: null, ip: null });
    }
    return byName.get(key);
  };

  if (rec.typeName === 'A' && rec.data) {
    addresses.set(rec.name.toLowerCase(), rec.data);
    const e = entry(rec.name);
    e.ip = rec.data;
  } else if (rec.typeName === 'PTR' && typeof rec.data === 'string') {
    // rec.name is the service type, rec.data is the instance name.
    const serviceType = rec.name.replace(/\.local$/, '');
    if (serviceType !== '_services._dns-sd._udp') {
      const e = entry(rec.data);
      e.services.add(serviceType);
    }
  } else if (rec.typeName === 'SRV' && rec.data) {
    const e = entry(rec.name);
    e.host = rec.data.target;
    e.port = rec.data.port;
    const svc = rec.name.split('.').slice(1).join('.').replace(/\.local$/, '');
    if (svc) e.services.add(svc);
  } else if (rec.typeName === 'TXT' && rec.data && typeof rec.data === 'object') {
    const e = entry(rec.name);
    Object.assign(e.txt, rec.data);
    const svc = rec.name.split('.').slice(1).join('.').replace(/\.local$/, '');
    if (svc) e.services.add(svc);
  }

  // Anything that talked to us is at least reachable at its source address.
  if (fromIp) {
    const e = byName.get(rec.name);
    if (e && !e.ip) e.ip = fromIp;
  }
}

/** Fold the per-name fragments into one record per IP address. */
function collate(byName, addresses, raw) {
  const byIp = new Map();

  const resolveIp = (entry) => {
    if (entry.ip) return entry.ip;
    if (entry.host) {
      const direct = addresses.get(entry.host.toLowerCase());
      if (direct) return direct;
    }
    return null;
  };

  for (const entry of byName.values()) {
    const ip = resolveIp(entry);
    if (!ip) continue;
    if (!byIp.has(ip)) {
      byIp.set(ip, { ip, names: new Set(), hostnames: new Set(), services: new Set(), txt: {}, ports: new Set() });
    }
    const target = byIp.get(ip);
    const friendly = entry.instance.split('.')[0];
    if (friendly && !friendly.startsWith('_')) target.names.add(unescapeLabel(friendly));
    if (entry.host) target.hostnames.add(entry.host);
    for (const s of entry.services) target.services.add(s);
    if (entry.port) target.ports.add(entry.port);
    Object.assign(target.txt, entry.txt);
  }

  const out = new Map();
  for (const [ip, v] of byIp) {
    out.set(ip, {
      ip,
      names: [...v.names],
      hostnames: [...v.hostnames],
      services: [...v.services].sort(),
      serviceLabels: [...v.services].map((s) => SERVICE_LABELS[s] || s).sort(),
      txt: v.txt,
      ports: [...v.ports].sort((a, b) => a - b),
    });
  }
  return out;
}

/** Bonjour escapes spaces as "\032" inside instance labels. */
function unescapeLabel(label) {
  return label.replace(/\\(\d{3})/g, (_, code) => String.fromCharCode(Number(code)));
}
