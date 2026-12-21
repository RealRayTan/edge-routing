# Home Smart Routing Setup (Fast Free Streaming · Reliable AI)

A unified routing setup for all home devices (Windows, Mac, iPhone / iPad, and LG webOS TV):

- **Videos, Social Media & Discord**: Runs on fast, free Cloudflare official tunnels with zero extra bandwidth cost.
- **AI Tools (Gemini / ChatGPT / Claude / Cursor)**: Automatically separated onto a dedicated clean line to avoid errors and endless CAPTCHAs.
- **Local Sites, Apple Services & Steam Game Downloads**: Connects directly through your home broadband at full speed.

[English](README_en.md) | [简体中文](README.md) | [Optimization Log](docs/optimization-log.md) | [Maintenance Rules](AGENTS.md)

```mermaid
flowchart LR
    dev["PC / Mac / iPhone / iPad"]
    tv["Living Room LG TV"]

    dev -->|"Videos / X / Discord"| warp["Fast Free Tunnel (WARP Primary / Legacy Fallback)"]
    dev -->|"Gemini / ChatGPT / Claude"| ai["Dedicated AI Line (Clean Exit)"]
    dev -->|"Local Sites / Steam Downloads / Apple"| direct["Direct Home Broadband"]
    tv -->|"YouTube 4K / Posters"| cf["TV Free Line (CF-MEDIA)"]
```

## Why This Setup?

1. **Free speed for heavy traffic, clean line for AI**
   4K video and browsing eat the most data, so they go through free high-speed tunnels. AI tools use very little data but are picky about IP reputation, so they get their own clean lane.
2. **Fixed reliable entries instead of constant switching**
   Only keeps 1–2 locally tested, low-loss entry points instead of juggling 100+ nodes that constantly switch and drop active connections.
3. **Edit once, update every device**
   This public repo only holds routing rules. Your private keys stay in your own Cloudflare account. When you tap "Update Subscription", a tiny private helper combines the latest rules with your private keys on the fly—**it never carries your browsing traffic, it only builds your config**.

## The 3 Groups

| Group | What It Handles | Recommended Pick |
|---|---|---|
| **日常流媒体** | YouTube, X, GitHub, Steam Store/Community, general overseas sites | `WARP-AWG` (fastest) on PC/Mac/iOS; switch to `WARP-MASQUE-H2` if evening peak feels throttled; `CF-MEDIA` as fallback |
| **AI-专线** | Gemini, ChatGPT, Claude, Cursor, plus Google Search & account sign-in (YouTube videos and Drive downloads stay on the free fast tunnel) | Your dedicated AI node (`GCP-AI-SS`, emergency backup `TT`) |
| **Discord** | Discord chat, voice, and media uploads | `WARP-AWG` or `WARP-MASQUE-H2` for smooth uploads and messaging |

## Quick Start

1. **Deploy your config helper** (one-time setup):
   ```bash
   cd worker && npm install && npx wrangler login && npm run deploy
   ```
2. **Register free fast nodes and sync your private keys** (keys stay locally in `.work/` and in your Cloudflare account—never committed to GitHub):
   ```bash
   python3 scripts/setup_warp_and_route64.py --register-warp --probe-warp --interface en0
   python3 scripts/sync_worker_secrets.py
   ```
3. **Add to your devices**:
   - **Windows (Murge, etc.)**: Import `https://<your-custom-domain>/<your-token>/clash`
   - **Mac / iOS (Shadowrocket)**:
     - Node subscription: `https://<your-custom-domain>/<your-token>/shadowrocket` (add `?nodes=cf` if you keep a manually chained local AI node—your fast free nodes still sync automatically)
     - Config rules URL: `https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/shadowrocket.conf`
   - **LG TV**: Keeps working out of the box with line 1 (`#CF-MEDIA`) in `ip.txt`.
   - **Quick status check**: Visit `https://<your-custom-domain>/<your-token>/health` (shows active node names only, never secrets).

> Offline fallback: Run `python3 scripts/generate_local_config.py` and import `clients/flclash.local.yaml` directly.

## Privacy & Safety

- **No passwords or private nodes in GitHub**: Everything public here is strictly routing rules, public addresses, and helper scripts.
- **Useless without your own keys**: Downloading this repository alone cannot connect to any proxy service.

## Verification

```bash
python3 -m unittest discover -s tests -v
cd worker && npm run types && npm run typecheck && npm test && npm run dry-run
```
