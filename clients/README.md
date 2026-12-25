# 客户端配置说明

## 1. Shadowrocket（iOS / macOS 小火箭）

`shadowrocket.conf` 包含极简 2 分组与全套分流规则，**不含任何节点密钥**；不要把它当成节点订阅导入，而是在小火箭「配置」页添加并启用：

```text
https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/shadowrocket.conf
```

首页「全局路由」选择「配置」，节点则通过私有 Worker 节点订阅下发：
- `https://<your-sub-domain>/<SUB_TOKEN>/shadowrocket`（下发全部节点：`CF-MEDIA`、`WARP-AWG` 及 `AI-专线` 节点）
- `https://<your-sub-domain>/<SUB_TOKEN>/shadowrocket?nodes=cf`（下发 `CF-MEDIA` + `WARP-AWG`，**不覆盖本地已手动绑定「代理通过 -> `WARP-AWG`」的链式 `GCP-AI-SS`**；使用该模式时请留空订阅备注以保持 `WARP-AWG` / `CF-MEDIA` 原名）

当前配置要点：
- 已开启 `ipv6 = true`（`prefer-ipv6 = false`）以兼容 WireGuard / IPv6 隧道节点；保留 `block-quic = all-proxy` 与 `udp-policy-not-supported-behaviour = REJECT`。
- 策略组保持极简 2 分组：
  - **`日常流媒体`**：`WARP-AWG`（默认）、`CF-MEDIA`、`DIRECT`
  - **`AI-专线`**：`GCP-AI-SS`、`TT`、`CF-MEDIA`、`DIRECT`
- Steam 下载与国内缓存 CDN 全走 `DIRECT`，Steam 商店/社区走 `日常流媒体`；YouTube 与 Google 网盘/图床留在 `日常流媒体`，其余 Google 生态及社区自动更新 AI 规则集统一走 `AI-专线`（防 Gemini 会话分裂 `1060` 与搜索弹盾）；未引入大体积第三方广告规则集，避免误杀与性能负担。

---

## 2. Windows 桌面端（Concord 无头服务 + Rust 极简托盘，兼容 Mihomo）

推荐使用 Rust 代理内核 **Concord** 无 GUI 托管方案（见 [windows-concord/README.md](windows-concord/README.md)），直接复用 `/<SUB_TOKEN>/clash` 订阅，开机零 WebView2 / Node.js 占用。

### CF Worker 统一订阅模式（推荐）
Worker（`edge-routing-sub`）仅作控制面配置渲染，**不转发任何上网流量**。将 `.work/` 凭据同步至 Cloudflare Worker Encrypted Secrets 后即可全端直连更新：

```bash
# 1. 自动注册免费 WARP 凭证并探测本机物理网卡最稳端点（写入 .work/media-nodes.json）
python3 scripts/setup_warp_and_route64.py --register-warp --probe-warp --interface en0

# 2. （可选）导入 Route64 / WireGuard .conf 到 .work/ai-node.json
python3 scripts/setup_warp_and_route64.py --import-route64 .work/route64.conf

# 3. 同步私有凭据到 Worker Secrets 并部署
python3 scripts/sync_worker_secrets.py
cd worker && npm run deploy
```

- **Concord / Mihomo 完整订阅**：`https://<your-sub-domain>/<SUB_TOKEN>/clash`
- **脱敏自检**：`https://<your-sub-domain>/<SUB_TOKEN>/health`
- **可选灰云 DNS 动态入口**：配置 `.work/dns-switch.json` 后，`/clash`、`/shadowrocket` 与本地生成器会自动将 `CF-MEDIA` 渲染为单入口动态域名（`TTL = 60s`），并支持 Cron 自动切换及 `/<SUB_TOKEN>/switch?mode=fast|stable` 一键救急。

### Merge 覆写 / 本地离线兜底模式
- **Merge 覆写（仅规则）**：
  ```text
  https://fastly.jsdelivr.net/gh/RealRayTan/edge-routing@main/clients/clash.yaml
  ```
- **离线本地完整配置**：运行 `python3 scripts/generate_local_config.py`，直接导入生成的 `clients/flclash.local.yaml`（与 Worker 渲染输出 1:1 同构，支持 `ss` / `vless` / `wireguard` / `masque`）。在 Windows 使用 Antigravity 等绕过系统代理的桌面/CLI 工具时，请保持开启 TUN 虚拟网卡。

---

## 3. LG webOS 电视（内置 Mihomo 64-bit / Alcyone 兼容）

- **推荐（`clean-webos-launcher` 1.8.0+ 内置 64 位 Mihomo）**：本仓库提供极简规则模板 `clients/tv-clash.yaml`（单组 `TV-PROXY`：`WARP-AWG` 主用、`CF-MEDIA` 兜底、`DIRECT` 直连，仅挂载轻量 `cncidr` 规则集），运行 `python3 scripts/generate_local_config.py --tv` 生成 `clients/tv.local.yaml`，再由 `clean-webos-launcher/tools/setup-vpn.py --config-only` 从笔记本校验并原子推送热重载（电视不存订阅 URL）。
- **兼容兜底**：`ip.txt` 首行固定保留 `104.16.39.201:443#CF-MEDIA`，保障兼容模式开箱即用。
