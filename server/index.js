import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

import { agentAvailable, askAboutDevice } from './lib/agent.js';
import { explain, suggestedQuestions } from './lib/knowledge.js';
import { Scan, listInterfaces } from './scanner.js';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(here, '../.env'), quiet: true });

const PUBLIC_DIR = path.resolve(here, '../public');
const PORT = Number(process.env.PORT || 4380);
const HOST = process.env.HOST || '127.0.0.1';

/** Scans are kept in memory so the UI can reconnect to one already in flight. */
const scans = new Map();
let currentScan = null;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    serveStatic(req, res, url);
  } catch (err) {
    json(res, 500, { error: err?.message || 'Internal error' });
  }
});

async function handleApi(req, res, url) {
  switch (url.pathname) {
    case '/api/interfaces':
      json(res, 200, { interfaces: listInterfaces() });
      return;

    case '/api/scan': {
      if (req.method !== 'POST') return json(res, 405, { error: 'Use POST' });
      const body = await readJson(req);
      // Tabs refreshing the same snapshot should share the next scan.
      if (body.previousId && currentScan && currentScan.id !== body.previousId) {
        return json(res, 409, { error: 'Newer scan available', id: currentScan.id });
      }
      if (currentScan && currentScan.status === 'running') {
        return json(res, 409, { error: 'A scan is already running', id: currentScan.id });
      }
      const scan = new Scan({
        cidr: body.cidr || undefined,
        interface: body.interface || undefined,
        maxHosts: clamp(body.maxHosts, 1, 4096, 1024),
        discoveryMs: clamp(body.discoveryMs, 1000, 30000, 6000),
        probeTimeout: clamp(body.probeTimeout, 100, 5000, 700),
        portTimeout: clamp(body.portTimeout, 100, 5000, 900),
        concurrency: clamp(body.concurrency, 8, 256, 96),
      });
      scans.set(scan.id, scan);
      if (scans.size > 10) scans.delete(scans.keys().next().value);
      scan.on('error', () => { /* A scan may fail before an event stream attaches. */ });
      currentScan = scan;
      scan.run();
      return json(res, 202, { id: scan.id });
    }

    case '/api/scan/cancel': {
      if (!currentScan) return json(res, 404, { error: 'No scan running' });
      currentScan.cancel();
      return json(res, 200, { id: currentScan.id, cancelled: true });
    }

    case '/api/scan/current':
      if (!currentScan) return json(res, 200, { scan: null });
      return json(res, 200, { scan: currentScan.snapshot() });

    case '/api/events': {
      const scan = url.searchParams.get('id') ? scans.get(url.searchParams.get('id')) : currentScan;
      return streamEvents(req, res, scan);
    }

    case '/api/export': {
      const scan = url.searchParams.get('id') ? scans.get(url.searchParams.get('id')) : currentScan;
      if (!scan) return json(res, 404, { error: 'No scan to export' });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="netscan-${scan.id}.json"`,
      });
      res.end(JSON.stringify(scan.snapshot(), null, 2));
      return;
    }

    case '/api/knowledge': {
      // Offline reference lookup — no model, no API key, no network call.
      const token = url.searchParams.get('token');
      const entry = explain(token);
      if (!entry) return json(res, 404, { error: `No reference entry for "${token}"` });
      return json(res, 200, { entry });
    }

    case '/api/agent/status':
      return json(res, 200, { available: agentAvailable() });

    case '/api/agent/ask': {
      if (req.method !== 'POST') return json(res, 405, { error: 'Use POST' });
      const body = await readJson(req);
      const scan = currentScan;
      const overview = body.scope === 'overview';
      const device = overview ? null : scan?.devices.get(body.ip);
      if (overview && !scan?.devices.size) return json(res, 400, { error: 'No devices yet' });
      if (!overview && !device) return json(res, 404, { error: `No scanned device at ${body.ip}` });
      const question = String(body.question || '').slice(0, 2000).trim();
      if (!question) return json(res, 400, { error: 'A question is required' });
      return streamAgent(req, res, device, question, Array.isArray(body.history) ? body.history.slice(-6) : []);
    }

    case '/api/agent/suggestions': {
      const device = currentScan?.devices.get(url.searchParams.get('ip'));
      if (!device) return json(res, 404, { error: 'No such device' });
      return json(res, 200, { questions: suggestedQuestions(device) });
    }

    default:
      json(res, 404, { error: 'Unknown endpoint' });
  }
}

/** Stream the agent's answer to the browser as SSE text deltas. */
async function streamAgent(req, res, device, question, history) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  // Abort the upstream request if the user closes the drawer mid-answer.
  const controller = new AbortController();
  res.on('close', () => controller.abort());

  try {
    const result = await askAboutDevice({
      device,
      inventory: device ? undefined : currentScan.devices.values(),
      question,
      history,
      signal: controller.signal,
      onText: (chunk) => send('text', { chunk }),
    });
    send('done', { stopReason: result.stopReason, usage: result.usage });
  } catch (err) {
    if (!controller.signal.aborted) {
      send('agenterror', { message: err?.message || String(err) });
    }
  } finally {
    res.end();
  }
}

/** Server-sent events: replay the current state, then stream live updates. */
function streamEvents(req, res, scan) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const send = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  if (!scan) {
    send('idle', { message: 'No scan running' });
    const keepalive = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => clearInterval(keepalive));
    return;
  }

  // Replay so a late-joining or reloaded UI sees everything already found.
  send('target', scan.target || {});
  for (const device of scan.devices.values()) send('device', device);
  send('phase', { ...scan.progress, message: 'resumed' });
  if (scan.status !== 'running') send('done', scan.snapshot());

  const onDevice = (d) => send('device', d);
  const onPhase = (p) => send('phase', p);
  const onTarget = (t) => send('target', t);
  const onDone = (s) => send('done', s);
  const onError = (e) => send('scanerror', e);

  scan.on('device', onDevice);
  scan.on('phase', onPhase);
  scan.on('target', onTarget);
  scan.on('done', onDone);
  scan.on('error', onError);

  const keepalive = setInterval(() => res.write(': ping\n\n'), 20000);

  req.on('close', () => {
    clearInterval(keepalive);
    scan.off('device', onDevice);
    scan.off('phase', onPhase);
    scan.off('target', onTarget);
    scan.off('done', onDone);
    scan.off('error', onError);
  });
}

function serveStatic(req, res, url) {
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.join(PUBLIC_DIR, pathname);
  // Refuse anything that escapes the public directory.
  if (!filePath.startsWith(PUBLIC_DIR)) {
    return json(res, 403, { error: 'Forbidden' });
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

function json(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function readJson(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

server.listen(PORT, HOST, () => {
  console.log(`netscan → http://${HOST}:${PORT}`);
});
