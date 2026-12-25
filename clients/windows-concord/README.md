# Windows 无 GUI Concord 托管方案

将 Rust 代理内核 [Concord](https://github.com/concord-net/concord) 作为 Windows `NT AUTHORITY\SYSTEM` 开机任务运行：**单进程、无常驻 GUI/WebView2/Node、开机自动拉起原生 Rust TUN、按需用浏览器访问本地 `zashboard`**。

> 所有运行时二进制与私有配置均放在仓库外的 `D:\Concord\`，本目录仅保存公开脚本与模板，**严禁提交任何订阅链接、密钥或 `config.yaml`**。

## 目录分工

| 位置 | 内容 | 是否进 Git |
|---|---|---|
| `clients/windows-concord/` | 托管脚本、安全更新脚本、覆盖模板、Rust 托盘源码（`tray/`） | 是（零密钥） |
| `D:\Concord\` | `concord.exe`、`concord-tray.exe`、`profile.yaml`、`local-overlay.yaml`、`sub-url.txt`、`ui/`、`geoip.metadb` | **否** |

## 快速启用

1. 下载 Windows `x86_64` 版 `concord` 到 `D:\Concord\`，并将 `zashboard` 静态构建解压到 `D:\Concord\ui\`。
2. 将你的 `/<TOKEN>/clash` 订阅地址单行写入 `D:\Concord\sub-url.txt`。
3. 拉取订阅、合并本地 TUN/UI 配置并用 `concord -t` 校验：
   ```powershell
   powershell -ExecutionPolicy Bypass -File clients/windows-concord/update-sub.ps1
   ```
4. 注册并启动开机自启任务（首次会弹一次 UAC）：
   ```powershell
   powershell -ExecutionPolicy Bypass -File clients/windows-concord/concord-service.ps1 install
   powershell -ExecutionPolicy Bypass -File clients/windows-concord/concord-service.ps1 start
   ```

## 日常常用命令

```powershell
# 查看运行状态与内存占用
powershell -ExecutionPolicy Bypass -File clients/windows-concord/concord-service.ps1 status

# 用浏览器按需打开本地 zashboard 面板（关掉即 0 占用）
powershell -ExecutionPolicy Bypass -File clients/windows-concord/concord-service.ps1 ui

# 安全更新订阅（concord -t 校验通过才原子替换并热重载）
powershell -ExecutionPolicy Bypass -File clients/windows-concord/update-sub.ps1

# 重启 / 停止 / 卸载开机任务
powershell -ExecutionPolicy Bypass -File clients/windows-concord/concord-service.ps1 restart
powershell -ExecutionPolicy Bypass -File clients/windows-concord/concord-service.ps1 stop
powershell -ExecutionPolicy Bypass -File clients/windows-concord/concord-service.ps1 uninstall
```
