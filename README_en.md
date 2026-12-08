# Cloudflare Anycast Preferred & Dual-Track Routing Architecture (CF-MEDIA / AI-专线)

Combines unmetered gigabit speeds for general media and downloads with high availability for risk-sensitive AI workloads. Unified across iOS, Windows, macOS, and LG webOS TV.

[English](README_en.md) | [中文](README.md)

```mermaid
flowchart LR
    client["All-Platform Clients (iOS / PC / Mac / LG TV)"]
    
    subgraph media["Daily Streaming Channel (CF-MEDIA)"]
        entry["Anycast Preferred Entrance (Locally Verified 104.16.39.201)"]
        worker["EdgeTunnel (Pages Runtime)"]
        dest_gen["General Sites (YouTube 4K / GitHub / Twitter / Downloads)"]
        entry --> worker --> dest_gen
    end
    
    subgraph ai["Dedicated AI Channel (AI-专线)"]
        node_ai["AI Egress Node (GCP-AI-SS Relay / TT Backup)"]
        dest_ai["AI Services (Gemini / AI Studio / Antigravity / OpenAI / Claude)"]
        node_ai --> dest_ai
    end

    client -->|General Traffic: Default Routing| entry
    client -->|AI Traffic: Gemini / Antigravity / OpenAI / Claude| node_ai
```

## Why This Architecture

- **Unmetered gigabit speeds and clean AI egress together**. Cloudflare data center IPs (ASN 13335) are strictly geo-blocked by Google Gemini. This architecture splits traffic cleanly at the client layer. Over 99% of high-volume traffic uses free gigabit Anycast, while AI traffic routes through clean dedicated or chained relay egress to prevent HTTP 400 errors and CAPTCHAs.
- **No node flapping or 502 errors**. Eliminates ineffective automated scans in foreign data centers, replacing them with a locally benchmarked static Anycast entrance (`104.16.39.201`). Explicit static selection prevents continuous multi-node racing and keeps long-lived connections stable.
- **Zero YouTube & X/Twitter buffering lockups**. Because WebSocket tunnels lack native UDP support, Clash/Murge/FlClash blocks QUIC (UDP 443) specifically for YouTube (`googlevideo.com` / `youtube.com`) and X/Twitter (`x.com` / `twitter.com` / `twimg.com`) to force fast TCP (HTTP/2) without impacting Discord or other apps; Shadowrocket uses `block-quic = all-proxy`.
- **Unified cross-device configuration**. One consistent design across all devices: iPhone, iPad, Windows, Mac, and the living room LG webOS OLED TV.

## One-Click Client Setup

### 1. CF Worker Unified Subscription (Recommended: Windows Murge + iOS/macOS Shadowrocket)
To update all devices over HTTPS right after pushing rule or `ip.txt` changes to GitHub—without generating files locally or transferring configs manually—deploy the private Cloudflare Worker in `worker/`:
1. Deploy the Worker first to provision the service and attach a domain:
   ```bash
   cd worker && npm install && npx wrangler login && npm run deploy
   ```
2. Sync your private `.work/` node credentials into Cloudflare Worker Encrypted Secrets from the repo root (auto-generates a high-entropy `SUB_TOKEN`):
   ```bash
   python3 scripts/sync_worker_secrets.py
   ```
3. **Custom domain strongly recommended** (e.g., `https://<your-sub-domain>` on Cloudflare):
   - Default `*.workers.dev` is blocked in mainland China, and proxying `*.workers.dev` through `CF-MEDIA` (EdgeTunnel) triggers Cloudflare's `1101` Worker-to-Worker restriction.
   - With a custom subdomain, both Murge and Shadowrocket can update **directly (keep "Update via Proxy" disabled)**.
4. Import the subscription URLs into each client:
   - **Windows (Murge / Mihomo / FlClash)**: Import the full profile URL:
     ```text
     https://<your-sub-domain>/<SUB_TOKEN>/clash
     ```
   - **Shadowrocket (iOS / macOS)**:
     - Node subscription (defaults to all nodes; append `?nodes=cf` and leave the subscription **Remark** blank if you keep a locally chained `GCP-AI-SS` node so the node name remains `CF-MEDIA`):
       ```text
       https://<your-sub-domain>/<SUB_TOKEN>/shadowrocket
       ```
     - Keep using the public `shadowrocket.conf` `update-url` below for routing rules.
   - **Sanitized health check**: `https://<your-sub-domain>/<SUB_TOKEN>/health` (reports entrance IP, node names, and rule count without exposing any secrets).
   - **Optional Worker Cron Gray-Cloud DNS Switching**: Configure `.work/dns-switch.json` with a gray-cloud (`proxied: false`, `TTL = 60`) entrance subdomain and a single-zone `DNS:Edit` token, then sync Secrets. Clients point to that single domain with zero manual switching: Cron switches to `#CF-FAST` at 06:00 BJT and back to `#CF-MEDIA` at 18:30 BJT (weekdays) / 13:30 BJT (weekends), or on demand via `https://<your-sub-domain>/<SUB_TOKEN>/switch?mode=fast|stable`.

### 2. Desktop Clients (Murge / Clash Verge Rev / FlClash Fallback)
- **Murge / Clash Verge Rev (Merge / Override Mode)**: Add the CDN link in **Script / Merge / Override Extensions**:
  ```
  https://fastly.jsdelivr.net/gh/RealRayTan/edge-routing@main/clients/clash.yaml
  ```
- **FlClash / Offline Fallback (Local Profile Mode)**: Run `python3 scripts/generate_local_config.py` and import the generated `clients/flclash.local.yaml` via **Import from File**.
- Automatically configures `日常流媒体` (Daily Streaming), `AI-专线` (Dedicated AI), and `Discord` groups with scoped YouTube and X/Twitter QUIC blocking.

### 3. Shadowrocket (iOS / macOS)
1. In the **Config** tab, tap **Add from URL**, paste the following address, and download:
   ```
   https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/shadowrocket.conf
   ```
2. Set **Global Routing** to **Config** on the Home screen.
3. The client automatically splits daily media, AI, and Discord traffic.

### 4. LG webOS TV
Fully aligned with the `104.16.39.201` high-throughput node in this repository. Serves as the primary endpoint for Alcyone on the TV, ensuring fast poster artwork fetching and uninterrupted 4K YouTube streaming.

## Routing Group Design

| Proxy Group | Default Egress | Handled Workloads & Characteristics |
|---|---|---|
| **`日常流媒体`** | `CF-MEDIA` | YouTube, Twitter/X, GitHub, and general downloads. Gigabit bandwidth, unmetered. |
| **`AI-专线`** | `GCP-AI-SS` / `TT` | Gemini, Google AI Studio, Antigravity, OpenAI, Claude, Perplexity, Grok, and related AI tools. Supports chained `Shadowsocks` relay via `CF-MEDIA` without nested Reality handshake drops. |
| **`Discord`** | `CF-MEDIA` (`GCP-AI-SS` fallback) | Handles Discord messaging, WebSocket, and CDN media traffic; pairs with a low-load `PROXYIP` for full bandwidth, with one-click fallback to `GCP-AI-SS` (excludes `TT`). |

## Security & Privacy Assurance

- **Zero credential leakage**. The published `clash.yaml`, `shadowrocket.conf`, and `worker/` source code contain routing rules and template logic only. **They contain no proxies, private domains, UUID secrets, or subscription tokens**. All node credentials and `SUB_TOKEN` live solely in Cloudflare Worker Encrypted Secrets; local private files (`.work/`, `.work/worker-token.txt`, `worker/.dev.vars`), generated local configs (`clients/*.local.yaml`), and node QR codes (`clients/*.png`) are excluded via `.gitignore`.
- **Cannot function as standalone proxies**. Third parties downloading these files cannot connect to any proxy server. Clients require users to supply their own backend subscription.
- **Public Anycast IP**. The address `104.16.39.201` in `ip.txt` is an official public Cloudflare CDN Anycast endpoint, not a private server. Without valid VLESS credentials, no tunnel can be established.

## Verification and Testing

This project includes Python unit tests, Cloudflare Worker Vitest specs, and end-to-end chain health checking tools:

```bash
# Run Python unit tests (21 unit tests passing)
python3 -m unittest discover -s tests -v

# Run Cloudflare Worker typegen, typecheck, and unit tests (10 Vitest tests passing)
cd worker && npm run types && npm run typecheck && npm test

# End-to-end chain verification and routing check
python3 scripts/verify_chain.py --ip 104.16.39.201
```
