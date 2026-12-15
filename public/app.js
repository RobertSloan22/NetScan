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
  view: 'radar',
  sort: 'ip',
  search: '',
  typeFilter: new Set(),
  scanning: false,
  selected: null,
  stream: null,
  scanId: null,
  options: null,
  refreshTimer: null,
  refreshing: false,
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
  dName: $('d-name'), dSub: $('d-sub'), toolbar: document.querySelector('.toolbar'),
};

// ---------------------------------------------------------------- bootstrap

init();

async function init() {
  wireEvents();
  wireRadar();
  render();
  await loadInterfaces();
  await resumeExistingScan();
  connectStream();
}

function wireEvents() {
  el.scan.addEventListener('click', () => startScan());
  $('auto-refresh').checked = localStorage.getItem('auto-refresh') !== 'off';
  $('auto-refresh').onchange = scheduleRefresh;
  window.addEventListener('storage', event => {
    if (event.key !== 'auto-refresh') return;
    $('auto-refresh').checked = event.newValue !== 'off';
    scheduleRefresh();
  });
  el.cancel.addEventListener('click', cancelScan);
  el.exportBtn.addEventListener('click', () => { window.location.href = '/api/export'; });
  el.settingsBtn.addEventListener('click', () => { el.settings.hidden = !el.settings.hidden; });

  el.search.addEventListener('input', (e) => { state.search = e.target.value.toLowerCase(); render(); });
  el.sort.addEventListener('change', (e) => { state.sort = e.target.value; render(); });

  for (const btn of document.querySelectorAll('.seg-btn')) {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.seg-btn').forEach((b) => { b.classList.toggle('active', b === btn); b.setAttribute('aria-selected', b === btn); });
      state.view = btn.dataset.view;
      render();
    });
  }

  $('drawer-close').addEventListener('click', closeDrawer);
  $('reset').onclick = resetFilters;
  $('overview-chat').onclick = () => {
    el.dName.textContent = 'Inventory assistant';
    el.dSub.textContent = $('summary').textContent;
    el.drawerBody.innerHTML = askPanelHtml();
    el.drawer.showModal();
    wireAskPanel();
  };
  el.drawer.onclick = e => {
    if (e.target === el.drawer && e.clientX < el.drawer.getBoundingClientRect().left) closeDrawer();
  };
  $('results').onkeydown = e => {
    if (!e.target.closest("button") && e.target.dataset.ip && ['Enter', ' '].includes(e.key)) {
      e.preventDefault();
      openDrawer(e.target.dataset.ip);
    }
  };
  document.addEventListener('keydown', (e) => {
    if (el.drawer.open || e.target.matches('input,select,textarea')) return;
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
    state.scanId = scan.id;
    state.options = scan.options || { interface: scan.target?.interface, cidr: scan.target?.cidr };
    if (scan.target) setTarget(scan.target);
    if (scan.status === 'complete' || scan.status === 'running') scheduleRefresh();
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
    if (state.refreshing) return;
    state.devices.set(device.ip, device);
    render();
  });
  stream.addEventListener('phase', (e) => {
    const p = JSON.parse(e.data);
    setPhase(p.phase, p.message, p.scanned, p.total);
    if (p.phase !== 'complete') { state.scanning = true; applyScanningState(); }
  });
  stream.addEventListener('done', (event) => {
    const scan = JSON.parse(event.data);
    stream.close();
    state.scanning = state.refreshing = false;
    if (scan.status === 'complete') {
      state.devices = new Map(scan.devices.map(device => [device.ip, device]));
      state.scanId = scan.id;
      state.options = scan.options || state.options;
      setPhase('complete', `Updated ${new Date(scan.finishedAt).toLocaleTimeString()} · ${state.devices.size} devices found.`, 1, 1);
    } else {
      clearInterval(state.refreshTimer);
      if (scan.status === 'cancelled') setPhase('cancelled', 'Scan cancelled.');
      else if (el.phaseChip.textContent !== 'error') setPhase('error', 'Scan failed. Start a new scan to retry.');
    }
    applyScanningState();
    render();
  });
  stream.addEventListener('scanerror', (e) => {
    setPhase('error', JSON.parse(e.data).message);
  });
  stream.addEventListener('idle', () => { state.scanning = false; applyScanningState(); });

  // EventSource reconnects on its own; re-subscribing to the newest scan needs a
  // fresh connection, so drop and rebuild after a short backoff.
  stream.onerror = () => {
    if (stream.readyState === EventSource.CLOSED) setTimeout(connectStream, 2000);
  };
}

function scheduleRefresh() {
  clearInterval(state.refreshTimer);
  const enabled = $('auto-refresh').checked;
  localStorage.setItem('auto-refresh', enabled ? 'on' : 'off');
  if (!enabled || !state.scanId) return;
  state.refreshTimer = setInterval(() => {
    if (!state.scanning) startScan(true);
  }, 60_000);
}

async function startScan(refresh = false) {
  const body = refresh ? { ...state.options, previousId: state.scanId } : {
    interface: $('opt-interface').value || undefined,
    cidr: $('opt-cidr').value.trim() || undefined,
    maxHosts: Number($('opt-maxhosts').value),
    discoveryMs: Number($('opt-discovery').value),
    probeTimeout: Number($('opt-timeout').value),
    concurrency: Number($('opt-concurrency').value),
  };

  state.stream?.close();
  state.scanning = true;
  state.refreshing = refresh;
  applyScanningState();
  setPhase('starting', refresh ? 'Refreshing inventory…' : 'Starting scan…', 0, 1);

  try {
    const res = await fetch('/api/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await res.json();
    if (!res.ok && !(res.status === 409 && result.id)) {
      throw new Error(result.error || `Scan failed (HTTP ${res.status})`);
    }
    state.scanId = result.id;
    if (!refresh) {
      state.options = body;
      state.devices.clear();
      resetFilters();
      scheduleRefresh();
    }
    connectStream();
  } catch (err) {
    setPhase('error', err.message);
    state.refreshing = state.scanning = false;
    applyScanningState();
  }
}

async function cancelScan() {
  $('auto-refresh').checked = false;
  scheduleRefresh();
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
  if (!state.devices.size) render();
}

// ---------------------------------------------------------------- rendering

function resetFilters() {
  state.typeFilter.clear();
  state.search = el.search.value = '';
  render();
}

function render() {
  const all = [...state.devices.values()];
  renderStats(all);
  renderFilters(all);

  const visible = sortDevices(all.filter(matchesFilters));

  el.toolbar.hidden = !all.length;
  $('reset').hidden = !state.search && !state.typeFilter.size;
  $('scope').hidden = state.view !== 'radar';
  el.empty.hidden = state.view === 'radar' || visible.length > 0;
  el.empty.querySelector('h2').textContent = all.length ? 'No matching devices'
    : state.scanning ? 'Looking for devices…' : 'Ready to discover devices';
  el.empty.querySelector('p').hidden = !!all.length || state.scanning;
  $('overview-chat').disabled = !all.length;
  if (!all.length) $('summary').textContent = 'Start a scan to see your device inventory.';
  el.grid.hidden = state.view !== 'grid' || all.length === 0;
  el.tableWrap.hidden = state.view !== 'table' || all.length === 0;

  if (state.view === 'radar') renderRadar(visible);
  else if (state.view === 'grid') renderGrid(visible);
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
  const unknown = all.length - identified;
  if (all.length) $('summary').textContent = unknown
    ? `${unknown} of ${all.length} devices still need identification. Select a device to review the evidence.`
    : 'Every device has an estimated type. Select one to see how it was identified.';
  const openPorts = all.reduce((n, d) => n + (d.ports?.length || 0), 0);
  const tiles = [
    { n: all.length, l: 'Devices', accent: true },
    { n: identified, l: 'Identified' },
    { n: unknown, l: 'Unidentified' },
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

function wireRadar() {
  const scope = $('scope');
  let active = [];
  function highlight(event) {
    const button = event.target.closest('button');
    active.forEach(node => node.classList.remove('linked'));
    active = [];
    if (!button) return;
    const index = button.dataset.index;
    active = [$('blips').children[index], $('contacts').children[index]];
    active.forEach(node => node.classList.add('linked'));
    const partner = active.find(node => node !== button);
    const pane = partner.closest('#contacts, .scope-scroll');
    const rect = partner.getBoundingClientRect();
    const bounds = pane.getBoundingClientRect();
    if (rect.top < bounds.top || rect.bottom > bounds.bottom ||
        rect.left < bounds.left || rect.right > bounds.right) {
      pane.scrollTop += rect.top - bounds.top - (bounds.height - rect.height) / 2;
      pane.scrollLeft += rect.left - bounds.left - (bounds.width - rect.width) / 2;
    }
  }
  scope.onpointerover = scope.onfocusin = highlight;
  scope.onpointerleave = () => active.forEach(node => node.classList.remove('linked'));
  scope.onclick = event => {
    const button = event.target.closest('button');
    if (button) openDrawer(button.dataset.ip);
  };
}

function renderRadar(devices) {
  const count = devices.length;
  $('radar-count').textContent = count;
  $('radar-help').textContent = count ? 'Select a blip or a device for details.'
    : state.devices.size ? 'No matches. Try clearing your filters.'
    : state.scanning ? 'Listening for devices…'
    : 'Choose Scan network to see devices appear here.';
  // Each successive ring fits six more targets at roughly constant spacing.
  let rings = 1;
  while (3 * rings * (rings + 1) < count) rings++;
  const dial = $('dial');
  dial.style.minWidth = (rings + 0.6) * 68 + 'px';
  const focused = document.activeElement;
  const restore = $('scope').contains(focused) ? focused.dataset.ip : null;
  const blips = [];
  const contacts = [];
  let ring = 1;
  devices.forEach((device, index) => {
    if (index >= 3 * ring * (ring + 1)) ring++;
    const start = 3 * ring * (ring - 1);
    const angle = ring * 2.4 + 2 * Math.PI * (index - start) / Math.min(6 * ring, count - start);
    const radius = 50 * ring / (rings + 0.6);
    const meta = TYPE_META[device.type] || TYPE_META.unknown;
    const name = escapeHtml(device.displayName || device.hostname || meta.label);
    const ip = escapeHtml(device.ip);
    const attrs = `data-ip="${ip}" data-index="${index}"`;
    const label = `${name} · ${ip} · ${meta.label}`;
    blips.push(`<button ${attrs} class="blip" aria-label="${label}" title="${label}"
      style="--dot:${meta.color};left:${50 + radius * Math.cos(angle)}%;top:${50 + radius * Math.sin(angle)}%">
      <span>${index + 1}</span></button>`);
    contacts.push(`<button ${attrs} style="--dot:${meta.color}">
      <span>${index + 1}</span><div><strong>${name}</strong><small>${ip} · ${meta.label}</small></div>›</button>`);
  });
  $('blips').innerHTML = blips.join('');
  $('contacts').innerHTML = contacts.join('');
  if (restore) {
    const index = devices.findIndex(d => d.ip === restore);
    const container = focused.classList.contains('blip') ? $('blips') : $('contacts');
    container.children[index]?.focus({ preventScroll: true });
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
           tabindex="0" data-ip="${d.ip}" style="--type-color:${meta.color}">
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
    return `<tr tabindex="0" data-ip="${d.ip}" style="--type-color:${meta.color}">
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

  const sections = [askPanelHtml(d)];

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
  el.drawer.showModal();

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
        { b.classList.toggle('active', b === btn); b.setAttribute('aria-selected', b === btn); };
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
  return section(d ? '✦ Ask AI about this device' : '✦ Ask AI about device types', `
    <div class="ask">
      <p class="muted">${d ? 'Device details including network addresses' : 'Only device totals by type'} will be sent to Anthropic along with your question and recent chat when you ask.</p>
      <div class="ask-suggestions" id="ask-suggestions"></div>
      <div class="ask-thread" id="ask-thread" aria-live="polite"></div>
      <form class="ask-form" id="ask-form" hidden>
        <input id="ask-input" aria-label="Question" maxlength="2000" placeholder="Ask a question…" autocomplete="off" />
        <button class="btn primary tiny" type="submit">Ask</button>
      </form>
    </div>`);
}

async function wireAskPanel(device) {
  const form = $('ask-form');
  const input = $('ask-input');
  const thread = $('ask-thread');
  const suggestions = $('ask-suggestions');
  const history = [];
  const controller = new AbortController();
  el.drawer.addEventListener('close', () => controller.abort(), { once: true });
  const { signal } = controller;
  thread.textContent = 'Checking AI availability…';
  try {
    const status = await fetch('/api/agent/status', { signal });
    if (!status.ok) throw new Error();
    if (!(await status.json()).available) {
      thread.innerHTML = '<div class="ask-note">To enable AI, set ANTHROPIC_API_KEY in .env and restart NetScan. Device details and port explanations work offline.</div>';
      return;
    }
  } catch {
    thread.textContent = 'Could not check AI availability. Reopen this panel to retry.';
    return;
  }
  thread.textContent = '';
  form.hidden = false;
  const questions = device
    ? fetch(`/api/agent/suggestions?ip=${encodeURIComponent(device.ip)}`, { signal }).then(r => r.json()).then(data => data.questions)
    : Promise.resolve(['Summarize my device mix', 'What does unidentified mean?', 'How should I interpret these counts?']);
  questions.then(items => {
    for (const q of items) {
      const chip = document.createElement('button');
      chip.className = 'chip ask-chip';
      chip.textContent = q;
      chip.onclick = () => ask(q);
      suggestions.append(chip);
    }
  }).catch(() => {});

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (q) ask(q);
  });

  async function ask(question) {
    if (form.inert) return;
    form.inert = suggestions.inert = true;
    input.value = '';
    thread.insertAdjacentHTML('beforeend',
      `<div class="ask-q">${escapeHtml(question)}</div><div class="ask-a" data-streaming="1"></div>`);
    const answerEl = thread.lastElementChild;
    thread.scrollTop = thread.scrollHeight;

    try {
      const res = await fetch('/api/agent/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({ ip: device?.ip, scope: device ? 'device' : 'overview', question, history: history.slice(-6) }),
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
      let finished = false;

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
          } else if (evMatch[1] === 'done') {
            finished = true;
          } else if (evMatch[1] === 'agenterror') {
            throw new Error(payload.message);
          }
        }
      }

      if (!finished) throw new Error('Connection interrupted. Please try again.');
      if (!answer) throw new Error('No answer received. Please try again.');
      history.push({ role: 'user', text: question }, { role: 'assistant', text: answer });
    } catch (err) {
      answerEl.innerHTML = `<span class="ask-err">${escapeHtml(err.message)}</span>`;
    } finally {
      answerEl.removeAttribute('data-streaming');
      form.inert = suggestions.inert = false;
      if (!signal.aborted) input.focus();
    }
  }
}

function closeDrawer() {
  el.drawer.close();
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
