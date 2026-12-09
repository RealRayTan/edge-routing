# AGENTS.md — 架构铁律与排障防坑指南

本文件记录本仓库在多次调优与故障复盘后沉淀的硬性边界，**任何对分流规则、入口 IP、订阅 Worker 或本地生成器的改动都必须先遵守以下约束，严禁重复踩坑**。

> 历史调优流水、各阶段实测数据表与后续升级选型记录已解耦至 [docs/optimization-log.md](docs/optimization-log.md)（按时间倒序追加），本文件仅保留精简常驻铁律。

---

## 1. 项目定位与现状约束

- **双轨架构**：
  - `CF-MEDIA`：免费 Cloudflare Anycast + EdgeTunnel (VLESS + WebSocket + TLS)，承载 99% 日常流媒体、下载与通用浏览。
  - `GCP-AI-SS`：基于 `CF-MEDIA` 前置链式落地的 Shadowsocks 节点（当前配置在 `.work/ai-node.json` 与 Worker Secrets 中），专供风控敏感的 AI 业务。
- **`TT` 仅限救急**：`TT` 为借用的付费节点，**严禁将其设为日常主力或默认出口**（包括 X/Twitter、Discord 或日常流量）。
- **首行兼容性**：`ip.txt` 首行节点标签必须保持 `#CF-MEDIA`，不可随意更名或删改，以保证 Shadowrocket 本地链式绑定（`代理通过 -> CF-MEDIA`）及 LG webOS 电视端开箱即用。

---

## 2. 入口 IP 筛选铁律（丢包率 ≫ 账面延迟）

- **0% 丢包与端到端 TTFB 优先于账面低 ping**：本架构主干使用 VLESS-WS (TCP)，遇到 20%+ 丢包会触发严重 TCP 重传与拥塞窗口塌缩。且 2026-12-09 白天实测证实：即便香港（HKG）入口 0% 丢包、ping 仅 123–150 ms，经 EdgeTunnel 访问 YouTube / X / Discord 的端到端 TTFB 仍比紧邻北美源站的美西 `104.16.39.201`（LAX）慢 0.5–2 秒。**禁止仅因 ICMP ping 更低而替换为 HKG 入口**，必须以物理网卡端到端目标站 TTFB 实测为准。
- **禁止恢复海外自动测速**：不要在 GitHub Actions 或 Cloudflare Worker 中重新引入自动化 CF IP 测速筛选：
  - 海外机房视角无法观测国内运营商晚高峰跨境丢包；
  - Cloudflare Worker 不支持对指定 CF IP 发起自定义解析回连（会触发 `1101` 错误）。
- **正确的本地测速方法**：
  - 开启 TUN / `icmp-auto-reply = true` 时直接 `ping` 会得到 `0.5 ms` 的本地回环假延迟；
  - 必须绑定物理网卡（macOS 使用 `ping -b en0` 与 `curl --interface en0 --noproxy '*' --resolve ...`），并在**晚高峰（21:00–00:30）跨时段多次复测**，确认长期 0% 丢包且端到端 `verify_chain.py` 通过后，才可更新 `ip.txt`。

---

## 3. 分流配置铁律（极简 3 分组，避免过度设计）

- **保持极简 3 分组**：`日常流媒体`、`AI-专线`、`Discord`。**不要在未明确确认底层原因前持续叠新分组或复杂补丁**。
- **禁止保留不存在的节点槽位**：当前不存在 `GCP-AI`（VLESS-Reality）节点，不要在 `clients/shadowrocket.conf` 等配置中残留无效节点名。
- **Shadowrocket 策略组命名禁忌**：策略组名称避免使用 `/` 等特殊字符（例如 `Twitter/X` 易触发解析或匹配异常），优先使用简洁中文或纯字母名称。
- **避免过度嵌套与误压链式节点**：
  - 彻底移除自动 `CF-FALLBACK` 多层嵌套，避免排障路径复杂化与意外切换；配置了 `.work/dns-switch.json` 的 `entry_domain` 时统一渲染单个 `CF-MEDIA` 动态入口节点。
  - 不要把 X/Twitter 这类高并发、多图床请求默认压到套在 `CF-MEDIA` 上的链式 `GCP-AI-SS`（TCP-over-TCP 叠丢包更易超时，且消耗 GCP 出站额度）。
- **保留 `cncidr` 的 `no-resolve`**：`clients/clash.yaml` 中的 `RULE-SET,cncidr,DIRECT,no-resolve` 禁止去掉 `,no-resolve`，避免未命中域名规则的冷门海外域名触发额外本地 DNS 解析。
- **保留 `ws_path` 透传**：`scripts/generate_local_config.py` 与 `worker/` 必须原样透传 `node-profile.json` 中的 `transport.path`（如 `/proxyip=...`），禁止硬编码覆盖为 `/`（否则 Discord 等 Cloudflare 托管站点易直接超时）。
- **保留精准 QUIC 阻断**：`clients/clash.yaml` 仅针对 YouTube（`googlevideo.com`、`youtube.com`）与 X/Twitter（`x.com`、`twitter.com`、`twimg.com`）阻断 UDP 443，强制走 HTTP/2 TCP，避免误伤 Discord 等应用；Shadowrocket 保留 `block-quic = all-proxy` 与 `ipv6 = false`。

---

## 4. 排障标准顺序（先分层定位，禁止盲目打补丁）

当出现“刷 X 慢 / Discord 卡死 / 网页超时”时，必须按以下 3 步先定位瓶颈所在层，再决定是否改动：

1. **查本地宽带基线**：用物理网卡（如 `ping -b en0`）直连国内公共 DNS（`119.29.29.29` / `223.5.5.5`），确认本地宽带本身无丢包。
2. **查当前 CF 入口直连质量**：用物理网卡直连 `ip.txt` 中的入口 IP（`ping -b en0` + `curl --interface en0 --resolve speed.cloudflare.com:443:<IP> ...`），核对真实丢包率、RTT 与落地机房 `colo`。
3. **查各分组实际出口**：通过代理访问 `https://<target>/cdn-cgi/trace`，核对实际命中的出口 IP（区分目标直出、EdgeTunnel `PROXYIP` 转发、还是 `GCP-AI-SS` 链式落地），排查是否因规则未命中或公共 `PROXYIP` 拥堵所致。

---

## 5. 免费架构的天花板与真正升级路径

- **认清能力边界**：免费 Cloudflare Anycast + EdgeTunnel (WS/TCP) 的目标是**免费、大流量、不断流**；美西 0 丢包下出现 ~400 ms Connect 握手耗时与 1–3 秒首包属于物理与隧道架构的正常现象，**无法靠换 CF IP 或叠分流规则做到晚高峰全天候 `<100 ms` 秒开**。
- **未来的真正升级路径**：若确实需要全天候 `<100 ms` 秒开交互体验，唯一正确的改法是**物理底层解耦**——将小流量高交互业务（Discord、X/Twitter、AI）迁至独立直连优化线路（或将自有云主机换用未被屏蔽的直连 IP 并部署 Hysteria2 / VLESS-Reality），YouTube 与大流量下载继续留在免费 `CF-MEDIA`。

---

## 6. 安全脱敏与发布检查清单

- **严格脱敏（公开仓库）**：严禁将 `.work/`（含 `.work/dns-switch.json` 的 `entry_domain`、`zone_id`、`record_id`、`api_token`）内的任何私密域名、个人 VPS IP、`PROXYIP` 地址、UUID、密码、账号 ID、邮箱或 `SUB_TOKEN` 写入仓库文件、测试快照、提交日志或终端回显；严禁提交 `.work/`、`clients/*.local.yaml`、`clients/*.png`、`worker/.dev.vars`。
- **Cloudflare Cron 语法约束**：Worker `wrangler.jsonc` 与 `worker/src/dns-switch.ts` 中周几表达式须使用 `MON-FRI` / `SAT,SUN`（Cloudflare Cron 不支持 `6,0`）。
- **改动必跑验证**：
  ```bash
  python3 scripts/generate_local_config.py
  python3 -m unittest discover -s tests -v
  cd worker && npm run types && npm run typecheck && npm test && npm run dry-run
  ```
- **发布同步要求**：
  - Worker 在运行期实时读取 GitHub `main` 分支的 `ip.txt` 与 `clients/clash.yaml`，修改规则或入口后必须 `git push` 才会对线上订阅生效；
  - 修改 `worker/src/` 后需重新部署 Worker；若通过 Cloudflare API 直接上传脚本，**必须在 `metadata` 中显式保留 `keep_bindings: ["secret_text"]`**，防止覆盖丢失已托管的 Encrypted Secrets。
