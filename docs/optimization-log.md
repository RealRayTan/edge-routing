# 节点与分流优化记录（Optimization Log）

本文件按**时间倒序**记录自 2026-10 以来的架构调整、实测数据、回撤复盘与后续规划，与常驻维护约定 [AGENTS.md](../AGENTS.md) 解耦。

> **脱敏约束**：仅记录公开 Cloudflare Anycast / WARP IP、通用协议结论与脱敏指标，不写入任何 `.work/` 私有域名、个人 VPS IP、`PROXYIP`、私钥、Zone/Record/Account ID、Token 或账号邮箱。

---

## 阶段 8（2026-12-28）：GCP 节点原地换 IP 切直连 `VLESS-Reality 443`，并清理废弃灰云 DNS Cron

- **关键提交**：`b28bd7f`、`ec8f0c2`
- **背景与排查**：
  - 评估 `tsubasa + yamabiko` 后确认其不兼容现有客户端（Windows `Concord`、macOS/iOS `Shadowrocket`、LG 电视）且 FEC 冗余开销不适合 GCP 计费模型。
  - 按物理网卡三步排障对 `AI-专线` 实测：经 `WARP-AWG -> GCP-AI-SS` 访问 `google.com/generate_204` 首包 TTFB 均值 `2014 ms`（`generativelanguage.googleapis.com` `1993 ms`），比 `WARP-AWG` 直出（`1310 ms`）高约 700 ms；物理网卡 `en0` 直测原 GCP 临时 IP 的 ICMP / 8443 / 443 / 22 全部超时，但 GCP VPC 防火墙均对 `0.0.0.0/0` 放行，确认原临时外网 IP 已被阻断（此前开放了裸 Shadowsocks 8443）。
  - 核算费用：`us-west1-a` `e2-micro` + `10 GB pd-standard` + `STANDARD` 网络层（每月 200 GiB 免费出站）在 Always Free 范围内，月度计费仅外部 IPv4（约 USD 3.65/月）且由赠金抵扣，原地停机重启即可轮换新临时 IP。
- **改动内容**：
  - **GCP 侧加固与换 IP**：禁用旧 SS 入站防火墙规则（`--disabled`），Stop → Start 实例获取新临时 IP；`en0` 实测 25 包 ICMP 0.0% 丢包（均值 `220.5 ms`，最低 `202.6 ms`）。
  - **切换直连 `VLESS-Reality 443`**：在 GCP 端 `sing-box 1.14.6`（已启用 `bbr + fq`）中移除 8443 Shadowsocks 入站，仅保留 TCP 443 `VLESS-Reality`（`xtls-rprx-vision`，伪装 `www.microsoft.com:443`）并轮换 UUID、x25519 密钥对与 `short_id`；在 `route.rules` 增加 `reject` `169.254.169.254/32` 与 `metadata.google.internal`，防止客户端误访 GCE Metadata（此前曾导致本机 `gcloud` 误判运行环境）。
  - **全端同步**：更新 `.work/ai-node.json` 为直连 `GCP-AI`（`type: "vless"`，移除 `dialer_proxy`），更新 `clients/shadowrocket.conf` 与 Worker Secrets；Windows 与小火箭直接订阅 `/clash` 与 `/shadowrocket` 即可使用，不再需要手动配置链式代理。
  - **清理历史残留（保留 `CF-MEDIA`）**：因商业 Wi-Fi 偶发封禁非 53 UDP，保留 `CF-MEDIA` 作为 LG 电视与禁 UDP 网络的 TCP 443 备选；移除自阶段 5 以来在单行 `ip.txt` 下未实际发挥作用的灰云 DNS 切换与定时任务（删除 `worker/src/dns-switch.ts`、清空 `triggers.crons`、移除 `/switch` 路由与 `DNS_SWITCH_JSON` Secret，`CF-MEDIA` 改为直连 `104.16.39.201:443`），并清理本地废弃文件（`.work/ai-node-ss.json`、`.work/dns-switch.json`、`clients/gcp-ai-ss.png`）。
- **实测对比（`en0` 物理直连 `GCP-AI` vs 迁移前链式 `WARP-AWG -> GCP-AI-SS`）**：

  | 指标 | 迁移前（链式 `GCP-AI-SS`） | 迁移后（直连 `GCP-AI`） | 变化 |
  |---|---:|---:|---:|
  | `google.com/generate_204` TLS 完成均值 | `1163 ms` | `758 ms` | `-35%` |
  | `google.com/generate_204` 首包 TTFB 均值 | `2014 ms`（`1895–2146 ms`） | `964 ms`（`924–1023 ms`） | `-52%` |
  | `generativelanguage.googleapis.com` 首包 TTFB 均值 | `1993 ms`（`1763–2266 ms`） | `952 ms`（`859–1029 ms`） | `-52%` |
  | `chatgpt.com/cdn-cgi/trace` 出口核验 | 旧 GCP IP (`SEA/US`) | 新 GCP IP (`SEA/US`, `warp=off`) | 独立出口 |
  | GCE Metadata 透传 | 未阻断 | 已 `reject`（0 字节返回） | 已防护 |

---

## 阶段 7（2026-12-25 ~ 2026-12-26）：客户端轻量化（Windows Concord 与 LG 电视内置 Mihomo）

- **关键提交**：`4a45e19`、`d8208f7`、`18f5076`、`6c3b7e0`
- **背景与选型**：
  - 原 Windows 客户端 `Murge`（`mihomo` + WebView2 + `node.exe` + `tun-service`）常驻 5 个进程、内存占用 `316.4 MB`，开机开销较大。
  - 对比 `sing-box`（原版不含 `AmneziaWG`）、纯 `mihomo` 服务（内核仍约 200 MB）与 Rust 内核 [Concord](https://github.com/concord-net/concord) 后，选定 Concord：直接复用 `/<TOKEN>/clash` 配置与 `WARP-AWG`（`concord -t` 校验 `{"warnings":[]}`），自带 TUN 与 Clash REST API。
- **改动内容**：
  - **Windows 端（12-25）**：新增 [clients/windows-concord/](../clients/windows-concord/README.md)（不含密钥）：
    - `concord-service.ps1`：以 `NT AUTHORITY\SYSTEM` 开机计划任务运行 `concord.exe`；
    - `update-sub.ps1`：拉取 `/<TOKEN>/clash`，拼接本地 TUN 与 `zashboard` 覆盖项，经 `concord -t` 校验通过后原子替换并热重载；
    - `tray/`（`concord-tray.exe`，单文件 `555 KB`）：Rust Win32 托盘，支持 `PerMonitorV2` 高分屏 DPI 感知，左键打开本地 `zashboard`（`127.0.0.1:9090/ui/`），右键切换分组节点、更新订阅及启停服务。
    - 卸载 `Murge` 与 `ProxyDesktopTun` 服务，移除 Worker 中未使用的 `/singbox` 501 占位路由。
  - **LG 电视端（12-26）**：新增精简规则模板 `clients/tv-clash.yaml`（单组 `TV-PROXY`：`WARP-AWG` 主用 / `CF-MEDIA` 备选，仅挂载 `cncidr` 规则集），扩展 `generate_local_config.py --tv` 生成 `clients/tv.local.yaml` 供内置 64 位 Mihomo 推送重载。
- **Windows 实测对比（Windows 11，同配置 `WARP-AWG` + `GCP-AI-SS`）**：

  | 方案 | 常驻进程数 | 常驻内存（WorkingSet） | 进程明细 |
  |---|---:|---:|---|
  | 迁移前（`Murge`） | 5 | `316.4 MB` | `murge` 37.5 MB + `WebView2` 37.8 MB + `node` 20.3 MB + `tun-service` 20.7 MB + `mihomo` 200.1 MB |
  | 迁移后（`Concord` + Rust 托盘） | 2 | `~45 MB`（面板读数约 `28–30 MiB`） | `concord.exe` ~30 MB + `concord-tray.exe` ~15 MB（Private `2.5 MB`），无 WebView2 / Node |

  - 连通性复测：YouTube 204（`WARP-AWG`）`0.93 s`、Google 204（`AI-专线`）`1.30 s`、Baidu（`DIRECT`）`79 ms`。

---

## 阶段 6（2026-12-21 ~ 2026-12-22）：引入 WARP 原生通道（`WARP-AWG`）与规则精简

- **关键提交**：`f59286e`、`712604b`、`5191358`、`23232a9`、`8c91b6d`、`62fc1a8`、`1af7973`、`3a6ea7d`
- **背景与动因**：
  - 2026-12-15（`f59286e`）因 EdgeTunnel 公共 `PROXYIP` 引发 SSL 证书不匹配，MediaStack 索引器被迫改走 `AI-专线`；旧通道经过 CF Pages（TCP + TLS + WS + 二次出站），日常连通延迟常在 `400+ ms`。
  - 评估并排除了 3 种免费方案（`bot-hosting.net` 需频繁续期的共享 IP 容器、`VPN Gate` 公共节点的隐私与掉线风险、纯 IPv6 裸 WireGuard 需绕欧美共享 NAT64），改为引入直连 Cloudflare WARP 网关的 `AmneziaWG`（混淆 UDP）与 `MASQUE H2`（TCP 443）实验节点，并纳入现有单 Worker 订阅体系（避免多节点频繁 `url-test` 切换）。
- **改动内容**：
  - 扩展 `worker/` 与 `scripts/generate_local_config.py`，新增 `MEDIA_NODES_JSON`（`.work/media-nodes.json`）及 `wireguard`（含 `amnezia-wg-option`、节点级 `remote-dns-resolve` / DNS64）与 `masque` 渲染。
  - 新增零依赖脚本 `scripts/setup_warp_and_route64.py`，用于注册免费 WARP 凭证、物理网卡 `en0` 探测低丢包端点及导入 Route64 `.conf`。
  - 全端开启 `ipv6 = true`，调整 `/shadowrocket?nodes=cf` 下发 `CF-MEDIA` + `MEDIA_NODES_JSON`（排除 `AI_NODES_JSON`）以保护当时本地手动链式节点。
  - **MASQUE SNI 排障（`23232a9`）**：默认 SNI `consumer-masque.cloudflareclient.com` 在 TCP 443 会触发 RST 与约 90s 阻断；换用 `www.temu.com` 及端点 `162.159.198.88:443` 后握手恢复（181 ms）。
  - **修复 Gemini `(1060)` 与规则精简（`8c91b6d`、`62fc1a8`）**：定位 Gemini 次轮报 `(1060)` 原因为 `accounts.google.com/RotateCookies` 与 `*.clients6.google.com` 落入 `日常流媒体` 导致双出口会话分裂。在 `clash.yaml` 与 `shadowrocket.conf` 删除 67 行手工补丁，统一改为：YouTube / Drive / Photos / Discord 附件走 `日常流媒体`，其余 Google 生态与社区自动更新 AI 规则集（MetaCubeX `category-ai-!cn.yaml` / `AI.txt`）走 `AI-专线`。
- **白天实测（2026-12-21 15:25，macOS Shadowrocket 连通性测试）**：

  | 节点 | 协议与通道 | 实测端点（`en0` 0.0% 丢包） | 连通耗时 | 相对旧主干 |
  |---|---|---|---|---|
  | `WARP-AWG` | AmneziaWG 混淆 UDP（WARP） | `162.159.195.1:2408` | `173 ms` | `-60%` |
  | `WARP-MASQUE-H2` | MASQUE HTTP/2 TCP 443（SNI `www.temu.com`） | `162.159.198.88:443` | `248 ms` | `-43%` |
  | `CF-MEDIA`（旧主干） | VLESS-WS-TLS（EdgeTunnel Pages） | `104.16.39.201:443` | `438 ms` | 基线 |

- **晚高峰复测与收敛（2026-12-21 22:00 ~ 12-22）**：
  - 22:00 晚高峰实测 `WARP-AWG` 下载峰值约 `18 MB/s`（~144 Mbps），Discord 图片与聊天正常加载（同时段 `CF-MEDIA` 测速超时、`YouTube 204` `2360 ms`）。
  - `WARP-MASQUE-H2` 在小火箭中虽连通测试通过，但内层无法正常访问 YouTube/Spotify，遂移除该节点。
  - 将 `WARP-AWG` 设为 `日常流媒体` 默认首位，移除独立 `Discord` 分组收敛为 2 分组（仅保留 1 条 Discord GCS 附件规则归入 `日常流媒体`）。
  - 12-22 将当时链式 `GCP-AI-SS` 的前置代理从 `CF-MEDIA` 切至 `WARP-AWG`（已于阶段 8 改为直连），并定位修复 Mihomo `v1.19.30` 下 `amnezia-wg-option` 携带 `i1` 导致 `read: connection refused` 握手超时的问题（Clash 渲染层移除 `i1`，仅保留 `jc/jmin/jmax`；Shadowrocket 保持不变）。

---

## 阶段 5（2026-12-08 ~ 2026-12-09）：规则修复、灰云 DNS 切换实验与全时段实测

- **关键提交**：`dc4fe8b`、`088972f`
- **改动内容**：
  - 补齐 `clients/clash.yaml` 中 `RULE-SET,cncidr,DIRECT` 缺失的 `,no-resolve`，客户端 DNS 解析耗时降至 3–5 ms。
  - 在 `clients/shadowrocket.conf` 的 `AI.txt` 之前补齐核心 AI 域名，移除多行 `ip.txt` 自动注入 `CF-FALLBACK` 的逻辑。
  - 上线 Worker Cron + 灰云 DNS-Only（`TTL = 60s`）+ `/switch` 自动切换逻辑（因后续 `ip.txt` 保持单行未启用多入口切换，已于阶段 8 移除）。
- **物理网卡 `en0` 实测发现**：
  1. **本地宽带路由**：扫描 155 个公开 CF 网段，本地宽带对 CF Anycast 仅路由至 `HKG` 与美西（`LAX` / `SEA` / `SJC`），无日本、新加坡、韩国直达路由。
  2. **美西晚高峰（20:47–20:48）交叉复测**：`LAX` 网段共享同一跨境出口，丢包率在 2.5%–12.5% 之间同步波动，互换美西 IP 差异不大：

     | 入口 IP | 机房 | 第 1 轮（20:47）丢包 / RTT | 第 2 轮（20:48）丢包 / RTT |
     |---|---|---|---|
     | `104.16.39.201`（当前） | LAX | 12.5% / 190 ms | 2.5% / 192 ms |
     | `104.25.160.1` | LAX | 2.5% / 190 ms | 12.5% / 193 ms |
     | `104.18.210.1` | LAX | 7.5% / 195 ms | 12.5% / 199 ms |
     | `172.67.64.1` | SEA | 15.0% / 198 ms | — |
     | `172.64.154.1` | HKG | 12.5% / 125 ms | — |

  3. **白天（13:56）端到端 `sing-box` TTFB 对比（低 ICMP 延迟不代表端到端更快）**：
     白天香港节点 ICMP 0.0% 丢包（123–150 ms），但经 EdgeTunnel 访问北美源站仍比 `104.16.39.201`（LAX）慢 0.5–2 秒，因此 `ip.txt` 保持单行 `104.16.39.201:443#CF-MEDIA`：

     | 入口 IP | 机房 | 物理 Ping (30 包) | YouTube 204 | YouTube 首页 | X 首页 | Discord |
     |---|---|---|---|---|---|---|
     | `104.16.39.201`（当前） | LAX | 3.3% / 206 ms | `1079 ms` | `2182 ms` | `2422 ms` | `1218 ms` |
     | `172.64.158.1` | HKG | 0.0% / 147 ms | `1539 ms` | `2701 ms` | `2490 ms` | `1916 ms` |
     | `172.64.147.1` | HKG | 0.0% / 139 ms | `2322 ms` | `2844 ms` | `2196 ms` | `2515 ms` |
     | `172.64.154.1` | HKG | 0.0% / 123 ms | `2013 ms` | `2702 ms` | `4566 ms` | `3888 ms` |
     | `104.16.250.1` | HKG | 0.0% / 150 ms | `2657 ms` | `3168 ms` | `3592 ms` | `2763 ms` |

---

## 阶段 4（2026-12-07 ~ 2026-12-08）：Worker 统一订阅服务与嵌套结构回撤

- **关键提交**：`b5cab47`、`2f43392`、`c1d0245`、`91883d1`
- **要点**：
  - 上线私有 Cloudflare Worker 订阅服务（`edge-routing-sub`），负责拉取 `main` 规则、拼装配置、Token 鉴权与 `/health` 状态检查。
  - 曾尝试 `CF-FALLBACK` 多入口嵌套并将 X/Twitter 与 Discord 默认路由至链式 `GCP-AI-SS`，实测出现 TCP-over-TCP 抖动与切换频繁；在 `c1d0245` 回撤至扁平分组与 `104.16.39.201`，并建立 [AGENTS.md](../AGENTS.md)。

---

## 阶段 3（2026-12-02 ~ 2026-12-03）：规则调整与停用海外自动扫 IP

- **关键提交**：`7a6e4c2`、`e7f2322`、`1df5e70`、`68b1ff9`、`b1ba743`、`f3425ab`
- **要点**：
  - 阶段性关闭 Shadowrocket 全局 IPv6（阶段 6 启用 WARP 后重新开启）；移除大体积第三方广告规则。
  - 将 QUIC（UDP 443）阻断收敛到 YouTube（`googlevideo.com` / `youtube.com`）与 X/Twitter（`x.com` / `twitter.com` / `twimg.com`），避免影响 Discord。
  - 修正 `generate_local_config.py` 原样透传 `transport.path`（保留 `/proxyip=...`），解决 CF 托管站超时。
  - 停用无法反映国内晚高峰丢包的 GitHub Actions 海外扫 IP 任务，改为端到端校验脚本 [verify_chain.py](../scripts/verify_chain.py)。

---

## 阶段 2（2026-12-01）：AI 专线迁移至链式 `GCP-AI-SS`

- **关键提交**：`c7c991`、`4169498`、`db54816`、`a96d063`、`b9460df`
- **要点**：
  - 为规避前置 `CF-MEDIA` 嵌套 VLESS-Reality 的握手抖动，将 `AI-专线` 落地临时调整为 Shadowsocks（`GCP-AI-SS` + `dialer-proxy: CF-MEDIA`），并补齐 Google AI 与认证域名（后于阶段 8 改回直连 `VLESS-Reality 443`）。
  - 第二次测试香港入口（`104.25.240.67`），因晚高峰丢包退回美西。

---

## 阶段 1（2026-10-24 ~ 2026-10-31）：双轨分流与 Steam 下载直连

- **关键提交**：`23348cc`、`edfa798`、`bbd61cd`、`b024543`、`30a8b6e`、`aa9b3ab`、`f6ecd6c`
- **要点**：
  - 完成 `日常流媒体`（免费 CF Anycast）与 `AI-专线` 双轨分离。
  - 首次测试香港入口（`104.19.42.1`）后当日切回美西 `104.16.39.201`。
  - 实现本地配置生成器 `scripts/generate_local_config.py` 与 Steam 下载 CDN 直连 / 商店社区代理分流。

---

## 后续规划（Backlog）

- **直连 `GCP-AI` 晚高峰观察**：继续观察晚高峰（20:00–23:00）丢包与延迟；若晚高峰 TCP 丢包偏高，再考虑在 Worker 与本地生成器中补充 `Hysteria2` 渲染支持。
- **`WARP-AWG` 端点维护**：日常主用 `WARP-AWG`，保留 `CF-MEDIA` 应对 LG 电视兼容及禁 UDP 的公共 Wi-Fi；若当前 WARP 端点晚高峰波动增大，可通过 `setup_warp_and_route64.py --probe-warp --interface en0` 复测切换（12-28 实测 `162.159.195.1:4500` 等端点表现较稳定）。
- **`AI-专线` 长期替代（GCP 赠金到期后）**：免费共享出口仍存在风控或稳定性问题，不适合长期承载主力 AI 账号；赠金结束后可切换至带月流量包的低价独立 IPv4 VPS（约 USD 10–20/年美西普通线路，或 USD 35–50/年优化线路），继续复用当前 `sing-box` `VLESS-Reality` 直连配置，仅需更新 `.work/ai-node.json` 并同步 Worker Secrets。
