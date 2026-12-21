# 全屋智能分流配置（刷视频免费快 · AI 服务更稳）

这是一套给自家所有设备（Windows 电脑、Mac、iPhone / iPad、LG 电视）统一使用的网络分流配置：

- **刷视频、逛社交、聊 Discord**：走免费的 Cloudflare 官方高速通道，延迟低、不花流量费；
- **用 Gemini / ChatGPT / Claude 等 AI 工具**：自动走单独的专用通道，不容易报错或频繁弹人机验证；
- **国内网站、微信、苹果服务、Steam 游戏下载**：直接走自家宽带，不绕远路、跑满网速。

[简体中文](README.md) | [English](README_en.md) | [历史折腾记录](docs/optimization-log.md) | [维护约定](AGENTS.md)

```mermaid
flowchart LR
    dev["电脑 / 手机 / 平板"]
    tv["客厅 LG 电视"]

    dev -->|"看视频 / 刷 X / 聊 Discord"| warp["免费高速通道 (WARP 主用 / 旧通道备用)"]
    dev -->|"用 Gemini / ChatGPT / Claude"| ai["AI 专用通道 (独立干净出口)"]
    dev -->|"国内网站 / Steam 下载 / 苹果服务"| direct["自家宽带直连"]
    tv -->|"看 YouTube 4K / 拉海报"| cf["电视专用免费通道 (CF-MEDIA)"]
```

## 为什么折腾这一套？

1. **免费又快，还顾得上 AI 稳定性**
   看 4K 视频和刷图最费流量，全部交给免费的官方高速通道；真正怕被风控的 AI 服务本身流量很小，单独分出去走更干净的线路，既省钱又省心。
2. **固定精品入口，不来回瞎切**
   只留自己家里宽带实测最稳的 1–2 个入口，不像常见订阅那样塞上百个节点反复测速切换，日常刷网页和长连接不容易莫名断流。
3. **改一次，全屋设备同步更新**
   这个公开仓库只放“分流规则”，你自己的私人密钥单独存在自己的 Cloudflare 账号里。电脑和手机点一下「更新订阅」，一个私有小服务会自动把规则和密钥现场拼好发给你——**这个小服务不经手你的上网流量，只负责下发配置**。

## 3 个分组怎么分工？

| 分组 | 管什么 | 怎么选 |
|---|---|---|
| **日常流媒体** | YouTube、X、GitHub、Steam 商店/社区等海外日常网站 | 电脑和手机优先选 `WARP-AWG`（最快）；如果晚高峰偶发限速可切 `WARP-MASQUE-H2`（最稳）；`CF-MEDIA` 留作兜底 |
| **AI-专线** | Gemini、ChatGPT、Claude、Cursor 等 AI 工具，以及 Google 搜索和账号登录（YouTube 视频与网盘下载仍走免费高速通道） | 选你自己的独立 AI 节点（当前为 `GCP-AI-SS`，备用 `TT`） |
| **Discord** | Discord 聊天、语音与发图 | 推荐选 `WARP-AWG` 或 `WARP-MASQUE-H2`，发图和消息更顺畅，不占用备用流量 |

## 快速上手

1. **部署自己的配置下发小服务**（只需一次）：
   ```bash
   cd worker && npm install && npx wrangler login && npm run deploy
   ```
2. **自动领免费高速节点并同步个人密钥**（密钥只保存在本机 `.work/` 和你自己的 Cloudflare 账号里，不会上传到 GitHub）：
   ```bash
   python3 scripts/setup_warp_and_route64.py --register-warp --probe-warp --interface en0
   python3 scripts/sync_worker_secrets.py
   ```
3. **在各设备上填入订阅**：
   - **Windows 电脑（Murge 等）**：直接导入订阅链接 `https://<你的自定义域名>/<你的口令>/clash`
   - **Mac / iPhone（小火箭）**：
     - 节点订阅填 `https://<你的自定义域名>/<你的口令>/shadowrocket`（如果手机上手动绑了链式 AI 节点不想被覆盖，在末尾加上 `?nodes=cf` 即可，免费高速节点一样会自动同步下来）
     - 规则配置在「配置」页添加：`https://raw.githubusercontent.com/RealRayTan/edge-routing/main/clients/shadowrocket.conf`
   - **客厅 LG 电视**：继续沿用 `ip.txt` 第一行的 `#CF-MEDIA` 入口即可，不用折腾。
   - **想自查状态**：打开 `https://<你的自定义域名>/<你的口令>/health`，只会显示当前入口和节点名字，不会露出任何密钥。

> 离线备用：如果不想部署线上小服务，也可以在本机跑 `python3 scripts/generate_local_config.py`，直接把生成的 `clients/flclash.local.yaml` 导入电脑客户端。

## 安全说明

- **完全不含密码和私人节点**：本仓库公开的内容只有分流规则、公开入口地址和生成脚本，没有任何私人域名、密码或密钥。
- **别人下载了用不了**：仅靠仓库里的文件无法连上任何服务，必须配合使用者自己的私人密钥才能生效。

## 改动后自检

```bash
python3 -m unittest discover -s tests -v
cd worker && npm run types && npm run typecheck && npm test && npm run dry-run
```
