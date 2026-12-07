# Cloudflare Anycast 优选与双轨分流架构 (CF-MEDIA / AI-专线)

兼顾通用流媒体与下载的免费千兆极速，以及对风控敏感的 AI 业务高可用性。全平台（iOS、Windows、macOS、LG 电视）统一配置。

[简体中文](README.md) | [English](README_en.md)

```mermaid
flowchart LR
    client["全平台客户端 (iOS / PC / Mac / LG 电视)"]
    
    subgraph media["日常流媒体通道 (CF-MEDIA / CF-FALLBACK)"]
        entry["Anycast 优选入口 (主用 HKG 104.17.214.48 + LAX 双热备)"]
        worker["EdgeTunnel (Pages 运行时)"]
        dest_gen["通用站点 (YouTube 4K / GitHub / 常用下载)"]
        entry --> worker --> dest_gen
    end
    
    subgraph ai["AI 与社交低延迟通道 (GCP-AI-SS)"]
        node_ai["AI / 社交落地节点 (GCP-AI-SS 链式落地 / TT 备用)"]
        dest_ai["高交互与风控业务 (Gemini / Antigravity / Discord / Twitter-X)"]
        node_ai --> dest_ai
    end

    client -->|通用流量: 默认分流| entry
    client -->|AI / Discord / Twitter-X 流量| node_ai
```

## 为什么需要本项目

- **免费千兆流量与 AI 纯净出口兼得**。Cloudflare 机房 IP（ASN 13335）被 Google Gemini 严格封锁。本架构在客户端精准分离流量。99% 的大流量娱乐走完全免费的千兆 Anycast，AI 业务自动切换至纯净专线，彻底杜绝 400 报错与人机验证。
- **告别节点频繁横跳与单点拥堵**。停用无意义的海外机房 Actions 测速，固化本地晚高峰实测 0 丢包的优选 Anycast 入口（主用 HKG `104.17.214.48`，搭配 `104.25.183.85` / `108.162.192.177` 组成 `CF-FALLBACK` 故障热备），长连接稳固且在主入口拥堵超时时自动切换。
- **精准解决 YouTube 与 X 播放/加载假死**。针对 WebSocket 隧道不支持 UDP 的特性，Clash/FlClash 配置针对 YouTube（`googlevideo.com` / `youtube.com`）与 X/Twitter（`x.com` / `twitter.com` / `twimg.com`）阻断 QUIC（UDP 443），强制走高速 TCP（HTTP/2）消除超时假死，同时避免误伤 Discord 等其他应用；Shadowrocket 通过 `block-quic = all-proxy` 处理。
- **全生态全设备统一配置**。一套设计对齐所有设备：iPhone、iPad、Windows、Mac 以及客厅中的 LG webOS OLED 电视，真正做到一次调优、全屋共享。

## 客户端一键配置

### 1. CF Worker 统一订阅（推荐：Windows Murge + iOS/macOS Shadowrocket）
如果希望在 Mac 或 Windows 改完仓库规则/`ip.txt` 并 `git push` 后，各设备直接通过 URL 更新（告别本地生成与文件传图/传配置），可部署 `worker/` 下的私有 Cloudflare Worker：
1. 首次部署 Worker（创建服务并获取绑定域名）：
   ```bash
   cd worker && npm install && npx wrangler login && npm run deploy
   ```
2. 在项目根目录同步 `.work/` 私有节点凭据至 Cloudflare Worker Secrets（会自动生成高熵 `SUB_TOKEN`）：
   ```bash
   python3 scripts/sync_worker_secrets.py
   ```
3. **强烈推荐在 Cloudflare 绑定自定义子域名**（如 `https://<your-sub-domain>`）：
   - 默认 `*.workers.dev` 在国内被阻断，且经由 `CF-MEDIA`（EdgeTunnel）代理回连 `*.workers.dev` 会触发 Cloudflare `1101` 限制；
   - 绑定自定义子域名后，Murge 与 Shadowrocket 均可**关闭「通过代理更新」直连秒更**。
4. 各端填入订阅地址：
   - **Windows (Murge / Mihomo / FlClash)**：导入完整订阅 URL：
     ```text
     https://<your-sub-domain>/<SUB_TOKEN>/clash
     ```
   - **Shadowrocket (iOS / macOS)**：
     - 节点订阅（默认下发全部节点；若需保留本地已绑好前置代理的链式 `GCP-AI-SS` 节点，请加 `?nodes=cf` 并在小火箭中**留空订阅备注**以保持节点名为 `CF-MEDIA`）：
       ```text
       https://<your-sub-domain>/<SUB_TOKEN>/shadowrocket
       ```
     - 分流规则继续使用下方公开 `shadowrocket.conf` 的 `update-url`。
   - **脱敏自检端点**：`https://<your-sub-domain>/<SUB_TOKEN>/health`（仅返回入口 IP、节点名与规则行数，不输出任何密钥）。

### 2. 桌面端 (Murge / Clash Verge Rev / FlClash 本地兜底)
- **Murge / Clash Verge Rev（Merge / 覆写模式）**：添加免翻 CDN 链接作为规则覆写：
  ```
  https://fastly.jsdelivr.net/gh/RealRayTan/edge-routing@main/clients/clash.yaml
  ```
- **FlClash / 离线兜底（本地配置模式）**：运行 `python3 scripts/generate_local_config.py`，并在客户端选择「从本地文件导入」生成的 `clients/flclash.local.yaml`，免去在线转换故障烦恼。
- 自动生成`CF-FALLBACK`、`日常流媒体`、`AI-专线`、`Discord` 与 `Twitter/X` 分组，内嵌 YouTube 与 X/Twitter 专属 QUIC 阻断规则。

### 3. Shadowrocket (iOS / macOS)
1. 在小火箭“配置”页面点击“从 URL 添加”，输入以下地址并下载应用：
   ```
   https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/shadowrocket.conf
   ```
2. 在首页确保“全局路由”设置为“配置”。
3. 首页自动展示三大专线分组，自动执行分流。

### 4. LG webOS 电视
与本项目仓库的首行主入口 `104.17.214.48`（HKG）保持一致。直接作为电视端 Alcyone 的主力接入点，保障电视海报抓取与 YouTube 4K 顺畅播放。

## 策略组设计

| 策略组名称 | 默认出口 | 承载业务与特性 |
|---|---|---|
| **`CF-FALLBACK`** | `CF-MEDIA` → `BK1` → `BK2` | `fallback` 故障热备组（主用 `104.17.214.48`，备用 `104.25.183.85` / `108.162.192.177`），仅在当前入口超时/异常时切换，避免频繁横跳。 |
| **`日常流媒体`** | `CF-FALLBACK` | 负责 YouTube、GitHub 及通用大流量下载。千兆带宽，完全免费。 |
| **`AI-专线`** | `GCP-AI-SS` / `GCP-AI` / `TT` | 负责 Gemini、Google AI Studio、Antigravity、OpenAI、Claude、Perplexity、Grok 等 AI 业务。支持通过 `CF-FALLBACK` 链式落地。 |
| **`Discord`** | `GCP-AI-SS`（备选 `日常流媒体`） | 独立承载 Discord 消息、WebSocket 与图床流量；默认直走 `GCP-AI-SS` 避开公共 `PROXYIP` 二次绕路拥堵，也可一键切回 `日常流媒体` 节省 GCP 出站流量。 |
| **`Twitter/X`** | `GCP-AI-SS`（备选 `日常流媒体`） | 独立承载 X / Twitter 信息流、API 与媒体图床；默认走 `GCP-AI-SS` 避开 Cloudflare 公共 `PROXYIP` 卡顿，也可一键切回 `日常流媒体`。 |

## 安全与隐私说明

- **零凭据暴露**。仓库中发布的 `clash.yaml`、`shadowrocket.conf` 与 `worker/` 源码仅包含分流规则、模板逻辑与公开逻辑，**完全不含任何节点信息、私密域名、UUID 密码或订阅 Token**；所有私有节点凭据与 `SUB_TOKEN` 仅托管在 Cloudflare Worker Encrypted Secrets 中，本地私有文件（`.work/`、`.work/worker-token.txt`、`worker/.dev.vars`）、本地成品配置（`clients/*.local.yaml`）与节点二维码（`clients/*.png`）均已纳入 `.gitignore` 忽略。
- **无法单独作为代理连接**。他人仅下载这些配置文件无法连接到任何代理服务。客户端必须由使用者自行绑定并导入属于自己的节点订阅后方能生效。
- **公共 Anycast IP 说明**。`ip.txt` 中收录的 `104.17.214.48` 等地址均为 Cloudflare 官方公开广播的公共 CDN 边缘地址，并非任何人的私有服务器。缺少专属 VLESS 凭据时无法建立任何隧道连接。

## 验证与测试

本项目内置端到端链路健康自检与 Worker 单元测试，确保发布节点与订阅服务均稳定可用：

```bash
# 运行 Python 单元测试（21 项单元测试全部通过）
python3 -m unittest discover -s tests -v

# 运行 Cloudflare Worker 类型检查与单元测试（10 项 Vitest 单测全部通过）
cd worker && npm run types && npm run typecheck && npm test

# 端到端链路可用性与分流检测
python3 scripts/verify_chain.py --ip 104.17.214.48
```
