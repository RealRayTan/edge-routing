# Cloudflare WARP / Anycast 优选与双轨分流架构 (WARP + CF-MEDIA / AI-专线)

兼顾日常流媒体与下载的免费原生低延迟，以及对风控敏感的 AI 业务纯净出口；由零凭据公开仓库 + 私有 Cloudflare Worker 统一分发，覆盖 Windows（Murge / Mihomo）、iOS / macOS（Shadowrocket）与 LG webOS 电视。

[简体中文](README.md) | [English](README_en.md) | [优化实验记录](docs/optimization-log.md) | [架构铁律](AGENTS.md)

```mermaid
flowchart LR
    client["全平台客户端 (Windows Murge / Mac & iOS 小火箭)"]
    tv["LG webOS 电视 (Alcyone)"]

    subgraph media["日常流媒体 & Discord 通道（免费原生高速）"]
        warp["WARP 原生节点 (WARP-AWG 173ms / MASQUE-H2 248ms)"]
        cf["CF-MEDIA 兜底 & 电视主干 (104.16.39.201 → EdgeTunnel)"]
        dest_gen["通用站点 (YouTube 4K / X / Discord / GitHub)"]
        warp --> dest_gen
        cf --> dest_gen
    end

    subgraph ai["AI-专线通道（纯净独享出口）"]
        node_ai["AI 落地节点 (GCP-AI-SS 链式 / 支持直连 Reality & WireGuard)"]
        dest_ai["AI 服务 (Gemini / AI Studio / Antigravity / OpenAI / Claude)"]
        node_ai --> dest_ai
    end

    client -->|日常流量 / Discord| warp
    client -.->|极端兜底| cf
    tv -->|电视直连 #CF-MEDIA| cf
    client -->|AI 业务隔离| node_ai
```

> **控制面与数据面解耦**：仓库中的 `worker/`（`edge-routing-sub`）**不转发任何上网流量**，仅在你点击「更新订阅」时实时拉取 GitHub `main` 规则并结合 Cloudflare Encrypted Secrets 动态拼装客户端配置。

## 为什么需要本项目

- **突破 EdgeTunnel 瓶颈，免费层实现 173 ms 秒开**。旧版 EdgeTunnel 运行于 CF Pages JS 脚本，受限于 TCP+TLS+WS 多层握手、不支持 UDP 与公共 `PROXYIP` 拥堵（约 438 ms）。新版引入直连 Cloudflare 官方网关的 **`WARP-AWG`（AmneziaWG 混淆 UDP，实测 173 ms）** 与 **`WARP-MASQUE-H2`（TCP 443 HTTP/2，实测 248 ms）**，不经过 Serverless 转发、原生支持 UDP、告别 `PROXYIP` 限流；同时保留 `CF-MEDIA` 守护 LG 电视端与极端兜底。
- **免费千兆流量与 AI 纯净出口兼得**。Cloudflare 出口容易触发 Google Gemini 等 AI 业务风控。本架构在客户端将 99% 大流量娱乐与 AI 业务精准拆离，AI 流量自动走独立 `AI-专线`（支持 `Shadowsocks`、`VLESS-Reality`、`WireGuard`）。
- **告别多节点盲目横跳与 502**。坚持本地物理网卡（`en0`）实测，仅固化 1–2 个 0% 丢包精品端点，拒绝 100+ 节点 `url-test` 频繁切换导致的长连接断流。
- **全生态全设备统一配置**。一次修改、一次推送，Windows、Mac、iPhone、iPad 与客厅 LG webOS 电视全屋对齐。

## 客户端一键配置

### 1. CF Worker 统一订阅（推荐：Windows Murge + iOS/macOS Shadowrocket）

1. **首次部署 Worker**：
   ```bash
   cd worker && npm install && npx wrangler login && npm run deploy
   ```
2. **自动注册免费 WARP 凭证并探测本机最稳端点**（写入本地 `.work/media-nodes.json`，不提交仓库）：
   ```bash
   python3 scripts/setup_warp_and_route64.py --register-warp --probe-warp --interface en0
   ```
   *(可选：若后续导入 Route64 等 WireGuard `.conf` 到 `AI-专线`，可运行 `python3 scripts/setup_warp_and_route64.py --import-route64 .work/route64.conf`)*
3. **同步 `.work/` 私有节点凭据至 Cloudflare Worker Secrets**（自动生成高熵 `SUB_TOKEN`）：
   ```bash
   python3 scripts/sync_worker_secrets.py
   ```
4. **强烈推荐在 Cloudflare 绑定自定义子域名**（`https://<your-sub-domain>`）：
   - 默认 `*.workers.dev` 在国内受阻，绑定自定义子域名后，Murge 与 Shadowrocket 均可**关闭「通过代理更新」直连秒更**。
5. **各端填入订阅地址**：
   - **Windows (Murge / Mihomo / FlClash)**：
     ```text
     https://<your-sub-domain>/<SUB_TOKEN>/clash
     ```
   - **Shadowrocket (iOS / macOS)**：
     - 节点订阅（默认下发全部节点；若需保留本地已绑好前置代理的链式 `GCP-AI-SS`，请加 `?nodes=cf` 并**留空订阅备注**——该模式会自动下发 `CF-MEDIA`、`WARP-AWG`、`WARP-MASQUE-H2` 且不覆盖本地 `GCP-AI-SS`）：
       ```text
       https://<your-sub-domain>/<SUB_TOKEN>/shadowrocket
       ```
     - 分流规则继续使用下方公开 `shadowrocket.conf` 的 `update-url`。
   - **脱敏自检端点**：`https://<your-sub-domain>/<SUB_TOKEN>/health`（仅返回入口 IP、媒体/AI 节点名与规则行数，不输出任何密钥）。
   - **可选：Worker Cron 灰云 DNS 切换**：配置 `.work/dns-switch.json` 后，`CF-MEDIA` 自动渲染为单入口灰云动态域名（`TTL = 60s`），支持定时与 `/<SUB_TOKEN>/switch?mode=fast|stable` 一键切换。

### 2. 桌面端离线兜底（本地生成配置）
- **Murge / Clash Verge Rev（Merge 覆写模式）**：
  ```text
  https://fastly.jsdelivr.net/gh/RealRayTan/edge-routing@main/clients/clash.yaml
  ```
- **离线独立配置模式**：运行 `python3 scripts/generate_local_config.py`，导入生成的 `clients/flclash.local.yaml`（与 Worker 渲染逻辑 1:1 同构）。

### 3. Shadowrocket (iOS / macOS)
1. 在小火箭「配置」页点击「从 URL 添加」，下载并应用：
   ```text
   https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/shadowrocket.conf
   ```
2. 首页「全局路由」设置为「配置」，自动呈现极简 3 分组。

### 4. LG webOS 电视
保持 `ip.txt` 首行 `104.16.39.201:443#CF-MEDIA` 兼容电视端 Alcyone，保障海报抓取与 YouTube 4K 流畅播放。

## 策略组设计（极简 3 分组）

| 策略组名称 | 可选节点 | 承载业务与特性 |
|---|---|---|
| **`日常流媒体`** | `CF-MEDIA`、`WARP-AWG`、`WARP-MASQUE-H2`、`DIRECT` | 负责 YouTube 4K、Twitter/X、GitHub、Steam 商店/社区及海外通用流量。推荐电脑/手机切至 `WARP-AWG`（173 ms，最快）或 `WARP-MASQUE-H2`（248 ms，纯 TCP 防 UDP 限速）。 |
| **`AI-专线`** | `GCP-AI-SS`、`TT`、`日常流媒体`、`DIRECT`（可扩展 `VLESS-Reality` / `WireGuard`） | 负责 Gemini、Google AI Studio、Antigravity、OpenAI、Claude、Perplexity、Grok、Cursor 等风控敏感业务及需规避公共 `PROXYIP` 的服务。 |
| **`Discord`** | `日常流媒体`、`WARP-AWG`、`WARP-MASQUE-H2`、`GCP-AI-SS`、`DIRECT` | 独立承载 Discord 消息、WebSocket 与图床附件；走 `WARP-AWG` / `WARP-MASQUE-H2` 可彻底免去公共 `PROXYIP` 拥堵且原生支持 UDP（排除 `TT`）。 |

## 安全与隐私说明

- **零凭据暴露**。公开仓库仅含规则模板、公共 Anycast IP（`104.16.39.201`）与无状态渲染逻辑，**完全不含私密域名、UUID、私钥、密码或订阅 Token**；所有凭据仅存于本地 `.work/`（已 `.gitignore`）并加密托管于 Cloudflare Worker Encrypted Secrets。
- **无法单独作为代理连接**。仅下载本仓库公开文件无法建立任何代理连接，须由使用者自行提供或注册私有节点凭据。

## 验证与测试

```bash
# 运行 Python 单元测试（27 项单元测试全部通过）
python3 -m unittest discover -s tests -v

# 运行 Cloudflare Worker 类型检查、单元测试与构建自检（14 项 Vitest 单测全部通过）
cd worker && npm run types && npm run typecheck && npm test && npm run dry-run

# 端到端 CF-MEDIA 链路可用性检测
python3 scripts/verify_chain.py --ip 104.16.39.201
```
