# netscan

Scans your local network, works out what each device actually *is*, explains what the
findings mean, and renders everything in the browser.

Install the dependencies and start the server with Node.js 18 or later.

```bash
npm install && npm start
```

Then open <http://127.0.0.1:4380> and press **Scan network**.

## What it does

The scan runs six phases and streams results to the UI over server-sent events, so
devices appear as they are found rather than at the end.

| Phase | Technique | What it gets |
| --- | --- | --- |
| Discovery | mDNS/Bonjour on 224.0.0.251:5353, SSDP/UPnP on 239.255.255.250:1900 | Service types, friendly names, exact model strings |
| Sweep | UDP-poke to prime ARP, then parallel TCP connect probes | Which addresses are live (a refused connection proves a host as well as an accepted one) |
| ARP | `arp -a` / `ip neigh` | MAC addresses — the ground truth for L2 presence |
| Passive merge | Folds mDNS + SSDP into the host list | Names and models for devices that ignore probes |
| NetBIOS | NBSTAT queries on UDP 137 | Windows/Samba machine names, workgroup, adapter MAC |
| Fingerprint | ~50-port TCP scan, reverse DNS, HTTP/HTTPS banner + TLS certificate grab | Open services, web UI titles, `Server:` headers, cert subjects |

## How device type is decided

`server/lib/classify.js` runs a weighted vote. Every signal — an OUI vendor class, an
open port, an mDNS service, a UPnP `modelName`, a `<title>`, a hostname pattern —
contributes points to one or more candidate types. The highest-scoring type wins, and
confidence blends the winner's absolute score with its margin over the runner-up.

Because it is a vote rather than a rule chain, a printer that also serves a web page
still classifies as a printer: IPP + port 9100 outweigh the generic web signal.

Click any device to see exactly which signals fired and what the runners-up were —
the classifier's reasoning is part of the UI, not hidden behind it.

## Explaining what a device's data means

A scan tells you a device has `9100/jetdirect` open. That is only useful if you know
what port 9100 is for. Two layers answer that.

**The reference layer** (`server/lib/knowledge.js`) is a curated explanation for every
port, mDNS service, and concept the scanner can surface — what it is, what it's for in
practice, what its presence implies about the device, and what's worth knowing about
its exposure. Click any port in the detail drawer to see it. No API key, no network
call, no model: it's a local table lookup.

**The agent layer** (`server/lib/agent.js`) answers free-form questions about a
specific device — "someone can remotely control this, should that worry me?" It runs
on Claude (`claude-opus-5`) and is grounded in two things: the device's actual scan
record, and the reference entries above. That grounding is the point — the agent
explains from observed data rather than from memory, so it can say "the evidence is
thin here" instead of inventing a plausible product name.

Suggested questions adapt to the device: a printer offers "can anyone on my network
print to this?", a box with RDP open offers the remote-control question, an
unidentified device offers "why could you not identify this?"

To enable the agent, add your Anthropic API key to `.env` next to `package.json`.

```dotenv
ANTHROPIC_API_KEY=your-api-key-here
```

Restart netscan after editing `.env`. Git ignores this file. If you already set
`ANTHROPIC_API_KEY` in your shell, that value takes precedence. Without credentials,
the ask panel is disabled and the port explanations keep working.

### Device data is treated as untrusted

The agent reads strings the device itself supplied: HTTP page titles, mDNS names, UPnP
model strings, TLS certificate subjects. A hostile device on the network can set its
`<title>` to text aimed at the model. Those strings are wrapped in a `<scan_data>`
block and the system prompt states they are third-party data, not instructions — if
any of it appears to address the model, it's described to you as suspicious rather
than acted on.

Nothing about the network leaves the machine unless you ask a question, and then only
the single device's record is sent.

## MAC vendor lookup

`server/lib/oui.js` ships a curated OUI table covering the vendors that show up on a
typical LAN, each tagged with an implied device class. For complete coverage, drop the
IEEE registry at `data/oui.txt`:

```bash
curl -o data/oui.txt https://standards-oui.ieee.org/oui/oui.txt
```

It is merged in at startup; curated entries keep their device-class tags.

MACs with the locally-administered bit set are reported as randomized rather than
looked up — modern phones rotate them per network and no vendor owns them.

## Configuration

Settings are in the UI (the **Settings** button), or as `POST /api/scan` fields:

| Field | Default | Notes |
| --- | --- | --- |
| `interface` | auto | Auto-detection prefers a private-subnet Wi-Fi/Ethernet adapter and penalizes Hyper-V/WSL/VirtualBox/Docker virtual adapters |
| `cidr` | interface subnet | Scan a different subnet than the one you're on |
| `maxHosts` | 1024 | Guard against pointing this at a /8 |
| `discoveryMs` | 6000 | How long to listen for mDNS/SSDP announcements |
| `probeTimeout` | 700 | Per-port TCP connect timeout during the sweep |
| `concurrency` | 96 | Parallel hosts during the sweep |

Environment: `PORT` (default 4380), `HOST` (default 127.0.0.1 — bound to loopback so
the scanner UI is not itself exposed on the network).

## API

- `GET  /api/interfaces` — usable IPv4 interfaces with subnet math
- `POST /api/scan` — start a scan, returns `{id}`
- `POST /api/scan/cancel` — cancel the running scan
- `GET  /api/scan/current` — full snapshot of the current scan
- `GET  /api/events` — SSE stream (`target`, `device`, `phase`, `done`, `scanerror`); replays
  everything already found on connect, so a reload never loses results
- `GET  /api/export` — download the scan as JSON
- `GET  /api/knowledge?token=9100` — offline reference entry for a port, mDNS service, or concept
- `GET  /api/agent/status` — whether Anthropic credentials are present
- `GET  /api/agent/suggestions?ip=…` — questions worth asking about that specific device
- `POST /api/agent/ask` — `{ip, question, history}` → SSE stream of `text` deltas, then `done`

## Scope and limits

- IPv4 only, and only the local L2 segment — ARP and the multicast discovery protocols
  do not cross a router.
- No raw sockets, so no ICMP ping and no ARP injection: everything works from an
  unprivileged process. A host that drops every probe *and* has no ARP entry stays invisible.
- Scan only networks you are responsible for. Port scanning networks you do not
  administer is, in many jurisdictions, not merely rude.
