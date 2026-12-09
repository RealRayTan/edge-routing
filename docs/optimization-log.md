# 节点与分流优化记录（Optimization Log）

本文件按**时间倒序**记录本仓库自 2026-10 以来的架构演进、实测基准、回撤复盘与后续升级方向，与 [AGENTS.md](../AGENTS.md)（常驻硬性护栏）解耦，便于持续追加新实验记录而不膨胀核心规则。

> **脱敏约束**：本日志仅记录公开 Cloudflare Anycast IP、通用协议结论与脱敏指标，严禁写入任何 `.work/` 私有域名、个人 VPS IP、`PROXYIP`、Zone/Record/Account ID、Token 或账号邮箱。

---

## 阶段 5（2026-12-08 ~ 2026-12-09）：规则暗坑修复、灰云动态 DNS 底座与全时段端到端实测

- **关键提交**：`dc4fe8b`、`088972f`
- **落地改动**：
  - 修复 `clients/clash.yaml` 中 `RULE-SET,cncidr,DIRECT` 缺失 `,no-resolve` 的暗坑，实测客户端 DNS 解析耗时压低至 3–5 ms。
  - 在 `clients/shadowrocket.conf` 第三方 `AI.txt` 之前补齐与 Clash 对齐的核心 AI 置顶域名（Antigravity、Claude、ChatGPT、Cursor、Grok 等）。
  - 彻底移除多行 `ip.txt` 自动注入 `CF-FALLBACK` 的逻辑，保持极简 3 分组与 `GCP-AI-SS` 链式绑定 `CF-MEDIA`。
  - 上线 **Worker Cron + 灰云 DNS-Only（`TTL = 60s`, `proxied: false`）+ `/<SUB_TOKEN>/switch?mode=fast|stable`** 全自动无感切换底座；修正 Cloudflare Cron 周几语法为 `MON-FRI` / `SAT,SUN`（不支持 `6,0`）。
- **核心实测发现（物理网卡 `en0` 直测）**：
  1. **运营商路由拓扑**：扫描 155 个公开 CF 网段，本地宽带对 CF Anycast 仅路由至 `HKG` 与美西（`LAX` / `SEA` / `SJC`），无日本 `NRT`、新加坡 `SIN`、韩国 `ICN` 直达路由。
  2. **美西晚高峰（20:47–20:48）两轮交叉复测**：整个 `LAX` 网段晚高峰共享同一跨境出口，丢包率在 2.5%–12.5% 之间同步波动，互换美西 IP 无实质收益：

     | 入口 IP | 机房 | 第 1 轮（20:47）丢包 / RTT | 第 2 轮（20:48）丢包 / RTT |
     |---|---|---|---|
     | `104.16.39.201`（当前） | LAX | 12.5% / 190 ms | 2.5% / 192 ms |
     | `104.25.160.1` | LAX | 2.5% / 190 ms | 12.5% / 193 ms |
     | `104.18.210.1` | LAX | 7.5% / 195 ms | 12.5% / 199 ms |
     | `172.67.64.1` | SEA | 15.0% / 198 ms | — |
     | `172.64.154.1` | HKG | 12.5% / 125 ms | — |

  3. **白天（13:56）端到端 `sing-box` TTFB 对比（破除“低 ping 陷阱”）**：
     即便白天香港节点达到 0.0% 丢包且 ICMP ping 仅 123–150 ms，经 EdgeTunnel 出站访问北美源站（YouTube / X / Discord）仍比紧邻北美源站的 `104.16.39.201`（LAX）慢 **0.5–2 秒**；因此 `ip.txt` 保持单行 `104.16.39.201:443#CF-MEDIA`，不强行写入更慢的 `#CF-FAST`：

     | 入口 IP | 机房 | 物理 Ping (30 包) | YouTube 204 | YouTube 首页 | X 首页 | Discord |
     |---|---|---|---|---|---|---|
     | **`104.16.39.201`（当前）** | **LAX** | 3.3% / 206 ms | **1079 ms** | **2182 ms** | **2422 ms** | **1218 ms** |
     | `172.64.158.1` | HKG | 0.0% / 147 ms | 1539 ms | 2701 ms | 2490 ms | 1916 ms |
     | `172.64.147.1` | HKG | 0.0% / 139 ms | 2322 ms | 2844 ms | 2196 ms | 2515 ms |
     | `172.64.154.1` | HKG | 0.0% / 123 ms | 2013 ms | 2702 ms | 4566 ms | 3888 ms |
     | `104.16.250.1` | HKG | 0.0% / 150 ms | 2657 ms | 3168 ms | 3592 ms | 2763 ms |

---

## 阶段 4（2026-12-07 ~ 2026-12-08）：Worker 统一订阅中心与过度设计回撤

- **关键提交**：`b5cab47`、`2f43392`、`c1d0245`、`91883d1`
- **演进与复盘**：
  - 上线私有 Cloudflare Worker 统一订阅中心（`edge-routing-sub`），实现 GitHub `main` 实时规则拼装、Token 鉴权与 `/health` 脱敏自检。
  - 曾尝试多入口 `CF-FALLBACK` 嵌套并将 X/Twitter 与 Discord 默认压入链式 `GCP-AI-SS`，实测触发双重 TCP-over-TCP 叠加抖动与连接横跳；随后在 `c1d0245` 果断回撤至极简 3 分组与 `104.16.39.201`，并沉淀首版 [AGENTS.md](../AGENTS.md)。

---

## 阶段 3（2026-12-02 ~ 2026-12-03）：协议精准调优与停用海外自动扫 IP

- **关键提交**：`7a6e4c2`、`e7f2322`、`1df5e70`、`68b1ff9`、`b1ba743`、`f3425ab`
- **核心动作**：
  - 关闭 Shadowrocket 全局 IPv6 以消除双栈探测拖慢；移除第三方大体积广告规则减少误杀与解析负担。
  - 将 QUIC（UDP 443）阻断精准收敛到 YouTube（`googlevideo.com` / `youtube.com`）与 X/Twitter（`x.com` / `twitter.com` / `twimg.com`），避免误伤 Discord。
  - 独立 `Discord` 分组并修正 `generate_local_config.py` 透传 `transport.path`（保留 `/proxyip=...`），解决 CF 托管站超时。
  - 移除无法观测国内晚高峰丢包的 GitHub Actions 海外扫 IP 流水线，收敛为端到端 [verify_chain.py](../scripts/verify_chain.py)。

---

## 阶段 2（2026-12-01）：AI 专线迁移至链式 `GCP-AI-SS`

- **关键提交**：`c7c991`、`4169498`、`db54816`、`a96d063`、`b9460df`
- **核心动作**：
  - 为解决前置 `CF-MEDIA` 上嵌套 VLESS-Reality 握手抖动，将 `AI-专线` 落地改为轻量化 Shadowsocks（`GCP-AI-SS` + `dialer-proxy: CF-MEDIA`），并补齐 Google AI / 会话认证域名。
  - 第二次试水香港入口（`104.25.240.67`），后因晚高峰跨境丢包回退美西。

---

## 阶段 1（2026-10-24 ~ 2026-10-31）：双轨解耦与 Steam 千兆直连

- **关键提交**：`23348cc`、`edfa798`、`bbd61cd`、`b024543`、`30a8b6e`、`aa9b3ab`、`f6ecd6c`
- **核心动作**：
  - 完成 `日常流媒体`（免费 CF Anycast）与 `AI-专线`（隔离风控）双轨分离。
  - 首次试水香港入口（`104.19.42.1`）后当日切回稳定美西 `104.16.39.201`。
  - 落地本地配置生成器 `scripts/generate_local_config.py` 与 Steam 下载 CDN 直连 / 社区商店代理分流。

---

## 后续真正升级路径（Backlog / ADR）

- **Hysteria2（HY2）适用性评估（2026-12-08）**：
  - **为什么不能用于 `CF-MEDIA`**：EdgeTunnel 运行于 Cloudflare Pages/Workers，仅支持 HTTP/WebSocket (TCP) 入站，不支持监听 UDP/QUIC 端口。
  - **为什么不建议跑在当前 `GCP-AI-SS`**：当前 GCP 通过 `CF-MEDIA` 链式落地无法直通 UDP；且 GCP 出站按 GB 计费昂贵，叠加 HY2 Brutal 丢包冗余发包不适合视频/图文流。
  - **未来根治方案**：若需全天候（含晚高峰）YouTube / X / Discord `<0.5s` 秒开交互，唯一有效路径是新增一台**自带月流量包的亚太直连优化线路 VPS**，部署 `sing-box` 双入站（`Hysteria2` 主用 + `VLESS-Reality` 防 UDP QoS 兜底），大流量下载与电视端继续留在免费 `CF-MEDIA`。
