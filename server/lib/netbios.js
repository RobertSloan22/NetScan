import dgram from 'node:dgram';
import { normalizeMac } from './arp.js';

const NBNS_PORT = 137;

/**
 * NetBIOS name service status query (node status / NBSTAT).
 * Windows boxes, Samba shares and plenty of NAS units answer this with their
 * machine name, workgroup and adapter MAC — even when they refuse ICMP.
 */
function buildNbstatQuery(id) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  header.writeUInt16BE(0x0000, 2); // flags: query, broadcast off
  header.writeUInt16BE(1, 4);      // one question
  // The wildcard name "*" padded to 16 bytes, first-level encoded.
  const raw = Buffer.alloc(16, 0x20);
  raw[0] = 0x2a; // '*'
  raw.fill(0x00, 1);
  const encoded = Buffer.alloc(32);
  for (let i = 0; i < 16; i += 1) {
    encoded[i * 2] = 0x41 + ((raw[i] >> 4) & 0x0f);
    encoded[i * 2 + 1] = 0x41 + (raw[i] & 0x0f);
  }
  const question = Buffer.concat([
    Buffer.from([32]),
    encoded,
    Buffer.from([0]),
    Buffer.from([0x00, 0x21]), // NBSTAT
    Buffer.from([0x00, 0x01]), // IN
  ]);
  return Buffer.concat([header, question]);
}

function parseNbstatResponse(msg) {
  try {
    if (msg.length < 57) return null;

    const qdcount = msg.readUInt16BE(4);
    const ancount = msg.readUInt16BE(6);
    if (ancount < 1) return null;

    let offset = 12;
    // NBSTAT responses normally carry no question section — only skip one if the
    // header says it exists. Assuming it does lands us mid-name and yields
    // single-character hostnames.
    if (qdcount > 0) {
      offset = skipName(msg, offset);
      offset += 4;                   // qtype + qclass
    }
    offset = skipName(msg, offset);  // answer RR name
    offset += 2 + 2 + 4 + 2;         // type + class + ttl + rdlength
    if (offset >= msg.length) return null;

    const numNames = msg[offset];
    offset += 1;
    const names = [];
    for (let i = 0; i < numNames && offset + 18 <= msg.length; i += 1) {
      const name = msg.subarray(offset, offset + 15).toString('ascii').trim();
      const suffix = msg[offset + 15];
      const flags = msg.readUInt16BE(offset + 16);
      offset += 18;
      names.push({ name, suffix, group: (flags & 0x8000) !== 0 });
    }
    const mac = offset + 6 <= msg.length
      ? normalizeMac(msg.subarray(offset, offset + 6).toString('hex'))
      : null;

    const hostEntry = names.find((n) => !n.group && n.suffix === 0x00);
    const groupEntry = names.find((n) => n.group && n.suffix === 0x00);
    return {
      hostname: hostEntry?.name || names[0]?.name || null,
      workgroup: groupEntry?.name || null,
      isFileServer: names.some((n) => n.suffix === 0x20),
      isDomainController: names.some((n) => n.suffix === 0x1c),
      mac: mac && mac !== '00:00:00:00:00:00' ? mac : null,
      names,
    };
  } catch {
    return null;
  }
}

/** Advance past a DNS-style name, following a compression pointer if present. */
function skipName(buf, start) {
  let offset = start;
  while (offset < buf.length) {
    const len = buf[offset];
    if (len === 0) return offset + 1;
    if ((len & 0xc0) === 0xc0) return offset + 2;
    offset += len + 1;
  }
  return offset;
}

/**
 * Query a batch of addresses in parallel over one socket.
 * Returns Map<ip, nbstat>.
 */
export function queryNetbios(ips, { timeout = 1400 } = {}) {
  return new Promise((resolve) => {
    const results = new Map();
    if (!ips.length) { resolve(results); return; }

    let socket;
    try {
      socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch {
      resolve(results);
      return;
    }

    socket.on('error', () => finish());
    socket.on('message', (msg, rinfo) => {
      const parsed = parseNbstatResponse(msg);
      if (parsed && parsed.hostname) results.set(rinfo.address, parsed);
    });

    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.close(); } catch { /* already closed */ }
      resolve(results);
    };

    const timer = setTimeout(finish, timeout);

    socket.bind(() => {
      const query = buildNbstatQuery(0x4e53);
      for (const ip of ips) {
        try { socket.send(query, NBNS_PORT, ip); } catch { /* unreachable host */ }
      }
    });
  });
}
