/**
 * Device-type inference.
 *
 * Every signal we collected votes with a weight, votes accumulate per candidate
 * type, and the winner carries its supporting evidence so the UI can show *why*
 * a device was labelled the way it was. Nothing here is a hard rule — a printer
 * that also runs a web UI still classifies as a printer because the IPP evidence
 * outweighs the generic web evidence.
 */

export const DEVICE_TYPES = {
  router:    { label: 'Router / Gateway',   icon: 'router',   color: '#f0b429' },
  ap:        { label: 'Access Point',       icon: 'wifi',     color: '#f0b429' },
  computer:  { label: 'Computer',           icon: 'desktop',  color: '#4f9cf9' },
  server:    { label: 'Server',             icon: 'server',   color: '#7c5cff' },
  nas:       { label: 'NAS / Storage',      icon: 'drive',    color: '#7c5cff' },
  phone:     { label: 'Phone',              icon: 'phone',    color: '#2dd4a7' },
  tablet:    { label: 'Tablet',             icon: 'tablet',   color: '#2dd4a7' },
  printer:   { label: 'Printer / Scanner',  icon: 'printer',  color: '#ef6461' },
  camera:    { label: 'Camera',             icon: 'camera',   color: '#ef6461' },
  media:     { label: 'Media / TV',         icon: 'tv',       color: '#ff7ac6' },
  speaker:   { label: 'Speaker',            icon: 'speaker',  color: '#ff7ac6' },
  console:   { label: 'Game Console',       icon: 'gamepad',  color: '#ff7ac6' },
  iot:       { label: 'Smart Home / IoT',   icon: 'bulb',     color: '#38bdf8' },
  voip:      { label: 'VoIP Phone',         icon: 'headset',  color: '#38bdf8' },
  vehicle:   { label: 'Vehicle',            icon: 'car',      color: '#38bdf8' },
  virtual:   { label: 'Virtual Machine',    icon: 'cube',     color: '#94a3b8' },
  unknown:   { label: 'Unidentified',       icon: 'question', color: '#64748b' },
};

const VENDOR_CLASS_TO_TYPE = {
  apple: null, // resolved further down by service/port evidence
  mobile: 'phone',
  computer: 'computer',
  network: 'router',
  printer: 'printer',
  nas: 'nas',
  media: 'media',
  console: 'console',
  camera: 'camera',
  iot: 'iot',
  virtual: 'virtual',
  voip: 'voip',
  vehicle: 'vehicle',
};

export function classify(device) {
  const votes = new Map();
  const evidence = [];

  const vote = (type, weight, reason) => {
    if (!type || !DEVICE_TYPES[type]) return;
    votes.set(type, (votes.get(type) || 0) + weight);
    evidence.push({ type, weight, reason });
  };

  const ports = new Set((device.ports || []).map((p) => p.port));
  const services = new Set(device.mdns?.services || []);
  const txt = device.mdns?.txt || {};
  const ssdp = device.ssdp || {};
  const banners = device.http || [];
  const bannerText = banners
    .map((b) => [b.title, b.server, b.authRealm, b.generator, b.tls?.subjectCN, b.tls?.organization].filter(Boolean).join(' '))
    .join(' ')
    .toLowerCase();
  const ssdpText = [ssdp.server, ssdp.friendlyName, ssdp.manufacturer, ssdp.modelName,
    ssdp.modelDescription, ssdp.deviceType, ...(ssdp.targets || [])].filter(Boolean).join(' ').toLowerCase();
  const hostname = (device.hostname || device.mdns?.names?.[0] || device.netbios?.hostname || '').toLowerCase();

  // --- Topology ------------------------------------------------------------
  if (device.isGateway) vote('router', 60, 'Is this network\'s default gateway');
  if (device.isSelf) vote('computer', 80, 'This machine');

  // --- Vendor OUI ----------------------------------------------------------
  const vClass = device.vendorClass;
  if (vClass && VENDOR_CLASS_TO_TYPE[vClass]) {
    vote(VENDOR_CLASS_TO_TYPE[vClass], 30, `MAC vendor is a known ${vClass} manufacturer (${device.vendor})`);
  }

  // --- mDNS services -------------------------------------------------------
  const svcVotes = [
    ['_ipp._tcp', 'printer', 55], ['_ipps._tcp', 'printer', 55], ['_printer._tcp', 'printer', 55],
    ['_pdl-datastream._tcp', 'printer', 50], ['_scanner._tcp', 'printer', 45], ['_uscan._tcp', 'printer', 45],
    ['_googlecast._tcp', 'media', 55], ['_airplay._tcp', 'media', 40], ['_raop._tcp', 'speaker', 35],
    ['_spotify-connect._tcp', 'speaker', 40], ['_sonos._tcp', 'speaker', 60],
    ['_hap._tcp', 'iot', 45], ['_homekit._tcp', 'iot', 45], ['_matter._tcp', 'iot', 50],
    ['_matterc._udp', 'iot', 50], ['_esphomelib._tcp', 'iot', 60], ['_hue._tcp', 'iot', 60],
    ['_smb._tcp', 'nas', 20], ['_afpovertcp._tcp', 'nas', 25], ['_nfs._tcp', 'nas', 30],
    ['_adisk._tcp', 'nas', 35], ['_workstation._tcp', 'computer', 30],
    ['_apple-mobdev2._tcp', 'phone', 45], ['_companion-link._tcp', 'phone', 15],
    ['_rfb._tcp', 'computer', 25], ['_ssh._tcp', 'computer', 15],
    ['_nvstream._tcp', 'computer', 35], ['_plexmediasvr._tcp', 'server', 35],
  ];
  for (const [svc, type, weight] of svcVotes) {
    if (services.has(svc)) vote(type, weight, `Advertises ${svc} over mDNS`);
  }

  // Apple publishes an exact model string in _device-info TXT records.
  const model = txt.model || txt.md || txt.am || null;
  if (model) {
    const m = String(model).toLowerCase();
    if (/^iphone/.test(m)) vote('phone', 90, `mDNS model record: ${model}`);
    else if (/^ipad/.test(m)) vote('tablet', 90, `mDNS model record: ${model}`);
    else if (/^(macbook|imac|macmini|macpro|mac\d)/.test(m)) vote('computer', 90, `mDNS model record: ${model}`);
    else if (/^appletv|^audioaccessory/.test(m)) vote('media', 90, `mDNS model record: ${model}`);
    else if (/^watch/.test(m)) vote('phone', 60, `mDNS model record: ${model}`);
    else if (/^airport|^timecapsule/.test(m)) vote('router', 80, `mDNS model record: ${model}`);
    else vote('iot', 25, `mDNS model record: ${model}`);
  }

  // --- SSDP / UPnP ---------------------------------------------------------
  if (ssdpText) {
    const ssdpRules = [
      [/internetgatewaydevice|wanconnectiondevice|wfadevice/, 'router', 60, 'UPnP InternetGatewayDevice'],
      [/mediarenderer|dial-multiscreen|smarttv|dtv|tvdevice/, 'media', 50, 'UPnP MediaRenderer / DIAL'],
      [/mediaserver|plex|emby|jellyfin/, 'server', 35, 'UPnP MediaServer'],
      [/printer|printbasic|printenhanced/, 'printer', 55, 'UPnP printer service'],
      [/basic:1.*camera|onvif|networkcamera/, 'camera', 55, 'UPnP camera service'],
      [/sonos/, 'speaker', 70, 'Identifies as Sonos over UPnP'],
      [/roku/, 'media', 70, 'Identifies as Roku over UPnP'],
      [/xbox/, 'console', 80, 'Identifies as Xbox over UPnP'],
      [/playstation|ps4|ps5/, 'console', 80, 'Identifies as PlayStation over UPnP'],
      [/synology|qnap|diskstation|readynas/, 'nas', 70, 'Identifies as NAS over UPnP'],
    ];
    for (const [re, type, weight, reason] of ssdpRules) {
      if (re.test(ssdpText)) vote(type, weight, reason);
    }
  }

  // --- NetBIOS -------------------------------------------------------------
  if (device.netbios) {
    vote('computer', 35, `Answers NetBIOS as "${device.netbios.hostname}"`);
    if (device.netbios.isDomainController) vote('server', 60, 'NetBIOS domain controller role');
    if (device.netbios.isFileServer && !device.netbios.isDomainController) {
      vote('server', 10, 'NetBIOS file server role');
    }
  }

  // --- Open ports ----------------------------------------------------------
  const portRules = [
    [9100, 'printer', 65, 'Raw print port 9100 open'],
    [515, 'printer', 50, 'LPD print port 515 open'],
    [631, 'printer', 45, 'IPP port 631 open'],
    [554, 'camera', 50, 'RTSP stream port 554 open'],
    [4370, 'camera', 45, 'Hikvision service port open'],
    [3389, 'computer', 40, 'Windows Remote Desktop open'],
    [445, 'computer', 20, 'SMB port 445 open'],
    [62078, 'phone', 70, 'iOS lockdown service port open'],
    [5555, 'phone', 30, 'Android debug bridge port open'],
    [2049, 'nas', 45, 'NFS export port open'],
    [5000, 'nas', 10, 'Synology-style admin port open'],
    [5001, 'nas', 15, 'Synology HTTPS admin port open'],
    [32400, 'server', 55, 'Plex Media Server port open'],
    [8006, 'server', 55, 'Proxmox web interface port open'],
    [1883, 'iot', 40, 'MQTT broker port open'],
    [8009, 'media', 55, 'Chromecast port 8009 open'],
    [1400, 'speaker', 60, 'Sonos control port 1400 open'],
    [5060, 'voip', 55, 'SIP port 5060 open'],
    [53, 'router', 25, 'Answers DNS on port 53'],
    [1723, 'router', 25, 'PPTP VPN port open'],
    [22, 'computer', 10, 'SSH open'],
    [3306, 'server', 30, 'MySQL port open'],
    [5432, 'server', 30, 'PostgreSQL port open'],
    [6379, 'server', 30, 'Redis port open'],
    [1433, 'server', 30, 'MSSQL port open'],
    [47808, 'iot', 40, 'BACnet building-automation port open'],
  ];
  for (const [port, type, weight, reason] of portRules) {
    if (ports.has(port)) vote(type, weight, reason);
  }

  // --- HTTP banners --------------------------------------------------------
  if (bannerText) {
    const bannerRules = [
      [/router|gateway|openwrt|dd-wrt|pfsense|opnsense|edgeos|routeros|unifi|asuswrt|tomato/, 'router', 60],
      [/access point|wireless ap|wap\b/, 'ap', 45],
      [/printer|laserjet|officejet|deskjet|pixma|imageclass|workforce|ecotank|brother|cups/, 'printer', 60],
      [/camera|ipcam|webcam|nvr\b|dvr\b|surveillance|hikvision|dahua|amcrest|reolink/, 'camera', 60],
      [/synology|diskstation|qnap|truenas|freenas|unraid|openmediavault|readynas/, 'nas', 65],
      [/plex|jellyfin|emby|sonarr|radarr|nextcloud|home assistant|homeassistant|portainer|grafana|proxmox|jenkins|nginx|apache|iis/, 'server', 40],
      [/roku|chromecast|android tv|webos|tizen|firetv|shield/, 'media', 55],
      [/sonos|bluesound|heos/, 'speaker', 55],
      [/tasmota|esphome|shelly|sonoff|wled|zigbee2mqtt|zwave/, 'iot', 65],
      [/idrac|ilo\b|supermicro|ipmi|bmc\b/, 'server', 60],
      [/yealink|polycom|grandstream|snom/, 'voip', 60],
    ];
    for (const [re, type, weight] of bannerRules) {
      const m = bannerText.match(re);
      if (m) vote(type, weight, `Web interface mentions "${m[0]}"`);
    }
  }

  // --- Hostname heuristics -------------------------------------------------
  if (hostname) {
    const nameRules = [
      [/(router|gateway|gw-|modem|fritz|orbi|eero|velop|deco|archer|nighthawk)/, 'router', 40],
      [/(printer|print|hp[a-z0-9]*|epson|canon|brother|mfp)/, 'printer', 30],
      [/(cam|camera|doorbell|ring|nest-?cam|ipc)/, 'camera', 35],
      [/(nas|synology|diskstation|qnap|truenas|unraid)/, 'nas', 40],
      [/(iphone|ipad|android|galaxy|pixel|oneplus)/, 'phone', 45],
      [/(macbook|imac|desktop|laptop|pc-|-pc|workstation|thinkpad)/, 'computer', 35],
      [/(server|srv-|esxi|proxmox|docker|k8s|node\d)/, 'server', 35],
      [/(tv|roku|chromecast|firestick|shield|appletv|bravia)/, 'media', 40],
      [/(sonos|echo|alexa|homepod|speaker)/, 'speaker', 40],
      [/(bulb|plug|switch|sensor|thermostat|shelly|tasmota|esp-|esp32|esp8266|tuya|smartlife)/, 'iot', 45],
      [/(xbox|playstation|nintendo|switch-)/, 'console', 45],
    ];
    for (const [re, type, weight] of nameRules) {
      const m = hostname.match(re);
      if (m) vote(type, weight, `Hostname contains "${m[0]}"`);
    }
  }

  // --- Apple disambiguation ------------------------------------------------
  if (vClass === 'apple' && !model) {
    if (ports.has(62078)) vote('phone', 40, 'Apple device exposing the iOS lockdown port');
    else if (ports.has(22) || ports.has(548) || ports.has(445)) vote('computer', 35, 'Apple device with desktop file/remote services');
    else if (services.has('_airplay._tcp') && !services.has('_companion-link._tcp')) vote('media', 30, 'Apple AirPlay receiver');
    else vote('phone', 12, 'Apple device with no desktop services exposed (likely mobile)');
  }

  // Fall back to a generic computer read when SMB/RDP are the only real signal.
  if (!votes.size && (ports.has(80) || ports.has(443))) {
    vote('iot', 8, 'Only a web interface is exposed');
  }

  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
  const [topType, topScore] = ranked[0] || ['unknown', 0];
  const runnerUp = ranked[1]?.[1] || 0;

  // Confidence blends absolute evidence strength with the margin over second place.
  const strength = Math.min(1, topScore / 90);
  const margin = topScore > 0 ? Math.min(1, (topScore - runnerUp) / Math.max(topScore, 1) + 0.35) : 0;
  const confidence = topScore === 0 ? 0 : Math.round(Math.min(0.99, strength * 0.65 + margin * 0.35) * 100);

  return {
    type: topScore > 0 ? topType : 'unknown',
    typeLabel: DEVICE_TYPES[topScore > 0 ? topType : 'unknown'].label,
    confidence,
    alternatives: ranked.slice(1, 4).map(([t, s]) => ({
      type: t, label: DEVICE_TYPES[t].label, score: s,
    })),
    evidence: evidence
      .filter((e) => e.type === topType)
      .sort((a, b) => b.weight - a.weight)
      .map((e) => e.reason),
    allEvidence: evidence.sort((a, b) => b.weight - a.weight),
  };
}

/**
 * A human-facing product name, best-effort, from the richest source available.
 */
export function deriveModel(device) {
  const ssdp = device.ssdp || {};
  const txt = device.mdns?.txt || {};
  const candidates = [
    ssdp.modelName && ssdp.manufacturer ? `${ssdp.manufacturer} ${ssdp.modelName}` : null,
    ssdp.modelName,
    ssdp.friendlyName,
    txt.model || txt.md,
    txt.usb_MDL && txt.usb_MFG ? `${txt.usb_MFG} ${txt.usb_MDL}` : txt.usb_MDL,
    txt.ty,
    device.http?.find((b) => b.title)?.title,
    ssdp.server,
  ].filter((v) => typeof v === 'string' && v.trim().length > 1);
  return candidates[0]?.slice(0, 120) || null;
}
