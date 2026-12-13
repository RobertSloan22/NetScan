import tls from 'node:tls';

const HTTP_PORTS = [80, 8080, 8081, 3000, 5000, 8006, 9000, 631, 32400];
const HTTPS_PORTS = [443, 8443, 5001];

/**
 * Fetch the landing page of any web service the host exposes.
 * Device web UIs leak the model in the <title>, the Server header, or a WWW-Authenticate
 * realm far more reliably than anything else we can read without credentials.
 */
export async function probeHttp(ip, openPorts, { timeout = 3000 } = {}) {
  const ports = openPorts
    .map((p) => (typeof p === 'number' ? p : p.port))
    .filter((p) => HTTP_PORTS.includes(p) || HTTPS_PORTS.includes(p))
    .slice(0, 4);

  const results = [];
  for (const port of ports) {
    const scheme = HTTPS_PORTS.includes(port) ? 'https' : 'http';
    const result = await fetchBanner(ip, port, scheme, timeout);
    if (result) results.push(result);
  }
  return results;
}

async function fetchBanner(ip, port, scheme, timeout) {
  const url = `${scheme}://${ip}:${port}/`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  // Device web UIs are overwhelmingly self-signed; refusing them would blind us.
  const prevReject = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  if (scheme === 'https') process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: 'manual',
      headers: { 'User-Agent': 'netscan/0.1 (local discovery)' },
    });
    const body = await readCapped(res, 48 * 1024);
    const titleMatch = body.match(/<title[^>]*>([\s\S]{0,200}?)<\/title>/i);
    const generator = body.match(/<meta[^>]+name=["']generator["'][^>]+content=["']([^"']+)["']/i);
    return {
      port,
      scheme,
      url,
      status: res.status,
      server: res.headers.get('server'),
      poweredBy: res.headers.get('x-powered-by'),
      authRealm: parseRealm(res.headers.get('www-authenticate')),
      redirect: res.headers.get('location'),
      title: titleMatch ? decodeEntities(titleMatch[1].trim().replace(/\s+/g, ' ')) : null,
      generator: generator ? generator[1] : null,
      tls: scheme === 'https' ? await peekCertificate(ip, port, timeout) : null,
    };
  } catch {
    // Port answered TCP but not HTTP (or timed out) — nothing to record.
    return null;
  } finally {
    clearTimeout(timer);
    if (scheme === 'https') {
      if (prevReject === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = prevReject;
    }
  }
}

async function readCapped(res, max) {
  const type = res.headers.get('content-type') || '';
  if (type && !/text|html|xml|json/i.test(type)) return '';
  const reader = res.body?.getReader?.();
  if (!reader) return (await res.text()).slice(0, max);
  const chunks = [];
  let total = 0;
  while (total < max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
  }
  try { await reader.cancel(); } catch { /* stream already closed */ }
  return Buffer.concat(chunks.map(Buffer.from)).toString('utf8').slice(0, max);
}

/** The TLS certificate subject/issuer often names the device family outright. */
function peekCertificate(host, port, timeout) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    try {
      const socket = tls.connect(
        { host, port, rejectUnauthorized: false, servername: host, timeout },
        () => {
          const cert = socket.getPeerCertificate();
          done(cert && cert.subject ? {
            subjectCN: cert.subject.CN || null,
            organization: cert.subject.O || null,
            issuerCN: cert.issuer?.CN || null,
            validTo: cert.valid_to || null,
            selfSigned: cert.subject?.CN === cert.issuer?.CN,
          } : null);
          socket.destroy();
        },
      );
      socket.setTimeout(timeout, () => { socket.destroy(); done(null); });
      socket.on('error', () => done(null));
    } catch {
      done(null);
    }
  });
}

function parseRealm(header) {
  if (!header) return null;
  const m = header.match(/realm="?([^",]+)"?/i);
  return m ? m[1] : header.slice(0, 80);
}

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));
}
