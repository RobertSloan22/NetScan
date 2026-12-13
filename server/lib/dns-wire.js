/**
 * Minimal DNS message encoder/decoder — just enough for mDNS service discovery.
 * Handles name compression pointers, which Bonjour responders use heavily.
 */

export const TYPE = { A: 1, PTR: 12, TXT: 16, AAAA: 28, SRV: 33, ANY: 255 };
const TYPE_NAMES = Object.fromEntries(Object.entries(TYPE).map(([k, v]) => [v, k]));

export function encodeQuery(questions, { id = 0 } = {}) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  header.writeUInt16BE(0, 2); // flags: standard query
  header.writeUInt16BE(questions.length, 4);
  const parts = [header];
  for (const q of questions) {
    const name = encodeName(q.name);
    const tail = Buffer.alloc(4);
    tail.writeUInt16BE(q.type ?? TYPE.PTR, 0);
    tail.writeUInt16BE(q.class ?? 1, 2);
    parts.push(name, tail);
  }
  return Buffer.concat(parts);
}

export function encodeName(name) {
  const labels = String(name).replace(/\.$/, '').split('.');
  const bufs = [];
  for (const label of labels) {
    const b = Buffer.from(label, 'utf8');
    if (b.length > 63) throw new Error('DNS label too long');
    bufs.push(Buffer.from([b.length]), b);
  }
  bufs.push(Buffer.from([0]));
  return Buffer.concat(bufs);
}

/** Read a (possibly compressed) name. Returns the name and the offset after it. */
function readName(buf, offset, depth = 0) {
  const labels = [];
  let pos = offset;
  let jumped = false;
  let end = offset;

  while (pos < buf.length) {
    const len = buf[pos];
    if (len === 0) {
      pos += 1;
      if (!jumped) end = pos;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (depth > 12 || pos + 1 >= buf.length) break; // malformed / pointer loop
      const ptr = ((len & 0x3f) << 8) | buf[pos + 1];
      if (!jumped) end = pos + 2;
      jumped = true;
      pos = ptr;
      depth += 1;
      continue;
    }
    pos += 1;
    if (pos + len > buf.length) break;
    labels.push(buf.subarray(pos, pos + len).toString('utf8'));
    pos += len;
    if (!jumped) end = pos;
  }

  return { name: labels.join('.'), offset: end };
}

export function decode(buf) {
  if (buf.length < 12) return null;
  const flags = buf.readUInt16BE(2);
  const counts = {
    qd: buf.readUInt16BE(4),
    an: buf.readUInt16BE(6),
    ns: buf.readUInt16BE(8),
    ar: buf.readUInt16BE(10),
  };
  let offset = 12;
  const questions = [];
  const records = [];

  try {
    for (let i = 0; i < counts.qd; i += 1) {
      const r = readName(buf, offset);
      offset = r.offset + 4;
      questions.push({ name: r.name });
    }
    const total = counts.an + counts.ns + counts.ar;
    for (let i = 0; i < total && offset < buf.length; i += 1) {
      const r = readName(buf, offset);
      offset = r.offset;
      if (offset + 10 > buf.length) break;
      const type = buf.readUInt16BE(offset);
      const klass = buf.readUInt16BE(offset + 2);
      const ttl = buf.readUInt32BE(offset + 4);
      const rdlength = buf.readUInt16BE(offset + 8);
      offset += 10;
      if (offset + rdlength > buf.length) break;
      const rdata = buf.subarray(offset, offset + rdlength);
      records.push({
        name: r.name,
        type,
        typeName: TYPE_NAMES[type] || String(type),
        class: klass & 0x7fff,
        ttl,
        data: decodeRdata(type, rdata, buf, offset),
      });
      offset += rdlength;
    }
  } catch {
    // Truncated or malformed packet — return whatever parsed cleanly.
  }

  return { flags, isResponse: (flags & 0x8000) !== 0, questions, records };
}

function decodeRdata(type, rdata, full, rdataOffset) {
  switch (type) {
    case TYPE.A:
      return rdata.length === 4 ? Array.from(rdata).join('.') : null;
    case TYPE.AAAA:
      if (rdata.length !== 16) return null;
      return Array.from({ length: 8 }, (_, i) => rdata.readUInt16BE(i * 2).toString(16)).join(':');
    case TYPE.PTR:
      return readName(full, rdataOffset).name;
    case TYPE.SRV: {
      if (rdata.length < 6) return null;
      return {
        priority: rdata.readUInt16BE(0),
        weight: rdata.readUInt16BE(2),
        port: rdata.readUInt16BE(4),
        target: readName(full, rdataOffset + 6).name,
      };
    }
    case TYPE.TXT: {
      const out = {};
      let p = 0;
      while (p < rdata.length) {
        const len = rdata[p];
        p += 1;
        if (p + len > rdata.length) break;
        const entry = rdata.subarray(p, p + len).toString('utf8');
        p += len;
        const eq = entry.indexOf('=');
        if (eq === -1) out[entry] = true;
        else out[entry.slice(0, eq)] = entry.slice(eq + 1);
      }
      return out;
    }
    default:
      return rdata.toString('hex');
  }
}
