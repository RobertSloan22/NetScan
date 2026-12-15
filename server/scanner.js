import { EventEmitter } from 'node:events';
import dns from 'node:dns/promises';
import os from 'node:os';

import { primeArp, readArpTable } from './lib/arp.js';
import { classify, deriveModel } from './lib/classify.js';
import { probeHttp } from './lib/http-probe.js';
import { discoverMdns } from './lib/mdns.js';
import { defaultGateway, enumerateHosts, localInterfaces, primaryInterface } from './lib/net.js';
import { queryNetbios } from './lib/netbios.js';
import { loadIeeeRegistry, lookupVendor, registryStats } from './lib/oui.js';
import { DISCOVERY_PORTS, PORT_CATALOG, isHostAlive, scanPorts } from './lib/ports.js';
import { discoverSsdp, summarizeSsdp } from './lib/ssdp.js';

/**
 * One scan run. Emits:
 *   'phase'   {phase, message, progress}
 *   'device'  the full device record (re-emitted as enrichment lands)
 *   'done'    {devices, stats}
 *   'error'   {message}
 */
export class Scan extends EventEmitter {
  constructor(options = {}) {
    super();
    this.options = options;
    this.devices = new Map();
    this.startedAt = Date.now();
    this.finishedAt = null;
    this.status = 'pending';
    this.cancelled = false;
    this.id = `scan_${this.startedAt.toString(36)}`;
    this.progress = { scanned: 0, total: 0, phase: 'pending' };
  }

  cancel() {
    this.cancelled = true;
  }

  phase(phase, message, progress) {
    this.progress = { ...this.progress, phase, ...(progress || {}) };
    this.emit('phase', { phase, message, ...this.progress });
  }

  upsert(ip, patch) {
    const existing = this.devices.get(ip) || {
      ip,
      mac: null,
      vendor: null,
      vendorClass: null,
      hostname: null,
      ports: [],
      http: [],
      mdns: null,
      ssdp: null,
      netbios: null,
      sources: [],
      firstSeen: Date.now(),
    };
    const next = { ...existing, ...patch, ip };
    next.sources = [...new Set([...(existing.sources || []), ...(patch.sources || [])])];
    this.devices.set(ip, next);
    return next;
  }

  /** Recompute the derived fields and push the device to listeners. */
  publish(ip) {
    const device = this.devices.get(ip);
    if (!device) return;
    // Flag the gateway before classifying — it is one of the strongest type signals,
    // and waiting until the fingerprint phase would publish a wrong label first.
    if (this.gateway && ip === this.gateway) device.isGateway = true;
    const verdict = classify(device);
    const enriched = {
      ...device,
      model: deriveModel(device),
      type: verdict.type,
      typeLabel: verdict.typeLabel,
      confidence: verdict.confidence,
      alternatives: verdict.alternatives,
      evidence: verdict.evidence,
      allEvidence: verdict.allEvidence,
      displayName: displayName(device, verdict),
      lastSeen: Date.now(),
    };
    this.devices.set(ip, { ...device, ...enriched });
    this.emit('device', enriched);
  }

  snapshot() {
    return {
      id: this.id,
      status: this.status,
      startedAt: this.startedAt,
      options: this.options,
      finishedAt: this.finishedAt,
      progress: this.progress,
      target: this.target || null,
      devices: [...this.devices.values()],
    };
  }

  async run() {
    this.status = 'running';
    try {
      await this.execute();
      this.status = this.cancelled ? 'cancelled' : 'complete';
    } catch (err) {
      this.status = 'error';
      this.emit('error', { message: err?.message || String(err) });
    } finally {
      this.finishedAt = Date.now();
      this.emit('done', this.snapshot());
    }
  }

  async execute() {
    const ieee = loadIeeeRegistry();
    const ifaces = localInterfaces();
    const iface = this.options.interface
      ? ifaces.find((i) => i.name === this.options.interface) || primaryInterface(ifaces)
      : primaryInterface(ifaces);

    if (!iface) throw new Error('No usable IPv4 network interface found.');

    const cidr = this.options.cidr || iface.cidr;
    const { hosts, truncated, total } = enumerateHosts(cidr, this.options.maxHosts || 1024);
    const gateway = await defaultGateway(iface);
    this.gateway = gateway;

    this.target = {
      interface: iface.name,
      localAddress: iface.address,
      localMac: iface.mac,
      cidr,
      gateway,
      hostCount: hosts.length,
      truncated,
      totalAddresses: total,
      ouiRegistry: { ...registryStats(), ieeeLoaded: ieee > 0 },
    };
    this.emit('target', this.target);

    // -- Phase 1: passive/broadcast discovery, running alongside the sweep -----
    this.phase('discovery', 'Listening for mDNS and UPnP announcements…', { scanned: 0, total: hosts.length });
    const passive = Promise.all([
      discoverMdns({ duration: this.options.discoveryMs ?? 6000 }),
      discoverSsdp({ duration: this.options.discoveryMs ?? 6000 }),
    ]);

    // -- Phase 2: ARP priming + TCP liveness sweep ----------------------------
    this.phase('sweep', `Sweeping ${hosts.length} addresses on ${cidr}…`);
    await primeArp(hosts);

    let scanned = 0;
    const concurrency = this.options.concurrency || 96;
    let cursor = 0;
    const sweepWorker = async () => {
      while (cursor < hosts.length && !this.cancelled) {
        const ip = hosts[cursor];
        cursor += 1;
        const { alive, via } = await isHostAlive(ip, {
          timeout: this.options.probeTimeout || 700,
          ports: DISCOVERY_PORTS,
        });
        scanned += 1;
        if (scanned % 8 === 0 || alive) {
          this.phase('sweep', `Swept ${scanned}/${hosts.length}`, { scanned, total: hosts.length });
        }
        if (alive) {
          this.upsert(ip, { sources: ['tcp'], liveness: via });
          this.publish(ip);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, hosts.length || 1) }, sweepWorker));

    // -- Phase 3: fold in the ARP cache ---------------------------------------
    this.phase('arp', 'Reading the ARP neighbour table…', { scanned: hosts.length, total: hosts.length });
    const arp = await readArpTable();
    const inScope = new Set(hosts);
    for (const entry of arp) {
      if (!inScope.has(entry.ip) && entry.ip !== iface.address) continue;
      const { vendor, vendorClass, randomized } = lookupVendor(entry.mac);
      this.upsert(entry.ip, {
        mac: entry.mac,
        vendor,
        vendorClass,
        macRandomized: randomized,
        arpType: entry.type,
        sources: ['arp'],
        liveness: this.devices.get(entry.ip)?.liveness || 'ARP reply',
      });
      this.publish(entry.ip);
    }

    // This machine is on the network too, and it never answers its own probes.
    this.upsert(iface.address, {
      mac: iface.mac,
      ...lookupVendor(iface.mac),
      isSelf: true,
      sources: ['local'],
      liveness: 'This machine',
    });
    this.publish(iface.address);

    // -- Phase 4: merge passive discovery -------------------------------------
    this.phase('passive', 'Merging mDNS and UPnP results…');
    const [mdnsMap, ssdpMap] = await passive;
    for (const [ip, rec] of mdnsMap) {
      if (!inScope.has(ip) && ip !== iface.address) continue;
      this.upsert(ip, { mdns: rec, sources: ['mdns'], liveness: this.devices.get(ip)?.liveness || 'mDNS announcement' });
      this.publish(ip);
    }
    for (const [ip, rec] of ssdpMap) {
      if (!inScope.has(ip) && ip !== iface.address) continue;
      this.upsert(ip, { ssdp: summarizeSsdp(rec), sources: ['ssdp'], liveness: this.devices.get(ip)?.liveness || 'SSDP response' });
      this.publish(ip);
    }

    if (this.cancelled) return;

    // -- Phase 5: NetBIOS names ------------------------------------------------
    const liveIps = [...this.devices.keys()];
    this.phase('netbios', `Querying NetBIOS names on ${liveIps.length} hosts…`);
    const nb = await queryNetbios(liveIps, { timeout: 2000 });
    for (const [ip, rec] of nb) {
      this.upsert(ip, { netbios: rec, sources: ['netbios'] });
      if (rec.mac && !this.devices.get(ip).mac) {
        this.upsert(ip, { mac: rec.mac, ...lookupVendor(rec.mac) });
      }
      this.publish(ip);
    }

    // -- Phase 6: per-host fingerprinting -------------------------------------
    const targets = [...this.devices.keys()];
    this.phase('fingerprint', `Fingerprinting ${targets.length} devices…`, { scanned: 0, total: targets.length });
    let fingerprinted = 0;
    let fpCursor = 0;
    const fpWorker = async () => {
      while (fpCursor < targets.length && !this.cancelled) {
        const ip = targets[fpCursor];
        fpCursor += 1;
        const device = this.devices.get(ip);

        const [openPorts, hostname] = await Promise.all([
          device?.isSelf ? Promise.resolve([]) : scanPorts(ip, PORT_CATALOG, {
            timeout: this.options.portTimeout || 900,
            concurrency: 24,
          }),
          reverseLookup(ip),
        ]);

        this.upsert(ip, { ports: openPorts, hostname });
        const http = openPorts.length ? await probeHttp(ip, openPorts) : [];
        this.upsert(ip, {
          http,
          isGateway: ip === gateway,
        });
        this.publish(ip);

        fingerprinted += 1;
        this.phase('fingerprint', `Fingerprinted ${fingerprinted}/${targets.length}`, {
          scanned: fingerprinted, total: targets.length,
        });
      }
    };
    await Promise.all(Array.from({ length: Math.min(16, targets.length || 1) }, fpWorker));

    this.phase('complete', `Found ${this.devices.size} devices.`, {
      scanned: targets.length, total: targets.length,
    });
  }
}

async function reverseLookup(ip) {
  try {
    const names = await dns.reverse(ip);
    return names[0] || null;
  } catch {
    return null;
  }
}

function displayName(device, verdict) {
  // A randomized MAC carries no vendor, so it must never become a device name.
  const realVendor = device.vendor && !device.macRandomized ? device.vendor : null;
  const candidates = [
    device.isSelf ? os.hostname() : null,
    device.mdns?.names?.[0],
    device.netbios?.hostname,
    device.hostname ? device.hostname.replace(/\.(local|lan|home|localdomain)\.?$/i, '') : null,
    device.ssdp?.friendlyName,
    device.http?.find((b) => b.title)?.title,
    realVendor && verdict.type !== 'unknown' ? `${realVendor} ${verdict.typeLabel}` : null,
    realVendor,
    verdict.type !== 'unknown' ? verdict.typeLabel : null,
  ].filter((v) => typeof v === 'string' && v.trim());
  return candidates[0]?.slice(0, 80) || device.ip;
}

export function listInterfaces() {
  return localInterfaces().map((i) => ({
    ...i,
    isPrimary: primaryInterface()?.name === i.name && primaryInterface()?.address === i.address,
  }));
}
