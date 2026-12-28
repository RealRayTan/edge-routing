# edge-routing

极简双轨全屋分流方案（Windows Concord + iOS/Mac 小火箭 + LG 电视）：**大流量娱乐走免费高速通道，AI 服务走独立干净出口，国内与 Steam 下载直连跑满宽带。**

[简体中文](README.md) | [English](README_en.md) | [演进日志](docs/optimization-log.md) | [维护约定](AGENTS.md)

```mermaid
flowchart LR
    dev["Windows (Concord) / Mac & iOS (小火箭)"]
    tv["LG 电视 (内置 Mihomo 64-bit)"]

    dev -->|"YouTube / X / Discord"| warp["WARP-AWG 主用 / CF-MEDIA 兜底"]
    dev -->|"Gemini / ChatGPT / Claude / Google"| ai["AI-专线 (GCP-AI VLESS-Reality 直连)"]
    dev -->|"国内 / Apple / Steam 下载"| direct["宽带直连"]
    tv -->|"4K 流媒体"| warp
    tv -->|"国内 / 局域网 Plex"| direct
```

## 界面预览（Windows Concord + Zashboard）

Windows 端采用 **Rust 代理内核 [Concord](https://github.com/concord-net/concord)（系统服务无头运行）+ 纯 Rust 4K 极简托盘**，常驻内存 ~30 MiB，面板按需在浏览器打开：

| 极简 2 分组（`~28 MiB`） | 精准分流规则与规则集（`64 规则 / 11 规则集`） |
|---|---|
| ![Concord Proxies](docs/images/concord-proxies.png) | ![Concord Rules](docs/images/concord-rules.png) |

## 分组策略

| 分组 | 负责流量 | 默认节点 |
|---|---|---|
| **日常流媒体** | YouTube、X、Discord、GitHub、Steam 商店/社区、日常海外站 | `WARP-AWG`（免费高速，晚高峰 ~18 MB/s）；`CF-MEDIA` 兜底 |
| **AI-专线** | AI 规则集（Gemini / OpenAI / Claude / Cursor 等）及 Google 搜索/登录 | `GCP-AI`（`VLESS-Reality` 直连，备用 `TT`） |

## 快速部署

1. **部署 Cloudflare Worker 订阅中心**（仅拼装配置，不经手上网流量）：
   ```bash
   cd worker && npm install && npx wrangler login && npm run deploy
   ```
2. **注册 WARP 节点并同步私有凭据**（密钥仅留本地 `.work/` 与 CF Secrets，不入库）：
   ```bash
   python3 scripts/setup_warp_and_route64.py --register-warp --probe-warp --interface en0
   python3 scripts/sync_worker_secrets.py
   ```
3. **客户端接入**：
   - **Windows（Concord + 极简托盘）**：见 [clients/windows-concord/README.md](clients/windows-concord/README.md)，订阅地址填 `https://<域名>/<TOKEN>/clash`
   - **iOS / Mac（Shadowrocket）**：
     - 节点订阅：`https://<域名>/<TOKEN>/shadowrocket`（全量下发直连 `GCP-AI` 与 `WARP-AWG`；如需保留本地手动链式节点再加 `?nodes=cf`）
     - 规则配置：`https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/shadowrocket.conf`
   - **LG 电视（内置 64 位 Mihomo）**：运行 `python3 scripts/generate_local_config.py --tv` 生成精简配置（`WARP-AWG` 主用 / `CF-MEDIA` 兜底），经 `clean-webos-launcher/tools/setup-vpn.py --config-only` 推送热重载；`ip.txt` 首行仍保留 `#CF-MEDIA` 兜底
   - **状态自检**：`https://<域名>/<TOKEN>/health`（仅返回脱敏节点名）

## 安全与验证

仓库仅含公开规则、脚本与文档，**不含任何密钥或私有节点**，单独下载无法连接任何代理。

```bash
python3 -m unittest discover -s tests -v
cd worker && npm run types && npm run typecheck && npm test && npm run dry-run
```
