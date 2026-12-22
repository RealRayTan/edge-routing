# AGENTS.md — 架构铁律与发布清单

> 历史演进、实测数据与长期选型见 [docs/optimization-log.md](docs/optimization-log.md)。改动前先遵守以下硬约束：

## 1. 架构边界
- **控制面与数据面分离**：`worker/`（`edge-routing-sub`）仅拼装订阅，不转发上网流量。
- **免费日常主力（PC / Mac / iOS）**：CF 官方 WARP 通道（`MEDIA_NODES_JSON`：当前仅保留 `WARP-AWG` 混淆 UDP，晚高峰实测 18 MB/s），不经过 EdgeTunnel 与公共 `PROXYIP`。
- **`CF-MEDIA`（电视与兜底）**：保留给 LG webOS 电视与极端 UDP 异常兜底；`ip.txt` 首行必须保持 `#CF-MEDIA`。
- **`AI-专线` 与 `TT`**：当前由 `GCP-AI-SS` 承载（Clash 端 `dialer-proxy: WARP-AWG` 消除 TCP-over-TCP 抖动，避免部分客户端不兼容中文策略组名作 `dialer-proxy`；小火箭本地「代理通过」绑 `WARP-AWG`；渲染层已支持 `ss`/`vless`/`wireguard`/`masque` 直连切换）；`TT` 仅限救急，严禁设为日常主力。

## 2. 选点与分流铁律
- **物理网卡实测，禁盲目横跳**：仅信物理网卡（`ping -b en0` / `curl --interface en0` / `setup_warp_and_route64.py --probe-warp`）与晚高峰复测，固化 1–2 个 0 丢包端点；禁用海外自动扫 IP 与 100+ 节点 `url-test`。勿仅因 ICMP ping 低而把 `ip.txt` 换 HKG。
- **协议禁区**：MASQUE TCP 443 禁用 `consumer-masque.cloudflareclient.com`（会触发 SNI RST，须用如 `www.temu.com`）；Clash/Mihomo 渲染 WARP `amnezia-wg-option` 禁带 `i1`（会触发 `connection refused` 握手超时，仅保留 `jc/jmin/jmax`），Shadowrocket 端保持不变。
- **极简 2 分组**：仅保留扁平 `select` 分组 `日常流媒体`（默认 `WARP-AWG`，备选 `CF-MEDIA`）与 `AI-专线`（默认 `GCP-AI-SS`）；不再拆独立 `Discord` 分组，不叠 `CF-FALLBACK` 嵌套，组名禁含 `/`，禁留不存在的节点槽位，勿将 X/Twitter 压到链式 `GCP-AI-SS`。
- **节点职责隔离**：`MEDIA_NODES_JSON` 排在 `日常流媒体` 第一位；`AI_NODES_JSON` 进 `AI-专线`；`/shadowrocket?nodes=cf` 下发 `CF-MEDIA` + `MEDIA_NODES_JSON`（排除 `AI_NODES_JSON`，保护小火箭本地链式 `GCP-AI-SS`）。
- **Google 与 AI 通用分流**：YouTube / Drive / Photos / `dl.google.com` / `googleusercontent.com` 与 Discord GCS 附件（`discord-attachments-uploads-prd.storage.googleapis.com`）须优先于整包 Google 走 `日常流媒体`；其余 Google 生态 + 社区自动更新 AI 规则集（Clash：`category-ai-!cn.yaml`；小火箭：`AI.txt`）统一走 `AI-专线`，禁止回退逐条手补。
- **配置不变量**：保留 `cncidr` 的 `,no-resolve`；原样透传 `ws` `transport.path`（如 `/proxyip=...`）；保留 `clash.yaml` 对 YouTube 与 X 的精准 UDP 443 阻断；全平台开启 `ipv6 = true`，节点级 DNS64 隔离在节点内部 `remote-dns-resolve: true` + `dns`。

## 3. 排障三步（先分层，禁盲补）
1. `ping -b en0 223.5.5.5` / `119.29.29.29` 确认本地宽带无丢包；
2. 物理网卡直测当前入口/端点丢包、UDP QoS 与 TLS SNI 握手；
3. 代理下查目标站 `/cdn-cgi/trace`，核对实际命中出口与分流。

## 4. 安全脱敏与发布检查
- **严格脱敏**：严禁将 `.work/` 内任何私密域名、个人 VPS IP、`PROXYIP`、UUID、密钥、密码、ID、邮箱或 `SUB_TOKEN` 写入仓库、测试、提交日志或终端回显；严禁提交 `.work/`、`clients/*.local.yaml`、`clients/*.png`、`worker/.dev.vars`。
- **Worker 约束**：Cloudflare Cron 周几须用 `MON-FRI` / `SAT,SUN`（不支持 `6,0`）；API 直传脚本须保留 `keep_bindings: ["secret_text"]`。
- **改动必跑验证**：
  ```bash
  python3 scripts/generate_local_config.py
  python3 -m unittest discover -s tests -v
  cd worker && npm run types && npm run typecheck && npm test && npm run dry-run
  ```
- **同步要求**：改公开规则/`ip.txt` 须 `git push`；改 `.work/` 须 `python3 scripts/sync_worker_secrets.py`；改 `worker/src/` 须 `cd worker && npm run deploy`。
