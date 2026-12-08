# 客户端配置

## 小火箭

`shadowrocket.conf` 基于使用者提供的懒人配置合并而成，包含原有服务分流和 CF 故障切换，不含节点认证信息。节点仍由原来的 EdgeTunnel 订阅提供；不要把它当成节点订阅导入。

在小火箭「配置」页添加以下地址，下载后选择「使用配置」，首页「全局路由」选择「配置」：

```
https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/shadowrocket.conf
```

配置保留原有 DNS、Host、Google 重写与服务分流设置，把原来使用 `PROXY` 的规则改为 `日常流媒体`，并增加 `AI-专线` 独立调度 Gemini/Google 流量。Steam 下载域名和 SteamCN 直连，Steam 其他服务仍按原规则代理。首次下载后选择「使用配置」，以后只使用这一份，不必来回切换配置。

本版未引入第三方广告拦截规则，避免大规则集负担与误杀（YouTube 等广告建议由浏览器扩展处理）。原文本只指定 Google 中国域名的解密范围，本版保留该范围，没有新增证书或开启 HTTPS 解密。

Apple、WeChat、Global、China 改为原生 Shadowrocket 格式；Apple、Global、China 按规则作者说明同时引用 `_Domain.list`，避免遗漏拆分的域名规则。其余服务规则保留，没有仅因名称相似就删除。

配置的 `update-url` 已指向本仓库合并版。远程规则集仍来自各原作者并随其更新。配置源码保持精简，去掉了教学示例注释和空配置项。

策略组包含以下专线：
- `日常流媒体`：默认直连 `CF-MEDIA`（由 EdgeTunnel 订阅提供，`104.16.39.201`），专职负责 YouTube 4K、Twitter/X、GitHub 及通用下载，享受极速千兆带宽。
- `AI-专线`：独立调度 Gemini、Google AI Studio、Antigravity、OpenAI、Claude、Perplexity、Grok 等对出口 IP 敏感的 AI 业务。支持接入 `GCP-AI-SS`（配合 `CF-MEDIA` 前置代理链式落地，避免嵌套 Reality 握手失败）或 `TT` 备用节点，彻底杜绝地区风控限制。
- `Discord`：独立承载 Discord 消息、WebSocket 与图床流量，默认走 `CF-MEDIA`（保留千兆带宽，推荐配合低负载 `PROXYIP`），也可一键切到 `GCP-AI-SS` 备用（不含付费 `TT` 节点）。

无需开启频繁的心跳探测与节点竞速，长连接极其稳固，杜绝频繁切换导致的连接中断与 502 错误。

节点订阅更新与配置文件更新是两个独立设置。推荐使用本地测速固化的静态入口列表，并在小火箭中关闭频繁的自动订阅更新，避免由于入口 IP 频繁更换造成断连。

## 桌面客户端与统一订阅配置 (CF Worker / Murge / Clash Verge Rev / FlClash)

### CF Worker 统一订阅模式（推荐）
将 `.work/` 节点凭据托管在 Cloudflare Worker Encrypted Secrets 中，Worker 实时拉取公开仓库最新的 `ip.txt` 与 `clients/clash.yaml` 动态拼装下发：
```bash
# 首次部署 Worker 后再同步 Secrets
cd worker && npm run deploy
cd .. && python3 scripts/sync_worker_secrets.py
```
- **推荐绑定自定义域名**（`https://<your-sub-domain>`）：默认 `*.workers.dev` 在国内受阻，且经由 `CF-MEDIA`（EdgeTunnel）代理回连会触发 Cloudflare `1101` 限制；使用自定义域名可在客户端**关闭「通过代理更新」直接直连刷新**。
- **Murge / Mihomo 完整配置订阅**：`https://<your-sub-domain>/<SUB_TOKEN>/clash`
- **Shadowrocket 节点订阅**：`https://<your-sub-domain>/<SUB_TOKEN>/shadowrocket`（默认下发全部节点；若在小火箭中保留了本地已绑定「代理通过 -> `CF-MEDIA`」的链式 `GCP-AI-SS` 节点，建议使用 `?nodes=cf` 并**留空订阅备注**，避免覆盖节点名称 `CF-MEDIA` 与本地链式绑定）
- **自检端点**：`https://<your-sub-domain>/<SUB_TOKEN>/health`（返回脱敏的入口 IP 与规则行数）
- **可选灰云 DNS 自动切换**：在 `.work/dns-switch.json` 配置 `entry_domain`、Zone/Record ID 与单 Zone `DNS:Edit` Token 后，`/clash`、`/shadowrocket` 与 `generate_local_config.py` 会自动输出单入口动态域名；Worker Cron 按时段在 `#CF-FAST` 与 `#CF-MEDIA` 间切换（60s TTL），也可随时访问 `/<SUB_TOKEN>/switch?mode=fast|stable` 立即切换。

### Clash Verge Rev / Murge (扩展配置 Merge 模式)
在「扩展配置 (Merge) / 覆写」中添加以下规则订阅，并与主订阅合并激活。若直连 GitHub 出现拦截，优先使用免翻 CDN 镜像：
```
https://fastly.jsdelivr.net/gh/RealRayTan/edge-routing@main/clients/clash.yaml
```
备用官方 Raw 链接：
```
https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/clash.yaml
```

### FlClash / 离线兜底 (单体独立配置模式)
由于 FlClash 不支持远程规则自动 Merge，且公共在线订阅转换服务存在格式兼容与故障风险，推荐直接在本地一键生成专属完整配置：
```bash
python3 scripts/generate_local_config.py
```
运行后将自动结合本地最优 Anycast 入口（`.work/node-profile.json`，支持保留自定义 `transport.path` 如 `/proxyip=...`）与可选私有 AI 节点（`.work/ai-node.json`，支持 `ss` / `vless` 与 `dialer_proxy` 链式配置），在 `clients/flclash.local.yaml` 输出就绪配置。在 FlClash 中选择「配置 -> 从本地文件导入」即可秒级连通，无需依赖任何第三方转换后端。在 Windows 上使用 Antigravity 等会绕过系统代理的桌面/CLI 工具时，需在 FlClash 中保持开启「虚拟网卡（TUN）」。

Clash 配置已将 QUIC (UDP 443) 阻断限定为 YouTube（`googlevideo.com` / `youtube.com`）与 X/Twitter（`x.com` / `twitter.com` / `twimg.com`），防止视频缓冲与帖子加载假死的同时避免误伤 Discord 等其他应用；Shadowrocket 则通过 `block-quic = all-proxy` 处理并关闭了全局 IPv6，减少双栈探测延迟。

参考：[分组及自动更新说明](https://github.com/LOWERTOP/Shadowrocket/wiki) · [分组配置语法](https://github.com/LOWERTOP/Shadowrocket/blob/main/lazy_group.conf)
