# 客户端配置说明

## 1. Shadowrocket（iOS / macOS）

`shadowrocket.conf` 包含 2 个策略组与分流规则，**不含节点密钥**。在「配置」页添加并启用（勿作为节点订阅导入）：

```text
https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/shadowrocket.conf
```

首页「全局路由」选择「配置」，节点通过私有 Worker 订阅下发：
- `https://<your-sub-domain>/<SUB_TOKEN>/shadowrocket`（默认：下发全部节点，含直连 `GCP-AI`、`WARP-AWG` 与 `CF-MEDIA`）
- `https://<your-sub-domain>/<SUB_TOKEN>/shadowrocket?nodes=cf`（可选：仅下发 `CF-MEDIA` 与 `WARP-AWG`，适用于保留本地手动链式 AI 节点）

配置说明：
- 开启 `ipv6 = true`（`prefer-ipv6 = false`）以兼容 WireGuard / IPv6 隧道节点；保留 `block-quic = all-proxy` 与 `udp-policy-not-supported-behaviour = REJECT`。
- 策略组（2 组）：
  - **`日常流媒体`**：`WARP-AWG`（默认）、`CF-MEDIA`、`DIRECT`
  - **`AI-专线`**：`GCP-AI`（`VLESS-Reality` 直连）、`TT`、`CF-MEDIA`、`DIRECT`
- Steam 下载与国内缓存 CDN 走 `DIRECT`，Steam 商店/社区走 `日常流媒体`；YouTube、Google 网盘/图床与 Discord 附件留在 `日常流媒体`，其余 Google 生态及社区自动更新 AI 规则集走 `AI-专线`（避免 Gemini 会话分裂 `1060`）；未引入大体积广告规则集以减少误拦截与内存开销。

---

## 2. Windows 桌面端（Concord 无头服务 + Rust 托盘，兼容 Mihomo）

Windows 端使用 Rust 内核 **Concord** 无 GUI 方案（见 [windows-concord/README.md](windows-concord/README.md)），直接消费 `/<SUB_TOKEN>/clash` 订阅，不依赖 WebView2 或 Node.js。

### CF Worker 订阅模式（默认）
Worker（`edge-routing-sub`）仅用于配置渲染，不转发上网流量。将 `.work/` 凭据同步到 Cloudflare Worker Secrets 后即可各端拉取更新：

```bash
# 1. 注册免费 WARP 凭证并探测低丢包端点（写入 .work/media-nodes.json）
python3 scripts/setup_warp_and_route64.py --register-warp --probe-warp --interface en0

# 2. （可选）导入 Route64 / WireGuard .conf 到 .work/ai-node.json
python3 scripts/setup_warp_and_route64.py --import-route64 .work/route64.conf

# 3. 同步私有凭据到 Worker Secrets 并部署
python3 scripts/sync_worker_secrets.py
cd worker && npm run deploy
```

- **Concord / Mihomo 完整订阅**：`https://<your-sub-domain>/<SUB_TOKEN>/clash`
- **状态检查**：`https://<your-sub-domain>/<SUB_TOKEN>/health`
- **`CF-MEDIA` 入口**：直接读取仓库 `ip.txt` 首行（`104.16.39.201:443#CF-MEDIA`），不再经由灰云 DNS 定时切换。

### 覆写 / 本地离线模式
- **仅规则覆写**：
  ```text
  https://fastly.jsdelivr.net/gh/RealRayTan/edge-routing@main/clients/clash.yaml
  ```
- **本地完整配置**：运行 `python3 scripts/generate_local_config.py`，导入生成的 `clients/flclash.local.yaml`（与 Worker 渲染结构一致，支持 `ss` / `vless` / `wireguard` / `masque`）。在 Windows 使用绕过系统代理的桌面或 CLI 工具时，需保持开启 TUN。

---

## 3. LG webOS 电视（内置 64 位 Mihomo）

- **默认方案（`clean-webos-launcher` 1.8.0+ 内置 64 位 Mihomo）**：使用精简模板 `clients/tv-clash.yaml`（单组 `TV-PROXY`：`WARP-AWG` 主用、`CF-MEDIA` 备选、`DIRECT` 直连，仅挂载 `cncidr` 规则集）。运行 `python3 scripts/generate_local_config.py --tv` 生成 `clients/tv.local.yaml`，再由 `clean-webos-launcher/tools/setup-vpn.py --config-only` 推送重载（电视端不保存订阅 URL）。
- **兼容备选**：`ip.txt` 首行保留 `104.16.39.201:443#CF-MEDIA` 供兼容模式使用。
