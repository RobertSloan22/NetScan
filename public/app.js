/**
 * netscan UI — subscribes to the scan event stream and renders devices as they
 * are discovered. State is a flat Map keyed by IP; every render is a full rebuild
 * of the visible list, which keeps the update path trivial at LAN-sized counts.
 */

const TYPE_META = {
  router:   { label: 'Router / Gateway',  icon: '🌐', color: '#f0b429' },
  ap:       { label: 'Access Point',      icon: '📶', color: '#f0b429' },
  computer: { label: 'Computer',          icon: '💻', color: '#4f9cf9' },
  server:   { label: 'Server',            icon: '🖧', color: '#7c5cff' },
  nas:      { label: 'NAS / Storage',     icon: '🗄️', color: '#7c5cff' },
  phone:    { label: 'Phone',             icon: '📱', color: '#2dd4a7' },
  tablet:   { label: 'Tablet',            icon: '📲', color: '#2dd4a7' },
  printer:  { label: 'Printer / Scanner', icon: '🖨️', color: '#ef6461' },
  camera:   { label: 'Camera',            icon: '📷', color: '#ef6461' },
  media:    { label: 'Media / TV',        icon: '📺', color: '#ff7ac6' },
  speaker:  { label: 'Speaker',           icon: '🔊', color: '#ff7ac6' },
  console:  { label: 'Game Console',      icon: '🎮', color: '#ff7ac6' },
  iot:      { label: 'Smart Home / IoT',  icon: '💡', color: '#38bdf8' },
  voip:     { label: 'VoIP Phone',        icon: '☎️', color: '#38bdf8' },
  vehicle:  { label: 'Vehicle',           icon: '🚗', color: '#38bdf8' },
  virtual:  { label: 'Virtual Machine',   icon: '📦', color: '#94a3b8' },
  unknown:  { label: 'Unidentified',      icon: '❔', color: '#64748b' },
};

const state = {
  devices: new Map(),
  target: null,
  view: 'grid',
  sort: 'ip',
  search: '',
  typeFilter: new Set(),
  scanning: false,
  selected: null,
  stream: null,
};

const $ = (id) => document.getElementById(id);
const el = {
  scan: $('btn-scan'), cancel: $('btn-cancel'), exportBtn: $('btn-export'),
  settingsBtn: $('btn-settings'), settings: $('settings'),
  progressWrap: $('progress-wrap'), progressFill: $('progress-fill'),
  phaseChip: $('phase-chip'), phaseMessage: $('phase-message'),
  stats: $('stats'), filters: $('type-filters'), search: $('search'), sort: $('sort'),
  grid: $('grid'), tableWrap: $('table-wrap'), tableBody: $('table-body'),
  empty: $('empty'), drawer: $('drawer'), drawerBody: $('drawer-body'),
  dName: $('d-name'), dSub: $('d-sub'), scrim: $('scrim'),
};

// ---------------------------------------------------------------- bootstrap

init();

async function init() {
  wireEvents();
  await loadInterfaces();
  await resumeExistingScan();
  connectStream();
}

function wireEvents() {
  el.scan.addEventListener('click', startScan);
  el.cancel.addEventListener('click', cancelScan);
  el.exportBtn.addEventListener('click', () => { window.location.href = '/api/export'; });
  el.settingsBtn.addEventListener('click', () => { el.settings.hidden = !el.settings.hidden; });

  el.search.addEventListener('input', (e) => { state.search = e.target.value.toLowerCase(); render(); });
  el.sort.addEventListener('change', (e) => { state.sort = e.target.value; render(); });

  for (const btn of document.querySelectorAll('.seg-btn')) {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      state.view = btn.dataset.view;
      render();
    });
  }

  $('drawer-close').addEventListener('click', closeDrawer);
  el.scrim.addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeDrawer();
    if (e.key === '/' && document.activeElement !== el.search) { e.preventDefault(); el.search.focus(); }
  });
}

async function loadInterfaces() {
  try {
    const res = await fetch('/api/interfaces');
    const { interfaces } = await res.json();
    const select = $('opt-interface');
    select.innerHTML = '<option value="">Auto-detect</option>';
    for (const i of interfaces) {
      const opt = document.createElement('option');
      opt.value = i.name;
      opt.textContent = `${i.name} — ${i.address}/${i.prefix}${i.isPrimary ? ' (primary)' : ''}`;
      select.appendChild(opt);
    }
    const primary = interfaces.find((i) => i.isPrimary);
    if (primary) setTarget({
      interface: primary.name, localAddress: primary.address, cidr: primary.cidr, gateway: '—',
    });
  } catch {
    setPhase('error', 'Could not reach the netscan server.');
  }
}

async function resumeExistingScan() {
  try {
    const res = await fetch('/api/scan/current');
    const { scan } = await res.json();
    if (!scan) return;
    if (scan.target) setTarget(scan.target);
    for (const d of scan.devices) state.devices.set(d.ip, d);
    state.scanning = scan.status === 'running';
    applyScanningState();
    render();
  } catch { /* server not up yet — the stream will retry */ }
}

// ---------------------------------------------------------------- streaming

function connectStream() {
  if (state.stream) state.stream.close();
  const stream = new EventSource('/api/events');
  state.stream = stream;

  stream.addEventListener('target', (e) => setTarget(JSON.parse(e.data)));
  stream.addEventListener('device', (e) => {
    const device = JSON.parse(e.data);
    state.devices.set(device.ip, device);
    render();
  });
  stream.addEventListener('phase', (e) => {
    const p = JSON.parse(e.data);
    setPhase(p.phase, p.message, p.scanned, p.total);
    if (p.phase !== 'complete') { state.scanning = true; applyScanningState(); }
  });
  stream.addEventListener('done', () => {
    state.scanning = false;
    applyScanningState();
    setPhase('complete', `Scan complete — ${state.devices.size} devices found.`, 1, 1);
  });
  stream.addEventListener('scanerror', (e) => {
    state.scanning = false;
    applyScanningState();
    setPhase('error', JSON.parse(e.data).message);
  });
  stream.addEventListener('idle', () => { state.scanning = false; applyScanningState(); });

  // EventSource reconnects on its own; re-subscribing to the newest scan needs a
  // fresh connection, so drop and rebuild after a short backoff.
  stream.onerror = () => {
    if (stream.readyState === EventSource.CLOSED) setTimeout(connectStream, 2000);
  };
}

async function startScan() {
  const body = {
    interface: $('opt-interface').value || undefined,
    cidr: $('opt-cidr').value.trim() || undefined,
    maxHosts: Number($('opt-maxhosts').value),
    discoveryMs: Number($('opt-discovery').value),
    probeTimeout: Number($('opt-timeout').value),
    concurrency: Number($('opt-concurrency').value),
  };

  state.devices.clear();
  render();
  state.scanning = true;
  applyScanningState();
  setPhase('starting', 'Starting scan…', 0, 1);

  try {
    const res = await fetch('/api/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      setPhase('error', err.error || `Scan failed (HTTP ${res.status})`);
      state.scanning = false;
      applyScanningState();
      return;
    }
    connectStream();
  } catch (err) {
    setPhase('error', err.message);
    state.scanning = false;
    applyScanningState();
  }
}

async function cancelScan() {
  try { await fetch('/api/scan/cancel', { method: 'POST' }); } catch { /* already gone */ }
  setPhase('cancelling', 'Cancelling…');
}

// ---------------------------------------------------------------- chrome

function setTarget(target) {
  state.target = { ...state.target, ...target };
  $('t-iface').textContent = target.interface || '—';
  $('t-cidr').textContent = target.cidr || '—';
  $('t-self').textContent = target.localAddress || '—';
  $('t-gw').textContent = target.gateway || '—';
  if (target.cidr && !$('opt-cidr').value) $('opt-cidr').placeholder = target.cidr;
}

function setPhase(phase, message, scanned, total) {
  el.progressWrap.hidden = false;
  el.phaseChip.textContent = phase || 'idle';
  if (message) el.phaseMessage.textContent = message;
  if (Number.isFinite(scanned) && Number.isFinite(total) && total > 0) {
    el.progressFill.style.width = `${Math.min(100, (scanned / total) * 100)}%`;
  }
  if (phase === 'complete') el.progressFill.style.width = '100%';
}

function applyScanningState() {
  document.body.classList.toggle('scanning', state.scanning);
  el.scan.disabled = state.scanning;
  el.scan.textContent = state.scanning ? 'Scanning…' : 'Scan network';
  el.cancel.hidden = !state.scanning;
  el.exportBtn.disabled = state.devices.size === 0;
}

// ---------------------------------------------------------------- rendering

function render() {
  const all = [...state.devices.values()];
  renderStats(all);
  renderFilters(all);

  const visible = sortDevices(all.filter(matchesFilters));

  el.empty.hidden = all.length > 0;
  el.grid.hidden = state.view !== 'grid' || all.length === 0;
  el.tableWrap.hidden = state.view !== 'table' || all.length === 0;

  if (state.view === 'grid') renderGrid(visible);
  else renderTable(visible);

  el.exportBtn.disabled = all.length === 0;
}

function matchesFilters(d) {
  if (state.typeFilter.size && !state.typeFilter.has(d.type || 'unknown')) return false;
  if (!state.search) return true;
  const haystack = [
    d.ip, d.mac, d.displayName, d.hostname, d.vendor, d.model, d.typeLabel,
    ...(d.ports || []).map((p) => `${p.port} ${p.name}`),
    ...(d.mdns?.serviceLabels || []),
    ...(d.mdns?.names || []),
    d.netbios?.hostname, d.ssdp?.modelName, d.ssdp?.friendlyName,
  ].filter(Boolean).join(' ').toLowerCase();
  return haystack.includes(state.search);
}

function sortDevices(list) {
  const byIp = (a, b) => ipKey(a.ip) - ipKey(b.ip);
  const cmp = {
    ip: byIp,
    name: (a, b) => (a.displayName || a.ip).localeCompare(b.displayName || b.ip),
    type: (a, b) => (a.typeLabel || '').localeCompare(b.typeLabel || '') || byIp(a, b),
    vendor: (a, b) => (a.vendor || 'zzz').localeCompare(b.vendor || 'zzz') || byIp(a, b),
    confidence: (a, b) => (b.confidence || 0) - (a.confidence || 0) || byIp(a, b),
    ports: (a, b) => (b.ports?.length || 0) - (a.ports?.length || 0) || byIp(a, b),
  }[state.sort] || byIp;
  return [...list].sort(cmp);
}

function ipKey(ip) {
  return (ip || '').split('.').reduce((acc, o) => acc * 256 + Number(o), 0);
}

function renderStats(all) {
  const identified = all.filter((d) => d.type && d.type !== 'unknown').length;
  const withMac = all.filter((d) => d.mac).length;
  const openPorts = all.reduce((n, d) => n + (d.ports?.length || 0), 0);
  const tiles = [
    { n: all.length, l: 'Devices', accent: true },
    { n: identified, l: 'Identified' },
    { n: withMac, l: 'With MAC' },
    { n: openPorts, l: 'Open ports' },
    { n: new Set(all.map((d) => d.vendor).filter(Boolean)).size, l: 'Vendors' },
  ];
  el.stats.innerHTML = tiles.map((t) => `
    <div class="stat${t.accent ? ' accent' : ''}">
      <span class="n">${t.n}</span><span class="l">${t.l}</span>
    </div>`).join('');
}

function renderFilters(all) {
  const counts = new Map();
  for (const d of all) {
    const t = d.type || 'unknown';
    counts.set(t, (counts.get(t) || 0) + 1);
  }
  const order = Object.keys(TYPE_META).filter((t) => counts.has(t));
  el.filters.innerHTML = order.map((t) => {
    const meta = TYPE_META[t];
    const active = state.typeFilter.has(t) ? ' active' : '';
    return `<button class="chip${active}" data-type="${t}">
      <span class="swatch" style="background:${meta.color}"></span>
      ${meta.icon} ${meta.label}
      <span class="count">${counts.get(t)}</span>
    </button>`;
  }).join('');

  for (const chip of el.filters.querySelectorAll('.chip')) {
    chip.addEventListener('click', () => {
      const t = chip.dataset.type;
      if (state.typeFilter.has(t)) state.typeFilter.delete(t);
      else state.typeFilter.add(t);
      render();
    });
  }
}

function renderGrid(devices) {
  el.grid.innerHTML = devices.map(cardHtml).join('');
  for (const card of el.grid.querySelectorAll('.card')) {
    card.addEventListener('click', () => openDrawer(card.dataset.ip));
  }
}

function cardHtml(d) {
  const meta = TYPE_META[d.type || 'unknown'];
  const badges = [];
  if (d.isSelf) badges.push('<span class="badge self">this machine</span>');
  if (d.isGateway) badges.push('<span class="badge hot">gateway</span>');
  for (const p of (d.ports || []).slice(0, 5)) {
    badges.push(`<span class="badge">${p.port}/${escapeHtml(p.name)}</span>`);
  }
  if ((d.ports?.length || 0) > 5) badges.push(`<span class="badge">+${d.ports.length - 5}</span>`);
  for (const s of (d.mdns?.serviceLabels || []).slice(0, 2)) {
    badges.push(`<span class="badge">${escapeHtml(s)}</span>`);
  }

  return `
  <article class="card${d.isSelf ? ' is-self' : ''}${d.isGateway ? ' is-gateway' : ''}"
           data-ip="${d.ip}" style="--type-color:${meta.color}">
    <div class="card-head">
      <div class="icon">${meta.icon}</div>
      <div class="card-title">
        <h3>${escapeHtml(d.displayName || d.ip)}</h3>
        <div class="ip">${d.ip}</div>
      </div>
    </div>
    <div class="type-row">
      <span class="type-tag">${escapeHtml(d.typeLabel || meta.label)}</span>
      <span class="conf">
        <span class="conf-bar"><i style="width:${d.confidence || 0}%"></i></span>${d.confidence || 0}%
      </span>
    </div>
    <div class="meta">
      ${metaRow('vendor', d.vendor || '—')}
      ${metaRow('mac', d.mac || '—')}
      ${d.model ? metaRow('model', d.model) : ''}
    </div>
    <div class="badges">${badges.join('')}</div>
  </article>`;
}

function metaRow(k, v) {
  return `<div class="meta-row"><span class="k">${k}</span><span class="v" title="${escapeHtml(v)}">${escapeHtml(v)}</span></div>`;
}

function renderTable(devices) {
  el.tableBody.innerHTML = devices.map((d) => {
    const meta = TYPE_META[d.type || 'unknown'];
    const ports = (d.ports || []).map((p) => p.port).join(', ') || '—';
    return `<tr data-ip="${d.ip}" style="--type-color:${meta.color}">
      <td><div class="name-cell"><span class="dot"></span>${escapeHtml(d.displayName || d.ip)}</div></td>
      <td class="mono">${d.ip}</td>
      <td>${meta.icon} ${escapeHtml(d.typeLabel || meta.label)} <span class="mono">${d.confidence || 0}%</span></td>
      <td>${escapeHtml(d.vendor || '—')}</td>
      <td class="mono">${d.mac || '—'}</td>
      <td class="mono">${escapeHtml(ports)}</td>
      <td class="mono">${escapeHtml((d.sources || []).join(', ') || '—')}</td>
    </tr>`;
  }).join('');
  for (const row of el.tableBody.querySelectorAll('tr')) {
    row.addEventListener('click', () => openDrawer(row.dataset.ip));
  }
}

// ---------------------------------------------------------------- drawer

function openDrawer(ip) {
  const d = state.devices.get(ip);
  if (!d) return;
  state.selected = ip;
  const meta = TYPE_META[d.type || 'unknown'];

  el.dName.textContent = d.displayName || d.ip;
  el.dSub.textContent = `${d.ip}${d.mac ? ` · ${d.mac}` : ''} · ${d.typeLabel || meta.label} (${d.confidence || 0}%)`;

  const sections = [];

  sections.push(section('Identity', dl([
    ['IP address', d.ip],
    ['MAC address', d.mac ? `${d.mac}${d.macRandomized ? ' (randomized)' : ''}` : '—'],
    ['Vendor', d.vendor || '—'],
    ['Model', d.model || '—'],
    ['Hostname (DNS)', d.hostname || '—'],
    ['mDNS name', d.mdns?.names?.join(', ') || '—'],
    ['NetBIOS name', d.netbios?.hostname || '—'],
    ['Workgroup', d.netbios?.workgroup || '—'],
    ['Seen via', (d.sources || []).join(', ') || '—'],
    ['Liveness', d.liveness || '—'],
  ])));

  if (d.evidence?.length || d.allEvidence?.length) {
    const top = (d.evidence || []).map((r) => `<li><span class="w">match</span><span>${escapeHtml(r)}</span></li>`);
    const others = (d.allEvidence || [])
      .filter((e) => e.type !== d.type)
      .slice(0, 8)
      .map((e) => `<li class="other"><span class="w">${TYPE_META[e.type]?.label || e.type}</span><span>${escapeHtml(e.reason)}</span></li>`);
    sections.push(section(
      `Why it was classified as "${d.typeLabel}"`,
      `<ul class="evidence">${top.join('')}${others.join('')}</ul>` +
      (d.alternatives?.length
        ? `<p style="color:var(--dim);font-size:12px;margin:10px 0 0">Runners-up: ${
          d.alternatives.map((a) => `${escapeHtml(a.label)} (${a.score})`).join(', ')}</p>`
        : ''),
    ));
  }

  sections.push(askPanelHtml(d));

  if (d.ports?.length) {
    sections.push(section('Open TCP ports', `<div class="port-list">${
      d.ports.map((p) => `<button class="port explainable" data-token="${p.port}"><b>${p.port}</b> <span>${escapeHtml(p.name)}</span></button>`).join('')
    }</div><p class="hint">Click a port for a plain-English explanation — no API key needed.</p>
    <div class="explain-out" id="explain-out" hidden></div>`));
  }

  if (d.http?.length) {
    // Only the URL cell is raw HTML; every device-supplied string is escaped first,
    // since banners and titles are attacker-controllable text.
    sections.push(section('Web services', d.http.map((b) => dl([
      ['URL', `<a class="link" href="${escapeHtml(b.url)}" target="_blank" rel="noreferrer">${escapeHtml(b.url)}</a>`],
      ['Status', escapeHtml(String(b.status))],
      ['Title', escapeHtml(b.title || '—')],
      ['Server', escapeHtml(b.server || '—')],
      ['Auth realm', escapeHtml(b.authRealm || '—')],
      ['TLS subject', escapeHtml(b.tls?.subjectCN || '—')],
    ], true)).join('<div style="height:10px"></div>')));
  }

  if (d.mdns) {
    sections.push(section('mDNS / Bonjour', dl([
      ['Services', d.mdns.serviceLabels?.join(', ') || '—'],
      ['Hostnames', d.mdns.hostnames?.join(', ') || '—'],
      ['Ports', d.mdns.ports?.join(', ') || '—'],
    ]) + (Object.keys(d.mdns.txt || {}).length
      ? `<pre class="raw">${escapeHtml(JSON.stringify(d.mdns.txt, null, 2))}</pre>` : '')));
  }

  if (d.ssdp) {
    sections.push(section('UPnP / SSDP', dl([
      ['Friendly name', d.ssdp.friendlyName || '—'],
      ['Manufacturer', d.ssdp.manufacturer || '—'],
      ['Model', [d.ssdp.modelName, d.ssdp.modelNumber].filter(Boolean).join(' ') || '—'],
      ['Description', d.ssdp.modelDescription || '—'],
      ['Device type', d.ssdp.deviceType || '—'],
      ['Server', d.ssdp.server || '—'],
      ['Location', d.ssdp.location || '—'],
    ])));
  }

  sections.push(section('Raw record', `<pre class="raw">${escapeHtml(JSON.stringify(d, null, 2))}</pre>`));

  el.drawerBody.innerHTML = sections.join('');
  el.drawer.hidden = false;
  el.scrim.hidden = false;

  wireExplainButtons();
  wireAskPanel(d);
}

// ---------------------------------------------------------------- explain (offline)

/** Port/service reference lookups. Served from the local knowledge base. */
function wireExplainButtons() {
  const out = document.getElementById('explain-out');
  for (const btn of el.drawerBody.querySelectorAll('.explainable')) {
    btn.addEventListener('click', async () => {
      const token = btn.dataset.token;
      for (const b of el.drawerBody.querySelectorAll('.explainable')) {
        b.classList.toggle('active', b === btn);
      }
      out.hidden = false;
      out.innerHTML = '<p class="muted">Looking up…</p>';
      try {
        const res = await fetch(`/api/knowledge?token=${encodeURIComponent(token)}`);
        if (!res.ok) { out.innerHTML = '<p class="muted">No reference entry for this one.</p>'; return; }
        const { entry } = await res.json();
        out.innerHTML = `
          <h5>${escapeHtml(entry.name)}</h5>
          <p><strong>What it is.</strong> ${escapeHtml(entry.what)}</p>
          <p><strong>In practice.</strong> ${escapeHtml(entry.practice)}</p>
          ${entry.implies ? `<p><strong>What it tells you.</strong> ${escapeHtml(entry.implies)}</p>` : ''}
          ${entry.risk ? `<p class="risk"><strong>Worth knowing.</strong> ${escapeHtml(entry.risk)}</p>` : ''}`;
      } catch {
        out.innerHTML = '<p class="muted">Lookup failed.</p>';
      }
    });
  }
}

// ---------------------------------------------------------------- ask the agent

function askPanelHtml(d) {
  return section('Ask about this device', `
    <div class="ask">
      <div class="ask-suggestions" id="ask-suggestions"></div>
      <form class="ask-form" id="ask-form">
        <input id="ask-input" type="text" placeholder="Ask anything about ${escapeHtml(d.ip)}…"
               autocomplete="off" spellcheck="false" />
        <button class="btn primary tiny" type="submit" id="ask-send">Ask</button>
      </form>
      <div class="ask-thread" id="ask-thread"></div>
    </div>`);
}

function wireAskPanel(device) {
  const form = document.getElementById('ask-form');
  const input = document.getElementById('ask-input');
  const thread = document.getElementById('ask-thread');
  const suggestions = document.getElementById('ask-suggestions');
  if (!form) return;

  const history = [];

  fetch(`/api/agent/suggestions?ip=${encodeURIComponent(device.ip)}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((data) => {
      if (!data) return;
      suggestions.innerHTML = data.questions
        .map((q) => `<button type="button" class="chip ask-chip">${escapeHtml(q)}</button>`).join('');
      for (const chip of suggestions.querySelectorAll('.ask-chip')) {
        chip.addEventListener('click', () => ask(chip.textContent.trim()));
      }
    })
    .catch(() => {});

  // Surface the missing-credentials case up front rather than on first question.
  fetch('/api/agent/status').then((r) => r.json()).then(({ available }) => {
    if (!available) {
      thread.innerHTML = `<div class="ask-note">The agent needs an Anthropic API key. Set
        <code>ANTHROPIC_API_KEY</code> in your environment and restart netscan.
        Port explanations above work without it.</div>`;
      input.disabled = true;
      document.getElementById('ask-send').disabled = true;
    }
  }).catch(() => {});

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (q) ask(q);
  });

  async function ask(question) {
    input.value = '';
    thread.insertAdjacentHTML('beforeend',
      `<div class="ask-q">${escapeHtml(question)}</div><div class="ask-a" data-streaming="1"></div>`);
    const answerEl = thread.lastElementChild;
    thread.scrollTop = thread.scrollHeight;

    try {
      const res = await fetch('/api/agent/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ip: device.ip, question, history }),
      });

      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({}));
        answerEl.innerHTML = `<span class="ask-err">${escapeHtml(err.error || `Request failed (${res.status})`)}</span>`;
        return;
      }

      // Parse the SSE stream by hand — EventSource cannot issue a POST.
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let answer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';
        for (const frame of frames) {
          const evMatch = frame.match(/^event: (.+)$/m);
          const dataMatch = frame.match(/^data: (.+)$/m);
          if (!evMatch || !dataMatch) continue;
          const payload = JSON.parse(dataMatch[1]);
          if (evMatch[1] === 'text') {
            answer += payload.chunk;
            answerEl.textContent = answer;
            thread.scrollTop = thread.scrollHeight;
          } else if (evMatch[1] === 'agenterror') {
            answerEl.innerHTML = `<span class="ask-err">${escapeHtml(payload.message)}</span>`;
          }
        }
      }

      answerEl.removeAttribute('data-streaming');
      if (answer) {
        history.push({ role: 'user', text: question }, { role: 'assistant', text: answer });
      }
    } catch (err) {
      answerEl.innerHTML = `<span class="ask-err">${escapeHtml(err.message)}</span>`;
    }
  }
}

function closeDrawer() {
  el.drawer.hidden = true;
  el.scrim.hidden = true;
  state.selected = null;
}

function section(title, inner) {
  return `<div class="section"><h4>${escapeHtml(title)}</h4>${inner}</div>`;
}

function dl(pairs, allowHtml = false) {
  return `<dl class="kv">${pairs.map(([k, v]) =>
    `<dt>${escapeHtml(k)}</dt><dd>${allowHtml ? v : escapeHtml(String(v))}</dd>`).join('')}</dl>`;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
