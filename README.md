# edge-routing

双轨家庭网络分流配置（Windows Concord、macOS/iOS Shadowrocket、LG webOS 电视）：日常流媒体走免费 WARP 通道，AI 与 Google 服务走独立出口，国内网站与 Steam 下载直连。

[简体中文](README.md) | [English](README_en.md) | [优化记录](docs/optimization-log.md) | [维护约定](AGENTS.md)

```mermaid
flowchart LR
    dev["Windows (Concord) / Mac & iOS (Shadowrocket)"]
    tv["LG 电视 (内置 64 位 Mihomo)"]

    dev -->|"YouTube / X / Discord"| warp["WARP-AWG 主用 / CF-MEDIA 备选"]
    dev -->|"Gemini / ChatGPT / Claude / Google"| ai["AI-专线 (GCP-AI VLESS-Reality 直连)"]
    dev -->|"国内 / Apple / Steam 下载"| direct["宽带直连"]
    tv -->|"海外流媒体"| warp
    tv -->|"国内 / 局域网 Plex"| direct
```

## 界面预览（Windows Concord + Zashboard）

Windows 端使用无头运行的 Rust 内核 [Concord](https://github.com/concord-net/concord)（系统计划任务）配合轻量 Rust 托盘程序，内核常驻内存约 30 MiB，面板按需在浏览器打开：

| 策略组（内存约 `28 MiB`） | 规则与规则集（`64 规则 / 11 规则集`） |
|---|---|
| ![Concord Proxies](docs/images/concord-proxies.png) | ![Concord Rules](docs/images/concord-rules.png) |

## 分组策略

| 分组 | 负责流量 | 节点配置 |
|---|---|---|
| **日常流媒体** | YouTube、X、Discord、GitHub、Steam 商店/社区、常规海外站点 | 默认 `WARP-AWG`（晚高峰实测约 18 MB/s）；`CF-MEDIA` 作 TCP 443 备选 |
| **AI-专线** | 社区 AI 规则集（Gemini / OpenAI / Claude / Cursor 等）及 Google 搜索/登录 | 默认 `GCP-AI`（`VLESS-Reality` 直连）；备用 `TT` / `CF-MEDIA` |

## 快速部署

1. **部署 Cloudflare Worker 订阅服务**（仅生成配置，不转发上网流量）：
   ```bash
   cd worker && npm install && npx wrangler login && npm run deploy
   ```
2. **注册 WARP 凭据并同步私有配置**（密钥仅存本地 `.work/` 与 Cloudflare Secrets，不入库）：
   ```bash
   python3 scripts/setup_warp_and_route64.py --register-warp --probe-warp --interface en0
   python3 scripts/sync_worker_secrets.py
   ```
3. **客户端接入**：
   - **Windows（Concord + 托盘）**：见 [clients/windows-concord/README.md](clients/windows-concord/README.md)，订阅地址填 `https://<域名>/<TOKEN>/clash`
   - **iOS / macOS（Shadowrocket）**：
     - 节点订阅：`https://<域名>/<TOKEN>/shadowrocket`（下发 `WARP-AWG`、`GCP-AI`、`CF-MEDIA`；若需保留本地手动链式节点可加 `?nodes=cf`）
     - 规则配置：`https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/shadowrocket.conf`
   - **LG 电视（内置 64 位 Mihomo）**：运行 `python3 scripts/generate_local_config.py --tv` 生成精简配置（`WARP-AWG` 主用 / `CF-MEDIA` 备选），通过 `clean-webos-launcher/tools/setup-vpn.py --config-only` 推送重载
   - **状态检查**：`https://<域名>/<TOKEN>/health`（仅返回脱敏状态）

## 安全与验证

仓库仅包含公开规则、脚本与文档，不含密钥或私有节点信息。

```bash
python3 -m unittest discover -s tests -v
cd worker && npm run types && npm run typecheck && npm test && npm run dry-run
```
