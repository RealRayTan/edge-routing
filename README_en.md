# Cloudflare WARP / Anycast Preferred & Dual-Track Routing Architecture

Combines low-latency free Cloudflare WARP native tunnels for daily media and Discord with clean dedicated egress for risk-sensitive AI workloads. Managed via a zero-secret public repository and a private Cloudflare Worker subscription control plane across Windows (Murge / Mihomo), iOS / macOS (Shadowrocket), and LG webOS TV.

[English](README_en.md) | [简体中文](README.md) | [Optimization Log](docs/optimization-log.md) | [Architecture Guardrails](AGENTS.md)

```mermaid
flowchart LR
    client["Desktop & Mobile Clients (Windows Murge / Mac & iOS Shadowrocket)"]
    tv["LG webOS TV (Alcyone)"]

    subgraph media["Daily Media & Discord Channel (Free Native Speed)"]
        warp["WARP Native Nodes (WARP-AWG 173ms / MASQUE-H2 248ms)"]
        cf["CF-MEDIA Fallback & TV Backbone (104.16.39.201 -> EdgeTunnel)"]
        dest_gen["General Sites (YouTube 4K / X / Discord / GitHub)"]
        warp --> dest_gen
        cf --> dest_gen
    end

    subgraph ai["Dedicated AI Channel (AI-专线)"]
        node_ai["AI Egress (GCP-AI-SS Relay / Direct VLESS-Reality & WireGuard Ready)"]
        dest_ai["AI Services (Gemini / AI Studio / Antigravity / OpenAI / Claude)"]
        node_ai --> dest_ai
    end

    client -->|Daily Media / Discord| warp
    client -.->|TCP Fallback| cf
    tv -->|TV Direct #CF-MEDIA| cf
    client -->|AI Traffic Isolation| node_ai
```

> **Control Plane vs. Data Plane**: The `worker/` service (`edge-routing-sub`) **never proxies browsing traffic**. It only runs when clients refresh their subscription, combining live rules from GitHub `main` with Cloudflare Encrypted Secrets.

## Why This Architecture

- **Breaks past the EdgeTunnel ~400 ms ceiling for free**. Legacy EdgeTunnel (CF Pages JS) suffers from multi-RTT TCP+TLS+WS handshakes, no UDP support, and shared `PROXYIP` congestion (~438 ms). Direct Cloudflare WARP native tunnels—**`WARP-AWG` (AmneziaWG obfuscated UDP, ~173 ms)** and **`WARP-MASQUE-H2` (HTTP/2 over TCP 443, ~248 ms)**—bypass Workers/Pages forwarding and `PROXYIP` bottlenecks while keeping `CF-MEDIA` intact for LG webOS TV and fallback.
- **Unmetered bandwidth and clean AI egress together**. Over 99% of high-volume traffic runs on free Cloudflare native tunnels, while risk-sensitive AI workloads route strictly through `AI-专线` (`Shadowsocks`, `VLESS-Reality`, or `WireGuard`) to prevent HTTP 400 errors and CAPTCHAs.
- **No multi-node flapping**. Curates 1–2 locally verified, 0% packet-loss endpoints over the physical network interface (`en0`) instead of 100+ racing `url-test` nodes.
- **Unified cross-device delivery**. Push once to `main` or sync Secrets once to update Windows, macOS, iOS, and LG webOS TV consistently.

## One-Click Client Setup

### 1. CF Worker Unified Subscription (Recommended: Windows Murge + iOS/macOS Shadowrocket)

1. **Deploy the Worker**:
   ```bash
   cd worker && npm install && npx wrangler login && npm run deploy
   ```
2. **Register free WARP credentials and probe local endpoints** (saves strictly under `.work/`, never committed):
   ```bash
   python3 scripts/setup_warp_and_route64.py --register-warp --probe-warp --interface en0
   ```
   *(Optional: import a Route64 / WireGuard `.conf` into `AI-专线` via `python3 scripts/setup_warp_and_route64.py --import-route64 .work/route64.conf`)*
3. **Sync `.work/` secrets to Cloudflare Worker Encrypted Secrets**:
   ```bash
   python3 scripts/sync_worker_secrets.py
   ```
4. **Bind a custom subdomain** (`https://<your-sub-domain>`): keeps subscription refreshes fast and direct without triggering `*.workers.dev` blocks.
5. **Import subscription URLs**:
   - **Windows (Murge / Mihomo / FlClash)**:
     ```text
     https://<your-sub-domain>/<SUB_TOKEN>/clash
     ```
   - **Shadowrocket (iOS / macOS)**:
     - Node subscription (defaults to all nodes; append `?nodes=cf` and leave **Remark** blank if you keep a locally chained `GCP-AI-SS`—this still delivers `CF-MEDIA`, `WARP-AWG`, and `WARP-MASQUE-H2` without overwriting your local `GCP-AI-SS`):
       ```text
       https://<your-sub-domain>/<SUB_TOKEN>/shadowrocket
       ```
     - Routing rules continue to auto-update from `clients/shadowrocket.conf`.
   - **Sanitized health endpoint**: `https://<your-sub-domain>/<SUB_TOKEN>/health`.
   - **Optional gray-cloud DNS switching**: configure `.work/dns-switch.json` for Cron-scheduled and `/<SUB_TOKEN>/switch?mode=fast|stable` dynamic `CF-MEDIA` switching (`TTL = 60s`).

### 2. Desktop Offline Fallback
- **Merge / Override mode**: `https://fastly.jsdelivr.net/gh/RealRayTan/edge-routing@main/clients/clash.yaml`
- **Local standalone profile**: run `python3 scripts/generate_local_config.py` and import `clients/flclash.local.yaml`.

### 3. Shadowrocket (iOS / macOS)
1. In **Config**, add from URL:
   ```text
   https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/shadowrocket.conf
   ```
2. Set **Global Routing** to **Config**.

### 4. LG webOS TV
Line 1 of `ip.txt` remains `104.16.39.201:443#CF-MEDIA` for drop-in Alcyone compatibility on LG webOS OLED TVs.

## Routing Group Design (Minimalist 3 Groups)

| Proxy Group | Available Nodes | Workload & Characteristics |
|---|---|---|
| **`日常流媒体`** | `CF-MEDIA`, `WARP-AWG`, `WARP-MASQUE-H2`, `DIRECT` | YouTube 4K, X/Twitter, GitHub, Steam Store/Community, and general traffic. `WARP-AWG` (~173 ms) for lowest latency; `WARP-MASQUE-H2` (~248 ms) for TCP-443 resilience against UDP QoS. |
| **`AI-专线`** | `GCP-AI-SS`, `TT`, `日常流媒体`, `DIRECT` (extensible to `VLESS-Reality` / `WireGuard`) | Gemini, AI Studio, Antigravity, OpenAI, Claude, Perplexity, Grok, Cursor, and services sensitive to Cloudflare ASN or `PROXYIP` restrictions. |
| **`Discord`** | `日常流媒体`, `WARP-AWG`, `WARP-MASQUE-H2`, `GCP-AI-SS`, `DIRECT` | Dedicated Discord messaging, WebSocket, and media attachments; WARP eliminates `PROXYIP` bottlenecks and enables native UDP (excludes `TT`). |

## Security & Privacy

- **Zero credential leakage**. Published files contain routing rules, public Anycast IPs, and stateless rendering code only—no private domains, UUIDs, keys, passwords, or tokens. All secrets remain in `.work/` (gitignored) and Cloudflare Worker Encrypted Secrets.
- **Not a standalone proxy**. Downloading this repository alone cannot connect to any proxy service.

## Verification & Testing

```bash
# Python unit tests (29 tests passing)
python3 -m unittest discover -s tests -v

# Cloudflare Worker typegen, typecheck, unit tests, and dry-run (14 Vitest tests passing)
cd worker && npm run types && npm run typecheck && npm test && npm run dry-run

# End-to-end CF-MEDIA chain verification
python3 scripts/verify_chain.py --ip 104.16.39.201
```
