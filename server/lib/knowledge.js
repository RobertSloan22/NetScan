/**
 * Deterministic explanations for everything a scan can surface.
 *
 * This is the layer that answers "what does 3389/rdp actually mean" with no API
 * key, no network call, and no model. The agent in agent.js sits on top of it and
 * reasons about combinations; this file supplies the ground truth it reasons from,
 * which keeps the agent from inventing protocol facts.
 *
 * Each entry: what it is, what it's for in practice, and what its presence implies
 * about the device. `risk` is a plain-language note, not a CVE feed.
 */

export const PORT_KNOWLEDGE = {
  21: {
    name: 'FTP', what: 'File Transfer Protocol — the original way to move files between machines.',
    practice: 'Almost always a NAS, a printer with a scan-to-folder feature, or an old embedded device. Modern file sharing uses SMB or a web UI instead.',
    implies: 'Storage device or legacy embedded gear.',
    risk: 'Plain FTP sends the password in clear text. Anyone on the same network can read it.',
  },
  22: {
    name: 'SSH', what: 'Secure Shell — encrypted remote command line access.',
    practice: 'Someone can log into this device and type commands. Standard on Linux servers, Macs with Remote Login enabled, Raspberry Pis, routers, and NAS units.',
    implies: 'A real operating system, not a simple appliance. Usually Linux or macOS.',
    risk: 'Safe protocol, but a weak or default password here gives away full control of the device.',
  },
  23: {
    name: 'Telnet', what: 'Unencrypted remote command line — the predecessor to SSH.',
    practice: 'Effectively obsolete. Still found on old switches, IP cameras, DVRs, and cheap IoT gear that never got updated.',
    implies: 'Older embedded device, often one the vendor has stopped supporting.',
    risk: 'Everything including the password travels in clear text. This is the port that built the Mirai botnet.',
  },
  25: { name: 'SMTP', what: 'Mail transfer — how mail servers hand messages to each other.', practice: 'On a home network this is unusual: a mail server, a printer configured to email scans, or a NAS sending alerts.', implies: 'Something configured to send email.', risk: 'An open relay can be abused to send spam in your name.' },
  53: {
    name: 'DNS', what: 'Domain Name System — turns names like google.com into IP addresses.',
    practice: 'Your router almost always answers on this port; every device on the network asks it to look up names. A Pi-hole or AdGuard box also does.',
    implies: 'Router, gateway, or a dedicated DNS/ad-blocking server.',
    risk: 'Low on a LAN. A DNS server reachable from the internet can be abused to amplify attacks.',
  },
  80: {
    name: 'HTTP', what: 'Unencrypted web traffic — a website or web interface.',
    practice: 'The device has a web page you can open in a browser. On a LAN this is nearly always a management/config UI: router settings, printer status, camera viewer, NAS dashboard.',
    implies: 'Something with a browser-based admin interface.',
    risk: 'Unencrypted, so the login password is visible to anyone sniffing the network.',
  },
  111: { name: 'rpcbind', what: 'A directory service that tells clients which port other Unix services are on.', practice: 'Companion to NFS file sharing on Linux and Unix systems.', implies: 'A Unix-like system sharing files.', risk: 'Historically used to amplify denial-of-service attacks; should not face the internet.' },
  135: {
    name: 'MS RPC', what: 'Microsoft Remote Procedure Call endpoint mapper.',
    practice: 'Core Windows plumbing. It is how Windows machines ask each other to run operations remotely — domain logins, management tools, printer sharing.',
    implies: 'This is a Windows machine. Very strong signal.',
    risk: 'Should never be exposed to the internet; it has a long history of exploitable bugs.',
  },
  139: {
    name: 'NetBIOS Session', what: 'The older Windows file and printer sharing channel.',
    practice: 'Legacy partner to port 445. Still open on most Windows machines and on Samba servers and NAS units for backwards compatibility.',
    implies: 'Windows, or a device pretending to be Windows for file sharing (NAS, printer).',
    risk: 'Ancient protocol. Leaks machine and workgroup names to anyone who asks — which is exactly how this scanner got the device name.',
  },
  143: { name: 'IMAP', what: 'Mail retrieval — how a mail client reads messages off a server.', practice: 'Rare on a home LAN unless someone runs their own mail server.', implies: 'A mail server.', risk: 'Unencrypted variant; port 993 is the TLS version.' },
  443: {
    name: 'HTTPS', what: 'Encrypted web traffic.',
    practice: 'Same as port 80 but with TLS. On a LAN the certificate is usually self-signed, which is why browsers show a warning for router and NAS admin pages.',
    implies: 'A web interface that at least encrypts the connection.',
    risk: 'Much better than port 80. A self-signed certificate is normal for local devices.',
  },
  445: {
    name: 'SMB', what: 'Server Message Block — Windows file and printer sharing.',
    practice: 'This is how Windows maps network drives and shares printers. Also spoken by NAS units (Synology, QNAP), Samba on Linux, and macOS file sharing.',
    implies: 'Windows machine or a network file share. Combined with 135 and 139 it is almost certainly Windows.',
    risk: 'The WannaCry and EternalBlue attacks used this port. Fine inside a LAN, catastrophic if exposed to the internet.',
  },
  515: { name: 'LPD', what: 'Line Printer Daemon — a printing protocol from the 1980s.', practice: 'Still supported by nearly every network printer for compatibility.', implies: 'A printer. Very strong signal.', risk: 'No authentication. Anyone on the network can print.' },
  548: { name: 'AFP', what: 'Apple Filing Protocol — the classic Mac file sharing protocol.', practice: 'Older Macs and Time Machine backup targets. Apple has largely replaced it with SMB.', implies: 'A Mac or a NAS configured for Time Machine.', risk: 'Deprecated by Apple.' },
  554: {
    name: 'RTSP', what: 'Real Time Streaming Protocol — live video and audio streams.',
    practice: 'This is the standard way IP cameras publish their video feed. Recording software connects here to pull the stream.',
    implies: 'A camera or a video recorder (NVR/DVR). Very strong signal.',
    risk: 'Many cameras ship with default or no credentials on this port, leaving the video feed open to anyone on the network.',
  },
  631: { name: 'IPP', what: 'Internet Printing Protocol — the modern standard for network printing.', practice: 'What AirPrint and driverless printing use. Also how CUPS on Mac and Linux exposes printers.', implies: 'A printer, or a computer sharing one.', risk: 'Generally low; the admin interface may be unauthenticated.' },
  993: { name: 'IMAPS', what: 'Encrypted mail retrieval.', practice: 'A mail server. Rare on a home LAN.', implies: 'Mail server.', risk: 'Low — this is the encrypted variant.' },
  1400: { name: 'Sonos', what: 'The control port Sonos speakers use.', practice: 'The Sonos app talks to speakers here to change volume, group rooms, and pick sources.', implies: 'A Sonos speaker or amp. Essentially definitive.', risk: 'Unauthenticated by design — anyone on your Wi-Fi can control the music.' },
  1433: { name: 'MSSQL', what: 'Microsoft SQL Server database.', practice: 'A real database server. On a home network this usually means a work laptop or a self-hosted application.', implies: 'A Windows server or developer machine.', risk: 'A database directly reachable on the network is worth locking down.' },
  1723: { name: 'PPTP', what: 'An old VPN protocol.', practice: 'Some routers still offer it for remote access into the home network.', implies: 'A router with VPN features.', risk: 'PPTP encryption is broken and has been for years. Use WireGuard or OpenVPN instead.' },
  1883: { name: 'MQTT', what: 'A lightweight publish/subscribe messaging protocol built for small devices.', practice: 'The backbone of most DIY smart homes — Home Assistant, Zigbee2MQTT, ESPHome and Tasmota devices all speak it.', implies: 'A smart home hub or an IoT message broker.', risk: 'Often runs with no authentication, which exposes every sensor reading and lets anyone send commands.' },
  2049: { name: 'NFS', what: 'Network File System — the Unix equivalent of SMB.', practice: 'Linux and NAS file shares, often mounted by servers rather than desktops.', implies: 'A NAS or Linux file server.', risk: 'Classic NFS trusts whatever user ID the client claims.' },
  2323: { name: 'Telnet (alt)', what: 'Telnet on a non-standard port.', practice: 'Almost exclusively cheap IoT devices. This port is scanned constantly by botnets.', implies: 'An IoT device with a weak remote shell.', risk: 'High. This is a well-known botnet target.' },
  3000: { name: 'HTTP (dev)', what: 'The conventional port for a development web server.', practice: 'Node.js, React, Grafana, and many self-hosted apps default here.', implies: 'A developer machine or a self-hosted application.', risk: 'Dev servers often have no authentication.' },
  3306: { name: 'MySQL', what: 'MySQL / MariaDB database.', practice: 'Backs self-hosted apps — Nextcloud, WordPress, Home Assistant recorder.', implies: 'A server or NAS running applications.', risk: 'Should be bound to localhost unless something remote genuinely needs it.' },
  3389: {
    name: 'RDP', what: 'Remote Desktop Protocol — full graphical remote control of a Windows machine.',
    practice: 'Someone can connect and see and use the actual Windows desktop, as if sitting at it. Enabled on Windows Pro machines; Home edition cannot host it.',
    implies: 'A Windows machine, and specifically Pro or Enterprise edition.',
    risk: 'The single most attacked port on the internet. Inside a LAN it is normal, but it must never be port-forwarded without a VPN in front of it.',
  },
  4370: { name: 'Hikvision service', what: 'A proprietary service port used by Hikvision cameras and recorders.', practice: 'Used by the vendor apps to discover and configure cameras.', implies: 'A Hikvision (or rebadged Hikvision) camera or NVR.', risk: 'Hikvision firmware has had serious remotely exploitable bugs.' },
  5000: { name: 'UPnP / admin HTTP', what: 'A common alternative web port.', practice: 'Synology NAS admin, UPnP device descriptions, and various self-hosted apps all use it.', implies: 'A NAS or an application server.', risk: 'Depends entirely on what is behind it.' },
  5001: { name: 'HTTPS admin', what: 'The TLS counterpart to port 5000.', practice: 'Synology DSM secure admin interface most often.', implies: 'A NAS.', risk: 'Low — encrypted.' },
  5060: { name: 'SIP', what: 'Session Initiation Protocol — sets up voice and video calls.', practice: 'Desk phones, VoIP adapters, and PBX systems.', implies: 'A VoIP phone or phone system.', risk: 'A SIP device reachable from the internet gets brute-forced for toll fraud within hours.' },
  5353: { name: 'mDNS', what: 'Multicast DNS — name resolution with no DNS server, using .local names.', practice: 'This is Bonjour / Avahi. It is how AirPlay, AirPrint, Chromecast, and printer auto-discovery find each other.', implies: 'Almost anything modern. Not a strong type signal on its own.', risk: 'Broadcasts device names and services to the whole network — useful to you, and to an attacker.' },
  5432: { name: 'PostgreSQL', what: 'PostgreSQL database.', practice: 'Backs self-hosted applications and development work.', implies: 'A server or developer machine.', risk: 'Should not be broadly reachable.' },
  5555: { name: 'ADB', what: 'Android Debug Bridge — developer access to an Android device.', practice: 'Normally used over USB. Over the network it means someone enabled wireless debugging, or the device shipped with it on.', implies: 'An Android device, TV box, or tablet.', risk: 'High. Open ADB grants near-complete control with no password.' },
  5900: { name: 'VNC', what: 'Virtual Network Computing — graphical remote control, cross-platform.', practice: 'macOS Screen Sharing, Linux remote desktop, and many single-board computers.', implies: 'A desktop machine with remote viewing enabled.', risk: 'Classic VNC has weak encryption and an 8-character password limit.' },
  6379: { name: 'Redis', what: 'An in-memory data store used for caching and queues.', practice: 'Supports self-hosted applications.', implies: 'An application server.', risk: 'Redis historically had no authentication by default and was widely exploited because of it.' },
  7000: { name: 'AirPlay', what: 'Apple AirPlay receiver port.', practice: 'How an iPhone or Mac streams audio and video to an Apple TV, HomePod, or compatible speaker or smart TV.', implies: 'An Apple device or an AirPlay-capable TV/speaker.', risk: 'Low.' },
  8006: { name: 'Proxmox', what: 'The Proxmox Virtual Environment web interface.', practice: 'Proxmox is a hypervisor — this machine runs virtual machines and containers.', implies: 'A virtualization host. Essentially definitive.', risk: 'Full control of every VM on the box sits behind this login.' },
  8008: { name: 'Chromecast HTTP', what: 'The Google Cast device description port.', practice: 'Reports the device name and capabilities to the Google Home app.', implies: 'A Chromecast, Google/Nest speaker or display, or an Android TV.', risk: 'Unauthenticated; leaks the device name and current activity.' },
  8009: { name: 'Google Cast', what: 'The Google Cast control channel.', practice: 'How a phone tells a Chromecast what to play.', implies: 'A Chromecast or Cast-enabled TV or speaker. Very strong signal.', risk: 'Anyone on the network can cast to it — the protocol has no pairing step.' },
  8080: { name: 'HTTP (alt)', what: 'The most common alternative web port.', practice: 'Used when port 80 is taken, and by proxies, cameras, printers, and self-hosted apps.', implies: 'A secondary web interface.', risk: 'Depends on what it serves.' },
  8081: { name: 'HTTP (alt 2)', what: 'Another alternative web port.', practice: 'Same idea as 8080 — a second or third web service on one host.', implies: 'A secondary web interface.', risk: 'Depends on what it serves.' },
  8443: { name: 'HTTPS (alt)', what: 'The TLS counterpart to 8080.', practice: 'Common for management interfaces — Unifi controllers, cameras, appliances.', implies: 'A secure admin interface.', risk: 'Low; encrypted.' },
  8883: { name: 'MQTT over TLS', what: 'Encrypted MQTT.', practice: 'A properly secured IoT message broker.', implies: 'A smart home hub.', risk: 'Low — this is MQTT done correctly.' },
  9000: { name: 'HTTP admin', what: 'A common port for management dashboards.', practice: 'Portainer (Docker management), some NAS interfaces, and various self-hosted tools.', implies: 'A server running containers or management software.', risk: 'Portainer here means control of every container on the host.' },
  9100: {
    name: 'JetDirect / raw print', what: 'Raw printing — send bytes to this port and the printer prints them.',
    practice: 'HP invented it and everyone copied it. It is the simplest possible network printing: no protocol negotiation, no driver handshake, just data straight to the print engine.',
    implies: 'A printer. This is the strongest printer signal there is.',
    risk: 'No authentication at all. Anyone on the network can print anything, and on many models can change settings or read the display.',
  },
  32400: { name: 'Plex', what: 'Plex Media Server.', practice: 'Streams a personal movie, TV, and music library to apps and TVs.', implies: 'A media server — often a NAS or an always-on PC.', risk: 'Low if kept on the LAN.' },
  47808: { name: 'BACnet', what: 'A building automation protocol.', practice: 'HVAC controllers, thermostats, lighting systems, and access control in commercial buildings.', implies: 'Building management equipment.', risk: 'BACnet has essentially no security model; it assumes a trusted network.' },
  49152: { name: 'UPnP (dynamic)', what: 'The start of the dynamic/ephemeral port range, often used by UPnP services.', practice: 'Devices pick a port here for their UPnP description service; cameras and media devices commonly land on it.', implies: 'Weak signal on its own — pair it with other evidence.', risk: 'Depends on the service behind it.' },
  62078: {
    name: 'iOS lockdown', what: 'The service iTunes and Finder use to talk to an iPhone or iPad over Wi-Fi.',
    practice: 'Handles Wi-Fi sync, backups, and device pairing. It runs on every iPhone and iPad and on nothing else.',
    implies: 'An iPhone or iPad. This is effectively a fingerprint — no other device family opens this port.',
    risk: 'Low. It requires an existing trust pairing before it will do anything useful.',
  },
};

/** mDNS/Bonjour service types, keyed the way the scanner records them. */
export const SERVICE_KNOWLEDGE = {
  '_airplay._tcp': { name: 'AirPlay', what: 'Apple video and screen streaming.', practice: 'Lets an iPhone or Mac mirror its screen or send video here. Apple TVs, HomePods, and most modern smart TVs advertise it.', implies: 'Apple TV, smart TV, or AirPlay speaker.' },
  '_raop._tcp': { name: 'AirPlay Audio', what: 'Remote Audio Output Protocol — the audio-only half of AirPlay.', practice: 'Streams music to a speaker. HomePods, AirPort Expresses, and many third-party speakers use it.', implies: 'A speaker or audio receiver.' },
  '_companion-link._tcp': { name: 'Apple Companion Link', what: 'The channel Apple devices use to coordinate with each other.', practice: 'Powers Handoff, Universal Clipboard, and Continuity between a Mac, iPhone, and iPad on the same account.', implies: 'An Apple device signed into an iCloud account.' },
  '_googlecast._tcp': { name: 'Google Cast', what: 'The discovery half of Chromecast.', practice: 'How the Google Home app and cast buttons in apps find the device.', implies: 'Chromecast, Nest speaker/display, or Android TV.' },
  '_spotify-connect._tcp': { name: 'Spotify Connect', what: 'Lets the Spotify app hand playback to this device.', practice: 'Found on speakers, receivers, and TVs.', implies: 'An audio playback device.' },
  '_sonos._tcp': { name: 'Sonos', what: 'Sonos device advertisement.', practice: 'How the Sonos app finds speakers and builds the room list.', implies: 'A Sonos speaker or amp.' },
  '_hap._tcp': { name: 'HomeKit', what: 'HomeKit Accessory Protocol.', practice: 'The device can be added to the Apple Home app and controlled by Siri.', implies: 'A smart home accessory — bulb, plug, sensor, lock, or thermostat.' },
  '_matter._tcp': { name: 'Matter', what: 'The cross-vendor smart home standard backed by Apple, Google, Amazon, and Samsung.', practice: 'A Matter device works with any Matter hub regardless of brand.', implies: 'A modern smart home accessory.' },
  '_ipp._tcp': { name: 'IPP Printing', what: 'Internet Printing Protocol advertisement.', practice: 'This is what makes a printer appear automatically on a Mac, iPhone, or Windows PC with no driver install. AirPrint is built on it.', implies: 'A printer.' },
  '_printer._tcp': { name: 'LPR Printing', what: 'The older line-printer protocol advertisement.', practice: 'Legacy compatibility alongside IPP.', implies: 'A printer.' },
  '_pdl-datastream._tcp': { name: 'Raw Printing', what: 'Advertises raw printing on port 9100.', practice: 'The discovery counterpart to JetDirect.', implies: 'A printer.' },
  '_scanner._tcp': { name: 'Network Scanner', what: 'Advertises scan-over-network capability.', practice: 'Lets you scan from the computer without touching the device.', implies: 'A multifunction printer or a standalone scanner.' },
  '_smb._tcp': { name: 'SMB File Sharing', what: 'Advertises Windows-style file shares.', practice: 'Makes the device appear under Network in Explorer or Finder.', implies: 'A NAS, a file server, or a computer sharing folders.' },
  '_afpovertcp._tcp': { name: 'Apple File Sharing', what: 'Advertises AFP shares.', practice: 'Older Mac file sharing and Time Machine targets.', implies: 'A Mac or a Time Machine-capable NAS.' },
  '_ssh._tcp': { name: 'SSH', what: 'Advertises remote shell access.', practice: 'Makes the device show up in SSH client browsers.', implies: 'A Linux/Unix system or a Mac with Remote Login on.' },
  '_rfb._tcp': { name: 'VNC', what: 'Advertises graphical remote access.', practice: 'macOS Screen Sharing advertises this.', implies: 'A desktop with screen sharing enabled.' },
  '_workstation._tcp': { name: 'Workstation', what: 'A generic "I am a computer" advertisement.', practice: 'Published by Avahi on Linux and by macOS.', implies: 'A general-purpose computer.' },
  '_device-info._tcp': { name: 'Device Info', what: 'Carries a model identifier string.', practice: 'This is where an iPhone says "iPhone15,2" — the single most precise identification a device volunteers.', implies: 'Read the model string; it names the exact hardware.' },
  '_esphomelib._tcp': { name: 'ESPHome', what: 'An ESP32/ESP8266 device running ESPHome firmware.', practice: 'DIY smart home hardware, usually paired with Home Assistant.', implies: 'A hobbyist-built sensor, switch, or light.' },
  '_hue._tcp': { name: 'Philips Hue', what: 'A Philips Hue bridge.', practice: 'The hub that controls Hue bulbs over Zigbee.', implies: 'A Hue bridge.' },
  '_nvstream._tcp': { name: 'NVIDIA GameStream', what: 'Streams PC games to another device.', practice: 'Runs on a gaming PC with an NVIDIA GPU.', implies: 'A gaming desktop.' },
};

/** Concepts the UI exposes as fields, explained the same way. */
export const CONCEPT_KNOWLEDGE = {
  mac: {
    name: 'MAC address',
    what: 'A 48-bit hardware address burned into the network adapter, written as six hex pairs.',
    practice: 'It identifies the device on the local network segment specifically. Unlike an IP address, which your router hands out and can change, the MAC generally stays with the hardware. The first three bytes are assigned to a manufacturer, which is how this scanner names vendors.',
    implies: 'The first half identifies who built the network chip — not always who built the device, since many products use third-party Wi-Fi modules.',
  },
  randomizedMac: {
    name: 'Randomized MAC',
    what: 'A MAC address the device invented rather than one assigned to a manufacturer.',
    practice: 'iOS, Android, Windows, and macOS now generate a different MAC for each Wi-Fi network by default, so you cannot be tracked across networks by hardware address. You can spot one by the second hex digit: 2, 6, A, or E means locally administered.',
    implies: 'The vendor cannot be looked up, and the address will change. This is a privacy feature working as intended, not a sign of anything suspicious.',
  },
  arp: {
    name: 'ARP',
    what: 'Address Resolution Protocol — asks "who has this IP address?" and gets a MAC address back.',
    practice: 'Every device must answer ARP to communicate at all, which makes it the most reliable presence check available. A device can silently drop pings and refuse every port, but if it is talking on the network it has an ARP entry.',
    implies: 'An ARP entry proves the device exists on this network segment right now.',
  },
  confidence: {
    name: 'Confidence',
    what: 'How strongly the collected evidence supports the assigned device type.',
    practice: 'Every signal — an open port, a service advertisement, a vendor prefix, a web page title — votes for one or more device types. The score blends how much total evidence the winner has against how far ahead it is of the runner-up.',
    implies: 'A high score means several independent signals agreed. A low score means the guess rests on one weak clue.',
  },
  gateway: {
    name: 'Gateway',
    what: 'The device that forwards traffic between your local network and everything outside it.',
    practice: 'Your router. Every request to the internet passes through it, which also makes it the device most worth keeping updated.',
    implies: 'Read from the routing table, so this is a fact rather than an inference.',
  },
};

/** Look up an explanation by a token the UI holds — a port number or service name. */
export function explain(token) {
  if (token === null || token === undefined) return null;
  const asPort = Number(token);
  if (Number.isInteger(asPort) && PORT_KNOWLEDGE[asPort]) {
    return { kind: 'port', id: asPort, ...PORT_KNOWLEDGE[asPort] };
  }
  const key = String(token);
  if (SERVICE_KNOWLEDGE[key]) return { kind: 'service', id: key, ...SERVICE_KNOWLEDGE[key] };
  if (CONCEPT_KNOWLEDGE[key]) return { kind: 'concept', id: key, ...CONCEPT_KNOWLEDGE[key] };
  return null;
}

/**
 * Everything relevant to one device, as compact reference text.
 * The agent receives this so it explains from these facts rather than from memory.
 */
export function briefFor(device) {
  const lines = [];
  for (const p of device.ports || []) {
    const k = PORT_KNOWLEDGE[p.port];
    if (k) lines.push(`PORT ${p.port} (${k.name}): ${k.what} In practice: ${k.practice} Implies: ${k.implies} Risk: ${k.risk}`);
    else lines.push(`PORT ${p.port} (${p.name}): no reference entry.`);
  }
  for (const s of device.mdns?.services || []) {
    const k = SERVICE_KNOWLEDGE[s];
    if (k) lines.push(`SERVICE ${s} (${k.name}): ${k.what} In practice: ${k.practice} Implies: ${k.implies}`);
  }
  if (device.macRandomized) {
    const k = CONCEPT_KNOWLEDGE.randomizedMac;
    lines.push(`CONCEPT ${k.name}: ${k.what} In practice: ${k.practice}`);
  }
  if (device.isGateway) {
    const k = CONCEPT_KNOWLEDGE.gateway;
    lines.push(`CONCEPT ${k.name}: ${k.what} In practice: ${k.practice}`);
  }
  return lines.join('\n');
}

/** Questions worth offering for this specific device, based on what it exposes. */
export function suggestedQuestions(device) {
  const q = ['What is this device, and how do you know?'];
  const ports = new Set((device.ports || []).map((p) => p.port));

  if (ports.size) q.push('What do these open ports let someone do?');
  if (device.type === 'unknown') q.push('Why could you not identify this, and how would I find out?');
  if (ports.has(3389) || ports.has(22) || ports.has(5900)) q.push('Someone can remotely control this — should that worry me?');
  if (ports.has(23) || ports.has(2323) || ports.has(21)) q.push('Is this using an insecure protocol?');
  if (ports.has(9100) || ports.has(515)) q.push('Can anyone on my network print to this?');
  if (ports.has(554) || device.type === 'camera') q.push('Who can watch this camera feed?');
  if (device.macRandomized) q.push('Why is the vendor unknown for this device?');
  if (device.isGateway) q.push('What does my router expose, and is that normal?');
  if ((device.mdns?.services || []).length) q.push('What is this device advertising to the network?');
  q.push('Is anything here unusual or worth locking down?');

  return [...new Set(q)].slice(0, 6);
}
