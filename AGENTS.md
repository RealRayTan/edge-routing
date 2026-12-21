# AGENTS.md — 架构铁律与排障防坑指南

本文件记录本仓库在多次调优与故障复盘后沉淀的硬性边界，**任何对分流规则、入口 IP、WARP 节点、订阅 Worker 或本地生成器的改动都必须先遵守以下约束，严禁重复踩坑**。

> 历史调优流水、各阶段实测数据表与后续升级选型记录已解耦至 [docs/optimization-log.md](docs/optimization-log.md)（按时间倒序追加），本文件仅保留精简常驻铁律。

---

## 1. 项目定位与现状约束

- **数据面与控制面分离**：
  - **数据面（双轨高速）**：
    - **免费流媒体与日常主力（PC / Mac / iOS）**：**Cloudflare WARP 官方原生通道**（`.work/media-nodes.json` + Worker Secret `MEDIA_NODES_JSON`），包含 **`WARP-AWG`**（AmneziaWG 混淆 UDP，白天空口实测 ~173 ms）与 **`WARP-MASQUE-H2`**（HTTP/2 TCP 443，实测 ~248 ms）。流量直连 CF 官方 WARP 网关，**完全不经过 EdgeTunnel Serverless 脚本与公共 `PROXYIP`**，原生支持 UDP。
    - **`CF-MEDIA`（电视主力 & 极端兜底）**：Cloudflare Anycast + EdgeTunnel (VLESS + WebSocket + TLS)，保留给暂不支持 `AmneziaWG`/`MASQUE` 的 **LG webOS 电视（Alcyone）**、作为 `GCP-AI-SS` 前置链式代理以及 WARP 异常时的零风险兜底。
    - **`AI-专线`（纯净隔离出口）**：当前由基于 `CF-MEDIA` 前置链式落地的 Shadowsocks 节点 `GCP-AI-SS` 承载（`.work/ai-node.json` + `AI_NODES_JSON`）；渲染层已原生支持 `ss`、`vless`（Reality 直连）、`wireguard`（含纯 IPv6 + 节点级 DNS64）与 `masque`，后续可零代码切换。
  - **控制面（统一订阅管家）**：`worker/`（`edge-routing-sub`）**不转发任何上网流量**，仅在客户端刷新订阅时实时拼装 GitHub `main` 公开规则与 Cloudflare Encrypted Secrets，并承接 `/health` 脱敏自检与可选灰云 DNS 切换。
- **`TT` 仅限救急**：`TT` 为借用的付费节点，**严禁将其设为日常主力或默认出口**（包括 X/Twitter、Discord 或日常流量）。
- **首行兼容性**：`ip.txt` 首行节点标签必须保持 `#CF-MEDIA`，不可随意更名或删改，以保证 Shadowrocket 本地链式绑定（`代理通过 -> CF-MEDIA`）及 LG webOS 电视端开箱即用。

---

## 2. 入口与端点筛选铁律（丢包率 ≫ 账面延迟，禁止盲目多节点横跳）

- **只信物理网卡实测，禁用自动 100+ 节点竞速横跳**：
  - 严禁在 GitHub Actions 或 Cloudflare Worker 中引入海外自动扫 IP，也不要照搬 `url-test` 100+ 节点每 150 秒自动横跳（易引发长连接断流与 502）；
  - 开启 TUN / `icmp-auto-reply = true` 时直接 `ping` 会得到 `0.5 ms` 本地回环假延迟，必须绑定物理网卡（macOS 使用 `ping -b en0`、`curl --interface en0 --noproxy '*' --resolve ...` 或 `python3 scripts/setup_warp_and_route64.py --probe-warp --interface en0`）并在**晚高峰（21:00–00:30）跨时段复测**，仅固化 1–2 个 0% 丢包精品端点。
- **`CF-MEDIA` 破除“低 Ping 陷阱”**：
  - 2026-12-09 实测证实：即便香港（HKG）入口 0% 丢包、ping 仅 123–150 ms，经 EdgeTunnel 出站访问 YouTube / X / Discord 的端到端 TTFB 仍比紧邻北美源站的美西 `104.16.39.201`（LAX）慢 0.5–2 秒。**禁止仅因 ICMP ping 更低而将 `ip.txt` 替换为 HKG 入口**，更新 `ip.txt` 须以端到端 `verify_chain.py` + 目标站 TTFB 为准。
- **`WARP-MASQUE-H2` SNI 禁区**：
  - 国内 TCP 443 直连默认 SNI `consumer-masque.cloudflareclient.com` 会立即触发 SNI RST 及约 90 秒临时封禁；**必须使用非拦截 SNI（如 `www.temu.com`）** 并配合真实物理网卡 TLS 1.3 握手验证。

---

## 3. 分流配置铁律（极简 3 分组，职责清晰不重叠）

- **保持极简 3 分组**：`日常流媒体`、`AI-专线`、`Discord`。**不要在未明确确认底层原因前持续叠新分组或复杂补丁**。
- **媒体节点与 AI 节点隔离**：
  - `MEDIA_NODES_JSON`（`.work/media-nodes.json`）仅注入 `日常流媒体` 与 `Discord`；
  - `AI_NODES_JSON`（`.work/ai-node.json`）仅注入 `AI-专线` 与 `Discord` 备选；
  - Shadowrocket 的 `/shadowrocket?nodes=cf` 端点下发 `CF-MEDIA` + `MEDIA_NODES_JSON`（排除 `AI_NODES_JSON`），既能让小火箭同步获取 `WARP-AWG` / `WARP-MASQUE-H2`，又不覆盖本地手动链式绑定的 `GCP-AI-SS`。
- **禁止保留不存在的节点槽位**：不要在 `clients/shadowrocket.conf` 的 `[Proxy Group]` 中残留当前订阅里不存在的节点名（如旧版 `GCP-AI` 或尚未导入的占位名）。
- **Shadowrocket 策略组命名禁忌**：策略组名称避免使用 `/` 等特殊字符（例如 `Twitter/X` 易触发解析或匹配异常），优先使用简洁中文或纯字母名称。
- **避免过度嵌套与误压链式节点**：
  - 保持扁平单层 `select`，不引入多层 `CF-FALLBACK` 嵌套；配置了 `.work/dns-switch.json` 的 `entry_domain` 时统一渲染单个 `CF-MEDIA` 动态入口节点；
  - 不要把 X/Twitter 这类高并发多图床请求默认压到套在 `CF-MEDIA` 上的链式 `GCP-AI-SS`。
- **保留关键底层不变量**：
  - `clients/clash.yaml` 中的 `RULE-SET,cncidr,DIRECT,no-resolve` 禁止去掉 `,no-resolve`；
  - `scripts/generate_local_config.py` 与 `worker/` 必须原样透传 `node-profile.json` 中的 `transport.path`（如 `/proxyip=...`），禁止硬编码覆盖为 `/`；
  - `clients/clash.yaml` 保留对 YouTube（`googlevideo.com`、`youtube.com`）与 X/Twitter（`x.com`、`twitter.com`、`twimg.com`）的精准 UDP 443 阻断，兼容 `CF-MEDIA` 兜底且不误伤 Discord；
  - 全平台配置当前已统一开启 `ipv6 = true`（`render-clash.ts`、`generate_local_config.py`、`clients/shadowrocket.conf`）以兼容 WireGuard / IPv6 隧道节点，节点级 DNS64 须隔离在节点内部 `remote-dns-resolve: true` + `dns: [...]` 中，避免污染全局国内 DNS；
  - **Google 生态按“大流量 vs 小流量”切分（禁止回退到逐条手补 Google AI 域名）**：`clients/clash.yaml` 与 `clients/shadowrocket.conf` 须保持 **YouTube / Google Drive / Photos / `dl.google.com` / `googleusercontent.com`（走 `日常流媒体`）与 Discord（含 GCS 附件，走 `Discord`）** 优先于整包 Google 规则；其余整包 Google 生态（`google.com` / `googleapis.com` / `gstatic.com` / `.goog` 等）与社区自动更新 AI 规则集（Clash 为 MetaCubeX `category-ai-!cn.yaml`，Shadowrocket 为 `AI.txt`）统一走 `AI-专线`，根治 Gemini `(1060)` 双出口会话分裂及 WARP 下 Google 搜索弹盾。

---

## 4. 排障标准顺序（先分层定位，禁止盲目打补丁）

当出现“刷 X 慢 / Discord 卡死 / 节点超时”时，必须按以下 3 步先定位瓶颈所在层，再决定是否改动：

1. **查本地宽带基线**：用物理网卡（`ping -b en0`）直连国内公共 DNS（`119.29.29.29` / `223.5.5.5`），确认本地宽带无丢包。
2. **查当前入口/端点直连质量**：
   - `CF-MEDIA`：`ping -b en0 104.16.39.201` + `curl --interface en0 --resolve speed.cloudflare.com:443:104.16.39.201 ...`；
   - `WARP-AWG` / `WARP-MASQUE-H2`：物理网卡 `ping -b en0` + `curl --interface en0 -k --http2 --resolve www.temu.com:443:<IP> https://www.temu.com/`，核对丢包率、UDP QoS 与 SNI 是否触发 RST。
3. **查各分组实际出口**：通过代理访问 `https://<target>/cdn-cgi/trace`，核对命中的出口节点与 IP，排查规则漏网、WARP 弹盾还是公共 `PROXYIP` 拥堵。

---

## 5. 免费架构的新边界与长期升级路径

- **免费流媒体层已突破 EdgeTunnel 瓶颈**：
  - 过去基于 EdgeTunnel (WS/TCP) 的架构受限于多层握手、无 UDP 及公共 `PROXYIP`，物理上限卡在 ~400 ms；
  - 2026-12-21 引入 **Cloudflare WARP 官方原生通道（`WARP-AWG` 173 ms + `WARP-MASQUE-H2` 248 ms）** 后，免费层已做到无 `PROXYIP` 拥堵、原生支持 UDP 与日常秒开（待晚高峰持续观察 `WARP-AWG` 是否遇 UDP QoS；若长期稳定可进一步精简掉 `WARP-MASQUE-H2`）。
- **剩余边界（`AI-专线` 的长期方案）**：
  - Cloudflare WARP 出口仍会触发 Google AI / Gemini 风控，且免费公益容器（`bot-hosting`）、公共志愿中继（`VPN Gate`）及纯 IPv6 公益隧道（`Route64` 裸 WireGuard + 欧美共享 NAT64）均不适合长期承载主力 AI 账号；
  - 待 `GCP-AI-SS` 赠金到期后，最稳妥的长期替代路径是低价**独立 IPv4 VPS**（如 \$10–\$20/年美西普通线路或 \$35–\$50/年三网优化线路）直连部署 `sing-box`（`VLESS-Reality` 主用 + 可选 `Hysteria2`），本仓库渲染层已原生支持 `vless` Reality 直连，填入 `.work/ai-node.json` 即可零代码接入。

---

## 6. 安全脱敏与发布检查清单

- **严格脱敏（公开仓库）**：严禁将 `.work/`（含 `node-profile.json`、`ai-node.json`、`media-nodes.json`、`warp-credentials.json`、`dns-switch.json`、`route64.conf`、`worker-token.txt`）内的任何私密域名、个人 VPS IP、`PROXYIP`、UUID、私钥/公钥、密码、账号 ID、邮箱或 `SUB_TOKEN` 写入仓库文件、测试快照、提交日志或终端回显；严禁提交 `.work/`、`clients/*.local.yaml`、`clients/*.png`、`worker/.dev.vars`。
- **Cloudflare Cron 语法约束**：Worker `wrangler.jsonc` 与 `worker/src/dns-switch.ts` 中周几表达式须使用 `MON-FRI` / `SAT,SUN`（Cloudflare Cron 不支持 `6,0`）。
- **改动必跑验证**：
  ```bash
  python3 scripts/generate_local_config.py
  python3 -m unittest discover -s tests -v
  cd worker && npm run types && npm run typecheck && npm test && npm run dry-run
  ```
- **发布同步要求**：
  - 修改 `ip.txt`、`clients/clash.yaml` 或 `clients/shadowrocket.conf` 后必须 `git push` 才会对线上订阅与小火箭配置生效；
  - 修改 `.work/` 私有节点凭据后须运行 `python3 scripts/sync_worker_secrets.py` 同步至 Encrypted Secrets；
  - 修改 `worker/src/` 后需重新运行 `cd worker && npm run deploy`；若通过 Cloudflare API 直接上传脚本，**必须在 `metadata` 中显式保留 `keep_bindings: ["secret_text"]`**，防止覆盖丢失已托管的 Encrypted Secrets。
