# edge-routing

Minimal dual-track home routing setup for Windows (Concord), macOS/iOS (Shadowrocket), and LG webOS TV: **heavy streaming on free fast tunnels, AI tools on a dedicated clean exit, and local/Steam downloads direct.**

[English](README_en.md) | [简体中文](README.md) | [Optimization Log](docs/optimization-log.md) | [AGENTS.md](AGENTS.md)

```mermaid
flowchart LR
    dev["Windows (Concord) / Mac & iOS (Shadowrocket)"]
    tv["LG TV (Built-in Mihomo 64-bit)"]

    dev -->|"YouTube / X / Discord"| warp["WARP-AWG Primary / CF-MEDIA Fallback"]
    dev -->|"Gemini / ChatGPT / Claude / Google"| ai["AI-专线 (GCP-AI VLESS-Reality Direct)"]
    dev -->|"Direct / Apple / Steam CDN"| direct["Direct Broadband"]
    tv -->|"4K Streaming"| warp
    tv -->|"Direct / LAN Plex"| direct
```

## Preview (Windows Concord + Zashboard)

Windows runs the headless Rust core **[Concord](https://github.com/concord-net/concord)** as a system task alongside a tiny pure-Rust 4K tray companion (~30 MiB core RAM, dashboard opened on demand in browser):

| Minimal 2-Group Routing (`~28 MiB`) | Routing Rules & Providers (`64 rules / 11 sets`) |
|---|---|
| ![Concord Proxies](docs/images/concord-proxies.png) | ![Concord Rules](docs/images/concord-rules.png) |

## Policy Groups

| Group | Traffic | Default |
|---|---|---|
| **日常流媒体** | YouTube, X, Discord, GitHub, Steam Store/Community, general overseas traffic | `WARP-AWG` (~18 MB/s peak); `CF-MEDIA` fallback |
| **AI-专线** | Community AI ruleset (Gemini / OpenAI / Claude / Cursor) + Google Search/Auth | `GCP-AI` (direct `VLESS-Reality`, backup `TT`) |

## Quick Start

1. **Deploy the Cloudflare Worker** (config assembly only, carries zero user traffic):
   ```bash
   cd worker && npm install && npx wrangler login && npm run deploy
   ```
2. **Register WARP & sync secrets** (kept strictly in local `.work/` and Cloudflare Secrets):
   ```bash
   python3 scripts/setup_warp_and_route64.py --register-warp --probe-warp --interface en0
   python3 scripts/sync_worker_secrets.py
   ```
3. **Connect devices**:
   - **Windows (Concord + Rust Tray)**: see [clients/windows-concord/README.md](clients/windows-concord/README.md), subscription `https://<domain>/<TOKEN>/clash`
   - **macOS / iOS (Shadowrocket)**:
     - Nodes: `https://<domain>/<TOKEN>/shadowrocket` (includes direct `GCP-AI` + `WARP-AWG`; append `?nodes=cf` only if preserving local chained AI nodes)
     - Rules: `https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/shadowrocket.conf`
   - **LG TV (Built-in 64-bit Mihomo)**: run `python3 scripts/generate_local_config.py --tv` (`WARP-AWG` primary / `CF-MEDIA` fallback) and push via `clean-webos-launcher/tools/setup-vpn.py --config-only`; line 1 (`#CF-MEDIA`) in `ip.txt` remains as fallback
   - **Health check**: `https://<domain>/<TOKEN>/health` (sanitized, no secrets)

## Security & Verification

This public repository contains **no secrets or private nodes** and cannot connect to any proxy on its own.

```bash
python3 -m unittest discover -s tests -v
cd worker && npm run types && npm run typecheck && npm test && npm run dry-run
```
