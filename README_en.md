# edge-routing

Dual-track home routing configuration for Windows (Concord), macOS/iOS (Shadowrocket), and LG webOS TV: general streaming over Cloudflare WARP, AI and Google services over a dedicated exit, and domestic traffic plus Steam downloads direct.

[English](README_en.md) | [简体中文](README.md) | [Optimization Log](docs/optimization-log.md) | [AGENTS.md](AGENTS.md)

```mermaid
flowchart LR
    dev["Windows (Concord) / Mac & iOS (Shadowrocket)"]
    tv["LG TV (Built-in 64-bit Mihomo)"]

    dev -->|"YouTube / X / Discord"| warp["WARP-AWG Primary / CF-MEDIA Fallback"]
    dev -->|"Gemini / ChatGPT / Claude / Google"| ai["AI-专线 (GCP-AI VLESS-Reality Direct)"]
    dev -->|"Direct / Apple / Steam CDN"| direct["Direct Broadband"]
    tv -->|"Overseas Streaming"| warp
    tv -->|"Direct / LAN Plex"| direct
```

## Preview (Windows Concord + Zashboard)

Windows runs the headless Rust core [Concord](https://github.com/concord-net/concord) as a system scheduled task alongside a lightweight Rust tray utility (~30 MiB core RAM; Zashboard opens on demand in a browser):

| Policy Groups (`~28 MiB` RAM) | Rules & Providers (`64 rules / 11 sets`) |
|---|---|
| ![Concord Proxies](docs/images/concord-proxies.png) | ![Concord Rules](docs/images/concord-rules.png) |

## Policy Groups

| Group | Traffic | Nodes |
|---|---|---|
| **日常流媒体** | YouTube, X, Discord, GitHub, Steam Store/Community, general overseas sites | Default `WARP-AWG` (~18 MB/s measured peak); `CF-MEDIA` as TCP 443 fallback |
| **AI-专线** | Community AI ruleset (Gemini / OpenAI / Claude / Cursor) + Google Search/Auth | Default `GCP-AI` (direct `VLESS-Reality`); backup `TT` / `CF-MEDIA` |

## Quick Start

1. **Deploy the Cloudflare Worker** (config rendering only, carries no user traffic):
   ```bash
   cd worker && npm install && npx wrangler login && npm run deploy
   ```
2. **Register WARP credentials & sync secrets** (kept in local `.work/` and Cloudflare Secrets, never committed):
   ```bash
   python3 scripts/setup_warp_and_route64.py --register-warp --probe-warp --interface en0
   python3 scripts/sync_worker_secrets.py
   ```
3. **Connect devices**:
   - **Windows (Concord + Rust Tray)**: see [clients/windows-concord/README.md](clients/windows-concord/README.md), subscription URL `https://<domain>/<TOKEN>/clash`
   - **macOS / iOS (Shadowrocket)**:
     - Nodes: `https://<domain>/<TOKEN>/shadowrocket` (includes `WARP-AWG`, direct `GCP-AI`, and `CF-MEDIA`; append `?nodes=cf` if preserving local chained nodes)
     - Rules: `https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/shadowrocket.conf`
   - **LG TV (Built-in 64-bit Mihomo)**: run `python3 scripts/generate_local_config.py --tv` (`WARP-AWG` primary / `CF-MEDIA` fallback) and push via `clean-webos-launcher/tools/setup-vpn.py --config-only`
   - **Health check**: `https://<domain>/<TOKEN>/health` (sanitized status only)

## Security & Verification

This repository contains only public rules, scripts, and documentation—no secrets or private endpoints.

```bash
python3 -m unittest discover -s tests -v
cd worker && npm run types && npm run typecheck && npm test && npm run dry-run
```
