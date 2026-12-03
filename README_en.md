# Cloudflare Anycast Preferred & Dual-Track Routing Architecture (CF-MEDIA / AI-专线)

Combines unmetered gigabit speeds for general media and downloads with high availability for risk-sensitive AI workloads. Unified across iOS, Windows, macOS, and LG webOS TV.

[English](README_en.md) | [中文](README.md)

```mermaid
flowchart LR
    client["All-Platform Clients (iOS / PC / Mac / LG TV)"]
    
    subgraph media["Daily Streaming Channel (CF-MEDIA)"]
        entry["Anycast Preferred Entrance (Locally Verified 104.24.147.56)"]
        worker["EdgeTunnel (Pages Runtime)"]
        dest_gen["General Sites (YouTube 4K / GitHub / Twitter / Downloads)"]
        entry --> worker --> dest_gen
    end
    
    subgraph ai["Dedicated AI Channel (AI-专线)"]
        node_ai["AI Egress Node (GCP-AI-SS Relay / TT Dedicated)"]
        dest_ai["AI Services (Gemini / AI Studio / Antigravity / OpenAI / Claude)"]
        node_ai --> dest_ai
    end

    client -->|General Traffic: Default Routing| entry
    client -->|AI Traffic: Gemini / Antigravity / OpenAI / Claude| node_ai
```

## Why This Architecture

- **Unmetered gigabit speeds and clean AI egress together**. Cloudflare data center IPs (ASN 13335) are strictly geo-blocked by Google Gemini. This architecture splits traffic cleanly at the client layer. Over 99% of high-volume traffic uses free gigabit Anycast, while AI traffic routes through clean dedicated or chained relay egress to prevent HTTP 400 errors and CAPTCHAs.
- **No node flapping or 502 errors**. Eliminates ineffective automated scans in foreign data centers, replacing them with a locally benchmarked static Anycast entrance. Explicit static selection prevents continuous multi-node racing and keeps long-lived connections stable.
- **Zero YouTube buffering lockups**. Because WebSocket tunnels lack native UDP support, Clash/FlClash blocks QUIC (UDP 443) specifically for YouTube (`googlevideo.com` / `youtube.com`) to force fast TCP (HTTP/2) without impacting Discord or other apps; Shadowrocket uses `block-quic = all-proxy`.
- **Unified cross-device configuration**. One consistent design across all devices: iPhone, iPad, Windows, Mac, and the living room LG webOS OLED TV.

## One-Click Client Setup

### 1. Desktop Clients (Clash Verge Rev / FlClash)
- **Clash Verge Rev (Merge Mode)**: Add the CDN link in **Script / Merge Extensions**:
  ```
  https://fastly.jsdelivr.net/gh/RealRayTan/edge-routing@main/clients/clash.yaml
  ```
- **FlClash (Local Profile Mode)**: Run `python3 scripts/generate_local_config.py` and import the generated `clients/flclash.local.yaml` via **Import from File**.
- Automatically configures `日常流媒体` (Daily Streaming), `AI-专线` (Dedicated AI), and `Discord` groups with scoped YouTube QUIC blocking.

### 2. Shadowrocket (iOS / macOS)
1. In the **Config** tab, tap **Add from URL**, paste the following address, and download:
   ```
   https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/shadowrocket.conf
   ```
2. Set **Global Routing** to **Config** on the Home screen.
3. The client automatically splits daily media, AI, and Discord traffic.

### 3. LG webOS TV
Fully aligned with the `104.24.147.56` high-throughput node in this repository. Serves as the primary endpoint for Alcyone on the TV, ensuring fast poster artwork fetching and uninterrupted 4K YouTube streaming.

## Routing Group Design

| Proxy Group | Default Egress | Handled Workloads & Characteristics |
|---|---|---|
| **`日常流媒体`** | `CF-MEDIA` | YouTube, Twitter/X, GitHub, and general downloads. Gigabit bandwidth, unmetered. |
| **`AI-专线`** | `GCP-AI-SS` / `GCP-AI` / `TT` | Gemini, Google AI Studio, Antigravity, OpenAI, Claude, Perplexity, Grok, and related AI tools. Supports chained `Shadowsocks` relay via `CF-MEDIA` without nested Reality handshake drops. |
| **`Discord`** | `CF-MEDIA` (`GCP-AI-SS` fallback) | Handles Discord messaging, WebSocket, and CDN media traffic; pairs with a low-load `PROXYIP` for full bandwidth, with one-click fallback to `GCP-AI-SS` (excludes `TT`). |

## Security & Privacy Assurance

- **Zero credential leakage**. The published `clash.yaml` and `shadowrocket.conf` contain routing rules and strategy groups only. **They contain no proxies, private domains, UUID secrets, or subscription tokens**. Private node profiles (`.work/`), generated local configs (`clients/*.local.yaml`), and node QR codes (`clients/*.png`) are excluded via `.gitignore`.
- **Cannot function as standalone proxies**. Third parties downloading these files cannot connect to any proxy server. Clients require users to supply their own backend subscription.
- **Public Anycast IP**. The address `104.24.147.56` in `ip.txt` is an official public Cloudflare CDN Anycast endpoint, not a private server. Without valid VLESS credentials, no tunnel can be established.

## Verification and Testing

This project includes end-to-end health checking tools to ensure all published endpoints provide working outbound connectivity:

```bash
# Run unit tests (16 unit tests passing)
python3 -m unittest discover -s tests -v

# End-to-end chain verification and routing check
python3 scripts/verify_chain.py --ip 104.24.147.56
```
