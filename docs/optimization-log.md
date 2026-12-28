# 节点与分流优化记录（Optimization Log）

本文件按**时间倒序**记录本仓库自 2026-10 以来的架构演进、实测基准、回撤复盘与后续升级方向，与 [AGENTS.md](../AGENTS.md)（常驻硬性护栏）解耦，便于持续追加新实验记录而不膨胀核心规则。

> **脱敏约束**：本日志仅记录公开 Cloudflare Anycast / WARP IP、通用协议结论与脱敏指标，严禁写入任何 `.work/` 私有域名、个人 VPS IP、`PROXYIP`、私钥、Zone/Record/Account ID、Token 或账号邮箱。

---

## 阶段 8（2026-12-28）：GCP 节点原地轮换新 IP，由链式 `GCP-AI-SS` 升级为直连 `VLESS-Reality 443`（`GCP-AI`）

- **背景与诊断**：
  - 评估 `tsubasa + yamabiko` 方案后确认其不兼容现有全平台（Windows `Concord` / Mac & iOS `Shadowrocket` / LG 电视）且 FEC 冗余流量不适合 GCP 计费模型；随即按物理网卡三步排障对 `AI-专线` 做了端到端体检：
    - 晚高峰前段（19:17）经 `WARP-AWG -> GCP-AI-SS` 访问 `google.com/generate_204` 首包 TTFB 高达 **2014 ms**（`generativelanguage.googleapis.com` **1993 ms**），比 `WARP-AWG` 直出（`1310 ms`）多耗时 ~700 ms；
    - 物理网卡 `en0` 直测原 GCP 临时 IP 的 ICMP / SS 端口 / 443 / 22 全部 100% 超时，同时检查 GCP VPC 防火墙确认以上端口均对 `0.0.0.0/0` 放行，坐实原临时外网 IP 已被国内方向封锁（此前开放了裸 Shadowsocks 8443 端口）。
  - 核算成本：现有 `us-west1-a` `e2-micro` + `10 GB pd-standard` + `STANDARD` 网络层（每月前 200 GiB 免费出站）命中 GCP Always Free，月度实际扣费仅外部 IPv4（~US\$3.65/月）且可由赠金 100% 抵扣；无需跨区换机，原地停机重启即可零成本轮换新临时 IP。
- **落地改动**：
  - **GCP 防火墙与服务端加固**：先禁用旧 SS 端口入站防火墙规则（`--disabled`），再 Stop → Start `us-west1-a` 实例换取新临时外网 IP；物理网卡 `en0` 实测新 IP 25 包 ICMP **0.0% 丢包**（均值 `220.5 ms`，最低 `202.6 ms`）。
  - **切换纯直连 `VLESS-Reality 443`**：在 GCP 端 `sing-box 1.14.6`（内核已启用 `bbr + fq`）中彻底移除旧 `8443` Shadowsocks 入站，仅保留 TCP 443 `VLESS-Reality`（`xtls-rprx-vision`，伪装 `www.microsoft.com:443`），轮换全新 UUID、x25519 密钥对与 `short_id`；同步在 `sing-box` 路由层新增规则 `reject` `169.254.169.254/32` 与 `metadata.google.internal`，杜绝客户端通过代理误触发 GCE Metadata（曾导致本机 `gcloud` 误判处于 GCE 环境）。
  - **全平台同步**：更新 `.work/ai-node.json` 为直连 `GCP-AI`（`type: "vless"`，移除 `dialer_proxy`），更新 `clients/shadowrocket.conf` `AI-专线` 槽位为 `GCP-AI` 并同步 Worker Secrets；全平台（Windows `Concord`、Mac/iOS `Shadowrocket`）无需再手动配置链式代理，小火箭直接订阅 `/shadowrocket` 即可全量下发。
  - **历史包袱清理（保留 `CF-MEDIA` 做 TCP 443 冷备）**：鉴于商业 Wi-Fi 偶发封禁全部非 53 UDP，继续保留零成本 `CF-MEDIA` 作为 LG 电视与禁 UDP 网络的 TCP 443 备胎，但彻底移除自阶段 5 以来在单行 `ip.txt` 下持续空跑的灰云 DNS 切换与 Cron 子系统（删除 `worker/src/dns-switch.ts`、`triggers.crons`、`/switch` 端点与线上 `DNS_SWITCH_JSON` Secret，让 `CF-MEDIA` 直连 `104.16.39.201:443` 省一次 DNS 查询与一枚 DNS Edit Token）；同步清理本地废弃残留文件（`.work/ai-node-ss.json`、`.work/dns-switch.json`、`clients/gcp-ai-ss.png`）。
- **实测对比（`en0` 物理直连实测 `GCP-AI` vs 迁移前链式 `WARP-AWG -> GCP-AI-SS`）**：

  | 指标 | 迁移前（`WARP-AWG -> GCP-AI-SS` 链式） | **迁移后（`GCP-AI` 直连 `VLESS-Reality 443`）** | 变化 |
  |---|---:|---:|---:|
  | `google.com/generate_204` TLS 完成均值 | `1163 ms` | **`758 ms`** | **-35%** |
  | `google.com/generate_204` 首包 TTFB 均值 | `2014 ms`（`1895–2146 ms`） | **`964 ms`**（`924–1023 ms`） | **-52%** |
  | `generativelanguage.googleapis.com` 首包 TTFB 均值 | `1993 ms`（`1763–2266 ms`） | **`952 ms`**（`859–1029 ms`） | **-52%** |
  | `chatgpt.com/cdn-cgi/trace` 出口核验 | 命中旧 GCP IP (`SEA/US`) | **命中新 GCP IP (`SEA/US`, `warp=off`)** | 保持独立纯净 |
  | GCE Metadata 透传防护 | 未阻断 | **已 `reject`（0 字节泄露）** | 加固完成 |

---

## 阶段 7（2026-12-25）：Windows 端去 Electron 化，迁移至无头 Rust 内核 `Concord` + 纯 Rust 4K 托盘

- **关键提交**：`4a45e19`
- **背景与动因**：
  - 原 Windows 客户端 `Murge`（内置 `mihomo` + WebView2 UI + Sub-Store `node.exe` + `tun-service`）实测常驻 **5 个进程、316.4 MB 内存**，且在系统开机审计中带来显著的 WebView2 启动拖尾。
  - 评估了 `sing-box`（官方原版拒绝合入 `AmneziaWG`，需维护额外渲染器与非官方分支）、纯 `mihomo` 服务（零改动但内核仍占 ~200 MB）与 Rust 代理内核 **[Concord](https://github.com/concord-net/concord)** 后，选定 **Concord**：原生直接消费现有 `/<TOKEN>/clash` YAML 与 `WARP-AWG`（`concord -t` 校验 `{"warnings":[]}`），无 GC、自带 Rust TUN 与 Clash REST API。
- **落地改动**：
  - 新增零密钥托管目录 [clients/windows-concord/](../clients/windows-concord/README.md)：
    - `concord-service.ps1`：以 `NT AUTHORITY\SYSTEM` 开机计划任务裸跑 `concord.exe`（零第三方服务壳，无 UAC 弹窗）；
    - `update-sub.ps1`：拉取 `/<TOKEN>/clash` → 自动拼接本地 `TUN` + `zashboard` 覆盖块 → `concord -t` 预检通过后原子替换并热重载；
    - `tray/`（`concord-tray.exe`，单文件 `555 KB`）：纯 Rust Win32 托盘，启用 `PerMonitorV2` 4K 高分屏 DPI 感知与 8×8 SDF 抗锯齿矢量图标（暖宣纸圆角底 + 陶土红 `C`），左键免密直开本地离线 `zashboard`（`127.0.0.1:9090/ui/`），右键直接切 `日常流媒体` / `AI-专线` 节点、更新订阅及启停服务。
  - 彻底卸载 `Murge` 并删除 `ProxyDesktopTun` 服务；移除 Worker 中未启用的 `/singbox` 501 占位并同步部署线上 `edge-routing-sub`（保留全部 Encrypted Secrets）；精简中英文 `README` 并补充脱敏界面截图。
- **实测对比（Windows 11，同配置 `WARP-AWG` + `GCP-AI-SS`）**：

  | 方案 | 常驻进程数 | 常驻内存（WorkingSet） | 内核/托盘细节 |
  |---|---:|---:|---|
  | 迁移前（`Murge`） | 5 进程 | 316.4 MB | `murge` 37.5 MB + `WebView2` 37.8 MB + `node` 20.3 MB + `tun-service` 20.7 MB + `mihomo` 200.1 MB |
  | **迁移后（`Concord` + Rust 托盘）** | **2 进程** | **~45 MB**（内核面板读数 `~28–30 MiB`） | `concord.exe` ~30 MB + `concord-tray.exe` ~15 MB（Private `2.5 MB`），0 WebView2 / 0 Node |

  - 连通性复测：YouTube 204（`WARP-AWG`）`0.93s`、Google 204（`AI-专线`）`1.30s`、Baidu（`DIRECT`）`79 ms`。

---

## 阶段 6（2026-12-21）：突破 EdgeTunnel 瓶颈，引入 WARP 原生通道（`WARP-AWG` + `WARP-MASQUE-H2`）

- **关键提交**：`f59286e`、`712604b`、`5191358`、`23232a9`、`8c91b6d`、`62fc1a8`
- **背景与动因**：
  - 2026-12-15（`f59286e`）因 EdgeTunnel 公共 `PROXYIP` 引发 SSL 证书不匹配，连 MediaStack `*Arr` 索引器都被迫绕行 `AI-专线`；同时旧架构走 CF Pages JS 运行时（TCP + TLS + WS Upgrade + 二次出站），日常连通延迟长期卡在 `400+ ms`。
  - 调研并排除了 3 个高坑免费替代方案（`bot-hosting.net` 4 天续期共享脏 IP 容器、`VPN Gate` 公共志愿者 OpenVPN/SSTP 隐私与掉线风险、裸 `WireGuard` 纯 IPv6 隧道需跨洋绕欧美共享 NAT64），吸收了 `AmneziaWG`（混淆 UDP）+ `MASQUE H2`（伪装 TCP 443 HTTP/2）直连 Cloudflare 官方 WARP 网关的思路，收编进现有的单 Worker 订阅体系（杜绝 100+ 节点 `url-test` 横跳）。
- **落地改动**：
  - 扩展 `worker/` 与 `scripts/generate_local_config.py`，新增 `MEDIA_NODES_JSON`（`.work/media-nodes.json`）及 `wireguard`（含 `amnezia-wg-option`、节点级 `remote-dns-resolve` / DNS64）与 `masque`（`h2` / `quic`）全平台渲染（同步适配 Murge Mihomo YAML 与 Shadowrocket 真机 `wg://` / `masque://` 编码）。
  - 新增零依赖脚本 `scripts/setup_warp_and_route64.py`，支持一键向官方 API 注册免费 WARP WireGuard + MASQUE 凭证、本机物理网卡 `en0` 探测最稳端点，以及后续导入 Route64 `.conf`。
  - 全线开启 `ipv6 = true`，同时调整 `/shadowrocket?nodes=cf` 下发 `CF-MEDIA` + `MEDIA_NODES_JSON`（排除 `AI_NODES_JSON`），保护小火箭本地手动链式绑定的 `GCP-AI-SS`。
  - **关键排障修复（`23232a9`）**：首版 `WARP-MASQUE-H2` 使用默认 SNI `consumer-masque.cloudflareclient.com` 时在 Shadowrocket 直接超时；通过物理网卡 `en0` 抓测定位到该域名在 TCP 443 会立即触发墙的 SNI RST 与 ~90s 临时封禁。将默认 SNI 换为 `www.temu.com` 并切换新端点 `162.159.198.88:443` 后，TLS 1.3 与 MASQUE mTLS 握手（181 ms）立刻打通。
  - **根治 Gemini `(1060)` 与零补丁规则重构（`8c91b6d`、`62fc1a8`）**：排查定位 Gemini 网页首轮正常、次轮报 `尚未在你所在的地区推出。(1060)` 系 `accounts.google.com/RotateCookies` 及 `*.clients6.google.com` 漏入 `日常流媒体` 引发双出口会话分裂；随后在 `clash.yaml` 与 `shadowrocket.conf` 中砍掉 67 行手写补丁，改为 **YouTube / Drive / Photos / Discord 附件留在免费高速通道，其余整包 Google 生态 + 社区自动更新 AI 规则集（MetaCubeX `category-ai-!cn.yaml` / `AI.txt`）统一走 `AI-专线`**，同步消除 WARP 下 Google 搜索弹盾。
- **实测结果（2026-12-21 15:25，MacBook Shadowrocket 同网络连通性测试）**：

  | 节点 | 协议与通道 | 精选端点（`en0` 0.0% 丢包） | 小火箭连通耗时 | 相对旧主干变化 |
  |---|---|---|---|---|
  | **`WARP-AWG`** | AmneziaWG 混淆 UDP（官方 WARP） | `162.159.195.1:2408` | **173 ms** | **-60%**（YouTube / X 秒开） |
  | **`WARP-MASQUE-H2`** | MASQUE HTTP/2 TCP 443（SNI `www.temu.com`） | `162.159.198.88:443` | **248 ms** | **-43%**（免疫 UDP QoS 备胎） |
  | `CF-MEDIA`（旧主干） | VLESS-WS-TLS（EdgeTunnel Pages） | `104.16.39.201:443` | 438 ms | 基线（保留给 LG 电视与兜底） |

- **晚高峰验证与极简收口（2026-12-21 22:00）**：
  - 22:00 晚高峰实测 `WARP-AWG`（`162.159.195.1:2408`）下载峰值达 **18 MB/s（~144 Mbps）**，Discord 聊天与图片秒加载（同时间旧 `CF-MEDIA` 测 `speed.cloudflare.com` 15 秒超时、`YouTube 204` 2360 ms）；
  - 实测发现 `WARP-MASQUE-H2` 在小火箭里外层连通有 248 ms 但内层无法正常打开 YouTube/Spotify，遂直接移除 `WARP-MASQUE-H2`；
  - 将 `WARP-AWG` 提升为 `日常流媒体` 默认首位，并因 `WARP-AWG` 不再受公共 `PROXYIP` 拥堵影响，**移除独立 `Discord` 分组收敛为极简 2 分组**（`日常流媒体` + `AI-专线`，仅保留 1 行 Discord GCS 附件归入 `日常流媒体` 避免消耗 AI 流量）。
- **`AI-专线` 前置链式升级（2026-12-22）**：
  - 将 `GCP-AI-SS` 的前置链式代理从旧 `CF-MEDIA`（TCP+WS+TLS，叠加内层 SS 存在 TCP-over-TCP 抖动与 EdgeTunnel 延迟）切换至 `WARP-AWG`（TCP-over-UDP 消除双重拥塞控制，同时保留独立 GCP 落地 IP 纯净度）：
    - 小火箭端本地 `GCP-AI-SS`「代理通过」实测改绑 `WARP-AWG` 通过；
    - Clash / Mihomo 端 `.work/ai-node.json` 将 `dialer_proxy` 设为纯 ASCII 节点名 `WARP-AWG`（原尝试设为中文策略组 `日常流媒体` 时 Windows 端更新报错，改为直指节点名 `WARP-AWG` 兼容所有客户端解析器；极端 UDP 异常时可在 `AI-专线` 手动切至 `日常流媒体 -> CF-MEDIA` 兜底）。
    - **根治 Mihomo `v1.19.30` 下 `WARP-AWG` 握手超时**：通过本机实跑 Mihomo `v1.19.30`（`interface-name: en0`）A/B 对比抓包，定位到 Mihomo 端 `amnezia-wg-option` 携带 `i1` 伪造 DNS 魔术包发往 `162.159.195.1:2408` 会触发 `read: connection refused` 导致握手 504 超时；在 Clash 渲染层（`render-clash.ts` / `generate_local_config.py`）移除 `i1`、仅保留 `jc/jmin/jmax` 垃圾包混淆后（Shadowrocket 端保持原样不动），Mihomo `v1.19.30` 下 `WARP-AWG` 与链式 `GCP-AI-SS` 均立刻握手成功并稳定连通。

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

- **流媒体/日常层（已于阶段 6 落地升级）**：
  - 已通过 `WARP-AWG`（混淆 UDP，173 ms）+ `WARP-MASQUE-H2`（TCP 443，248 ms）绕开 EdgeTunnel Serverless 与公共 `PROXYIP` 瓶颈；待晚高峰多日验证后决定是否精简为单 `WARP-AWG` + `CF-MEDIA`（LG 电视与兜底）。
- **`AI-专线` 长期替代路径（GCP 赠金到期后）**：
  - 免费共享出口（WARP、bot-hosting、VPN Gate、纯 IPv6 + 欧美共享 NAT64）均存在风控或稳定性硬伤，不适合长期承载主力 AI 账号；
  - **推荐长期方案**：新增一台自带月流量包的低价**独立 IPv4 VPS**（\$10–\$20/年美西普通线路，或 \$35–\$50/年亚太/美西三网优化线路），直连部署 `sing-box`（`VLESS-Reality` 主用 + 可选 `Hysteria2` 防丢包），彻底摆脱 `GCP-AI-SS` 的赠金期限与 TCP-over-TCP 链式抖动；本仓库 Worker 与本地生成器已内置 `vless` Reality 直连渲染，填入 `.work/ai-node.json` 即可无缝切换。
