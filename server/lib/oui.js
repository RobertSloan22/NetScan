import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUI_FILE = path.resolve(here, '../../data/oui.txt');

/**
 * Curated OUI prefixes for the vendors that actually show up on a home or small
 * office LAN, each tagged with a device class the classifier can lean on.
 *
 * This is deliberately partial. Drop the full IEEE registry at data/oui.txt
 * (https://standards-oui.ieee.org/oui/oui.txt) and it is merged in at startup
 * for complete coverage; the curated classes still win for the vendors below.
 */
const CURATED = {
  // --- Apple ---------------------------------------------------------------
  apple: ['00:03:93', '00:0a:27', '00:1b:63', '00:1e:c2', '00:23:df', '00:25:00', '00:26:bb',
    '04:0c:ce', '04:1e:64', '04:54:53', '08:00:07', '0c:30:21', '10:40:f3', '14:10:9f',
    '18:af:61', '1c:ab:a7', '20:c9:d0', '28:cf:e9', '28:e0:2c', '2c:b4:3a', '30:90:ab',
    '34:12:98', '34:c0:59', '38:c9:86', '3c:07:54', '40:a6:d9', '44:d8:84', '48:d7:05',
    '4c:8d:79', '50:ed:3c', '54:26:96', '58:55:ca', '5c:95:ae', '60:33:4b', '64:b9:e8',
    '68:96:7b', '6c:70:9f', '70:56:81', '74:e2:f5', '78:31:c1', '7c:6d:62', '80:e6:50',
    '84:38:35', '88:63:df', '8c:58:77', '90:b2:1f', '94:e9:6a', '98:5a:eb', '9c:04:eb',
    'a0:99:9b', 'a4:5e:60', 'a8:66:7f', 'ac:87:a3', 'b0:34:95', 'b4:f0:ab', 'b8:e8:56',
    'bc:52:b7', 'c0:63:94', 'c4:2c:03', 'c8:2a:14', 'cc:08:e0', 'd0:23:db', 'd4:9a:20',
    'd8:30:62', 'dc:2b:2a', 'e0:ac:cb', 'e4:ce:8f', 'e8:80:2e', 'ec:35:86', 'f0:18:98',
    'f4:0f:24', 'f8:1e:df', 'fc:25:3f'],

  // --- Phones / mobile -----------------------------------------------------
  samsung: ['00:12:fb', '00:15:99', '00:16:32', '00:1a:8a', '00:21:19', '00:23:39', '00:26:37',
    '08:08:c2', '08:d4:2b', '0c:14:20', '10:1d:c0', '14:49:e0', '18:3f:47', '1c:5a:3e',
    '20:13:e0', '24:4b:03', '28:39:5e', '2c:ae:2b', '30:cd:a7', '34:23:ba', '38:16:d1',
    '3c:5a:37', '40:0e:85', '44:4e:6d', '48:44:f7', '4c:3c:16', '50:32:75', '54:88:0e',
    '5c:0a:5b', '60:6b:bd', '64:1c:b0', '68:eb:ae', '6c:2f:2c', '70:2c:1f', '78:1f:db',
    '7c:64:56', '80:57:19', '84:25:db', '88:32:9b', '8c:77:12', '90:18:7c', '94:35:0a',
    '98:52:b1', '9c:02:98', 'a0:21:95', 'a4:eb:d3', 'a8:f2:74', 'ac:5f:3e', 'b0:72:bf',
    'b4:79:a7', 'b8:5e:7b', 'bc:14:85', 'c0:65:99', 'c4:73:1e', 'c8:19:f7', 'cc:07:ab',
    'd0:22:be', 'd4:87:d8', 'd8:57:ef', 'dc:71:96', 'e0:99:71', 'e4:e0:c5', 'e8:50:8b',
    'ec:1f:72', 'f0:5a:09', 'f4:09:d8', 'f8:04:2e', 'fc:c7:34'],
  xiaomi: ['00:9e:c8', '04:cf:8c', '0c:1d:af', '10:2a:b3', '14:f6:5a', '18:59:36', '20:82:c0',
    '28:6c:07', '34:80:b3', '38:a4:ed', '3c:bd:3e', '50:8f:4c', '64:09:80', '64:cc:2e',
    '68:df:dd', '74:23:44', '78:11:dc', '7c:1d:d9', '8c:be:be', '98:fa:e3', 'a0:86:c6',
    'ac:c1:ee', 'b0:e2:35', 'c4:0b:cb', 'd4:97:0b', 'f0:b4:29', 'f8:a4:5f'],
  google: ['00:1a:11', '20:df:b9', '30:fd:38', '3c:5a:b4', '44:07:0b', '48:d6:d5', '54:60:09',
    '6c:ad:f8', '94:eb:2c', 'a4:77:33', 'd8:6c:63', 'f4:f5:d8', 'f4:f5:e8'],

  // --- Computers / OS vendors ---------------------------------------------
  intel: ['00:1b:21', '00:1e:64', '00:21:6a', '00:24:d7', '00:27:10', '34:13:e8', '3c:a9:f4',
    '44:85:00', '48:51:b7', '4c:79:6e', '50:76:af', '54:e1:ad', '58:94:6b', '5c:51:4f',
    '60:57:18', '68:05:ca', '6c:88:14', '7c:b2:7d', '84:3a:4b', '88:b1:11', '8c:16:45',
    '94:65:9c', '98:af:65', '9c:b6:d0', 'a0:a8:cd', 'a4:34:d9', 'a4:c4:94', 'ac:7b:a1',
    'b0:35:9f', 'b4:96:91', 'bc:0f:64', 'c8:34:8e', 'cc:d9:ac', 'd0:57:7b', 'e4:a4:71',
    'f8:34:41', 'f8:63:3f'],
  dell: ['00:14:22', '00:21:9b', '00:22:19', '00:24:e8', '14:18:77', '18:03:73', '18:66:da',
    '20:47:47', '24:6e:96', '34:17:eb', '44:a8:42', '4c:d9:8f', '54:9f:35', '5c:f9:dd',
    '74:86:7a', '84:2b:2b', '90:b1:1c', 'a4:1f:72', 'b0:83:fe', 'b8:2a:72', 'b8:ac:6f',
    'c8:1f:66', 'd0:67:e5', 'd4:ae:52', 'e4:43:4b', 'f0:1f:af', 'f8:b1:56', 'f8:bc:12'],
  lenovo: ['00:21:cc', '28:d2:44', '50:7b:9d', '54:ee:75', '60:d9:a0', '68:f7:28', 'a4:8c:db'],
  asus: ['00:0c:6e', '00:1b:fc', '00:22:15', '00:23:54', '04:d4:c4', '08:60:6e', '1c:87:2c',
    '2c:56:dc', '30:5a:3a', '38:2c:4a', '40:16:7e', '50:46:5d', '54:04:a6', '60:45:cb',
    '70:4d:7b', '74:d0:2b', '88:d7:f6', '9c:5c:8e', 'ac:22:0b', 'b0:6e:bf', 'bc:ae:c5',
    'd0:17:c2', 'e0:3f:49', 'f4:6d:04', 'fc:34:97'],
  microsoft: ['00:03:ff', '00:12:5a', '00:15:5d', '00:17:fa', '00:1d:d8', '28:18:78', '48:50:73',
    '50:1a:c5', '58:82:a8', '60:45:bd', '7c:1e:52', '98:5f:d3', 'b8:31:b5', 'c0:33:5e', 'dc:98:40'],

  // --- Network infrastructure ---------------------------------------------
  ubiquiti: ['00:15:6d', '00:27:22', '04:18:d6', '18:e8:29', '24:5a:4c', '24:a4:3c', '44:d9:e7',
    '68:72:51', '74:83:c2', '78:8a:20', '80:2a:a8', '94:6b:cf', 'b4:fb:e4', 'dc:9f:db',
    'e0:63:da', 'f0:9f:c2', 'fc:ec:da'],
  tplink: ['00:1d:0f', '14:cc:20', '18:a6:f7', '1c:3b:f3', '30:b5:c2', '50:c7:bf', '54:c8:0f',
    '60:e3:27', '64:70:02', '68:ff:7b', '74:da:88', '84:16:f9', '90:f6:52', '98:da:c4',
    'a0:f3:c1', 'ac:84:c6', 'b0:48:7a', 'bc:46:99', 'c0:25:e9', 'c4:6e:1f', 'cc:32:e5',
    'd8:0d:17', 'e8:48:b8', 'ec:08:6b', 'f4:83:cd', 'f8:d1:11'],
  netgear: ['00:09:5b', '00:14:6c', '00:1b:2f', '00:24:b2', '04:a1:51', '08:02:8e', '20:0c:c8',
    '28:c6:8e', '2c:30:33', '30:46:9a', '40:5d:82', '44:94:fc', '6c:b0:ce', '84:1b:5e',
    '9c:3d:cf', 'a0:04:60', 'a0:40:a0', 'c0:3f:0e', 'c4:04:15', 'cc:40:d0', 'e0:46:9a',
    'e0:91:f5', 'e4:f4:c6'],
  cisco: ['00:0a:41', '00:1a:a1', '00:1b:d4', '00:22:90', '00:26:0b', '2c:3f:38', '34:bd:c8',
    '58:97:bd', '6c:20:56', '70:df:2f', '88:5a:92', 'ac:f2:c5', 'e0:cb:bc'],
  meraki: ['00:18:0a', '34:56:fe', '88:15:44', 'e0:55:3d'],
  aruba: ['00:0b:86', '6c:f3:7f', '94:b4:0f', 'd8:c7:c8'],
  mikrotik: ['00:0c:42', '18:fd:74', '2c:c8:1b', '48:8f:5a', '4c:5e:0c', '64:d1:54', '6c:3b:6b',
    '74:4d:28', 'b8:69:f4', 'cc:2d:e0', 'dc:2c:6e', 'e4:8d:8c'],
  arris: ['00:15:96', '00:1a:66', '00:1d:d4', '3c:75:4a', '44:e1:37', '54:3d:37', '70:b1:4e',
    '94:cc:b9', 'a0:8e:84', 'c0:05:c2', 'f0:9f:c2'],

  // --- Printers / scanners -------------------------------------------------
  hp: ['00:1b:78', '00:21:5a', '00:23:7d', '00:25:b3', '08:00:09', '10:1f:74', '2c:41:38',
    '30:8d:99', '3c:d9:2b', '6c:3b:e5', '70:5a:0f', '80:c1:6e', '94:57:a5', '9c:b6:54',
    'a0:48:1c', 'a0:d3:c1', 'b4:b5:2f', 'c4:34:6b', 'd0:bf:9c', 'e4:11:5b', 'ec:b1:d7', 'f4:ce:46'],
  canon: ['00:00:85', '00:1e:8f', '2c:9e:fc', '88:87:17', 'e0:e0:c2'],
  epson: ['00:00:48', '00:26:ab', '38:9d:92', '44:d2:44', '64:eb:8c', '9c:ae:d3', 'a4:ee:57', 'e8:9a:8f'],
  brother: ['00:1b:a9', '00:80:77', '30:05:5c', '3c:2a:f4', '8c:0f:6f', 'b4:22:00'],

  // --- Storage -------------------------------------------------------------
  synology: ['00:11:32', '90:09:d0'],
  qnap: ['00:08:9b', '24:5e:be'],
  westerndigital: ['00:14:ee', '00:90:a9'],

  // --- Media / TV / console ------------------------------------------------
  sonos: ['00:0e:58', '34:7e:5c', '48:a6:b8', '5c:aa:fd', '78:28:ca', '94:9f:3e', 'b8:e9:37'],
  roku: ['00:0d:4b', '08:05:81', 'ac:3a:7a', 'b0:a7:37', 'b8:3e:59', 'cc:6d:a0', 'd0:4d:2c',
    'd8:31:34', 'dc:3a:5e'],
  sony: ['00:01:4a', '00:13:a9', '00:1a:80', '00:24:be', '04:5d:4b', '30:f9:ed', '54:42:49',
    '78:84:3c', 'ac:9b:0a', 'bc:60:a7', 'fc:0f:e6'],
  lg: ['00:1c:62', '00:1e:75', '00:34:da', '10:68:3f', '2c:54:cf', '34:fc:ef', '3c:cd:93',
    '58:a2:b5', '64:99:5d', '88:36:6c', 'a8:16:d0', 'c4:36:6c', 'cc:2d:8c'],
  nintendo: ['00:09:bf', '00:17:ab', '00:1a:e9', '00:24:1e', '18:2a:7b', '34:af:2c', '40:d2:8a',
    '58:bd:a3', '78:a2:a0', '98:b6:e9', '9c:e6:35', 'dc:68:eb', 'e0:e7:51'],
  amazon: ['00:fc:8b', '0c:47:c9', '0c:ee:e6', '34:d2:70', '38:f7:3d', '40:b4:cd', '44:65:0d',
    '4c:ef:c0', '50:dc:e7', '68:37:e9', '68:54:fd', '6c:56:97', '74:75:48', '74:c2:46',
    '84:d6:d0', '88:71:e5', 'a0:02:dc', 'ac:63:be', 'b4:7c:9c', 'f0:27:2d', 'fc:65:de'],

  // --- Cameras / surveillance ---------------------------------------------
  hikvision: ['44:19:b6', '4c:bd:8f', '58:03:fb', '8c:e7:48', 'a4:14:37', 'bc:ad:28', 'c0:56:e3'],
  dahua: ['14:a7:8b', '3c:ef:8c', '4c:11:bf', '90:02:a9', 'e0:50:8b'],
  axis: ['00:40:8c', 'ac:cc:8e'],
  wyze: ['2c:aa:8e', '7c:78:b2', 'd0:3f:27'],

  // --- IoT / smart home ----------------------------------------------------
  espressif: ['24:0a:c4', '24:6f:28', '24:b2:de', '30:ae:a4', '3c:61:05', '3c:71:bf', '40:f5:20',
    '44:17:93', '48:3f:da', '4c:11:ae', '54:43:b2', '5c:cf:7f', '60:01:94', '68:c6:3a',
    '7c:9e:bd', '84:0d:8e', '84:f3:eb', '8c:aa:b5', '90:38:0c', '98:f4:ab', 'a0:20:a6',
    'a4:cf:12', 'ac:0b:fb', 'b4:e6:2d', 'bc:dd:c2', 'c4:4f:33', 'c8:2b:96', 'cc:50:e3',
    'd8:a0:1d', 'dc:4f:22', 'e0:98:06', 'ec:fa:bc', 'f0:08:d1', 'f4:cf:a2', 'fc:f5:c4'],
  philips: ['00:17:88', 'ec:b5:fa'],
  belkin: ['08:86:3b', '14:91:82', '94:10:3e', 'b4:75:0e', 'c0:56:27', 'ec:1a:59'],
  ecobee: ['44:61:32'],
  tuya: ['10:d5:61', '18:69:d8', '2c:f4:32', '68:57:2d', '84:e3:42', 'd8:1f:12'],

  // --- Single board / dev --------------------------------------------------
  raspberrypi: ['28:cd:c1', '2c:cf:67', 'b8:27:eb', 'd8:3a:dd', 'dc:a6:32', 'e4:5f:01'],

  // --- Virtualization ------------------------------------------------------
  vmware: ['00:05:69', '00:0c:29', '00:1c:14', '00:50:56'],
  virtualbox: ['08:00:27'],
  parallels: ['00:1c:42'],
  xen: ['00:16:3e'],

  // --- Voice / misc --------------------------------------------------------
  yealink: ['00:15:65', '24:9a:d8', '80:5e:c0'],
  polycom: ['00:04:f2', '64:16:7f'],
  tesla: ['4c:fc:aa', '54:f8:f0', '98:ed:5c', 'cc:88:26'],
};

/** Display name + implied device class for each curated vendor key. */
const VENDOR_META = {
  apple: ['Apple', 'apple'],
  samsung: ['Samsung', 'mobile'],
  xiaomi: ['Xiaomi', 'mobile'],
  google: ['Google', 'media'],
  intel: ['Intel', 'computer'],
  dell: ['Dell', 'computer'],
  lenovo: ['Lenovo', 'computer'],
  asus: ['ASUS', 'computer'],
  microsoft: ['Microsoft', 'computer'],
  ubiquiti: ['Ubiquiti', 'network'],
  tplink: ['TP-Link', 'network'],
  netgear: ['NETGEAR', 'network'],
  cisco: ['Cisco', 'network'],
  meraki: ['Cisco Meraki', 'network'],
  aruba: ['Aruba Networks', 'network'],
  mikrotik: ['MikroTik', 'network'],
  arris: ['ARRIS / CommScope', 'network'],
  hp: ['HP', 'printer'],
  canon: ['Canon', 'printer'],
  epson: ['Epson', 'printer'],
  brother: ['Brother', 'printer'],
  synology: ['Synology', 'nas'],
  qnap: ['QNAP', 'nas'],
  westerndigital: ['Western Digital', 'nas'],
  sonos: ['Sonos', 'media'],
  roku: ['Roku', 'media'],
  sony: ['Sony', 'media'],
  lg: ['LG Electronics', 'media'],
  nintendo: ['Nintendo', 'console'],
  amazon: ['Amazon', 'media'],
  hikvision: ['Hikvision', 'camera'],
  dahua: ['Dahua', 'camera'],
  axis: ['Axis Communications', 'camera'],
  wyze: ['Wyze', 'camera'],
  espressif: ['Espressif (ESP32/ESP8266)', 'iot'],
  philips: ['Philips', 'iot'],
  belkin: ['Belkin / Wemo', 'iot'],
  ecobee: ['ecobee', 'iot'],
  tuya: ['Tuya', 'iot'],
  raspberrypi: ['Raspberry Pi Foundation', 'computer'],
  vmware: ['VMware', 'virtual'],
  virtualbox: ['Oracle VirtualBox', 'virtual'],
  parallels: ['Parallels', 'virtual'],
  xen: ['Xen', 'virtual'],
  yealink: ['Yealink', 'voip'],
  polycom: ['Polycom', 'voip'],
  tesla: ['Tesla', 'vehicle'],
};

const lookup = new Map();
for (const [key, prefixes] of Object.entries(CURATED)) {
  const [name, deviceClass] = VENDOR_META[key];
  for (const p of prefixes) lookup.set(p, { vendor: name, vendorClass: deviceClass, curated: true });
}

let ieeeLoaded = false;
let ieeeCount = 0;

/** Merge the full IEEE registry if the operator dropped it in data/oui.txt. */
export function loadIeeeRegistry() {
  if (ieeeLoaded) return ieeeCount;
  ieeeLoaded = true;
  try {
    if (!fs.existsSync(OUI_FILE)) return 0;
    const text = fs.readFileSync(OUI_FILE, 'utf8');
    const re = /^([0-9A-F]{2})-([0-9A-F]{2})-([0-9A-F]{2})\s+\(hex\)\s+(.+)$/gim;
    let m;
    while ((m = re.exec(text)) !== null) {
      const prefix = `${m[1]}:${m[2]}:${m[3]}`.toLowerCase();
      if (lookup.has(prefix)) continue; // curated entries carry a device class — keep them
      lookup.set(prefix, { vendor: m[4].trim(), vendorClass: null, curated: false });
      ieeeCount += 1;
    }
  } catch {
    // A malformed registry file should never take the scanner down.
  }
  return ieeeCount;
}

/**
 * Resolve a MAC to a vendor.
 * Randomized MACs (the locally-administered bit set) are flagged rather than
 * looked up — modern phones rotate them per-SSID and no vendor owns them.
 */
export function lookupVendor(mac) {
  if (!mac) return { vendor: null, vendorClass: null, randomized: false };
  const prefix = mac.slice(0, 8).toLowerCase();
  const firstOctet = parseInt(mac.slice(0, 2), 16);
  const randomized = Number.isFinite(firstOctet) && (firstOctet & 0x02) !== 0;
  const hit = lookup.get(prefix);
  if (hit) return { ...hit, randomized };
  return {
    vendor: randomized ? 'Randomized MAC (private address)' : null,
    vendorClass: null,
    randomized,
  };
}

export function registryStats() {
  return { curated: Object.values(CURATED).reduce((n, a) => n + a.length, 0), ieee: ieeeCount };
}
