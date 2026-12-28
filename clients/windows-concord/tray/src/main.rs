#![windows_subsystem = "windows"]

mod icon_sdf;

use serde_json::Value;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tray_icon::menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tray_icon::{Icon, MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

#[derive(Clone, Debug)]
struct LocalConfig {
    home_dir: PathBuf,
    scripts_dir: PathBuf,
    host: String,
    port: u16,
    secret: String,
}

impl LocalConfig {
    fn load() -> Self {
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.to_path_buf()))
            .unwrap_or_else(|| PathBuf::from(r"D:\Concord"));

        let home_dir = std::env::var("CONCORD_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|_| {
                if exe_dir.join("concord.exe").exists() {
                    exe_dir.clone()
                } else {
                    PathBuf::from(r"D:\Concord")
                }
            });

        let scripts_dir = std::env::var("CONCORD_SCRIPTS_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|_| {
                let default_repo = PathBuf::from(r"D:\Artifact\edge-routing\clients\windows-concord");
                if default_repo.exists() {
                    default_repo
                } else {
                    home_dir.clone()
                }
            });

        let mut host = "127.0.0.1".to_string();
        let mut port: u16 = 9090;
        let mut secret = String::new();

        if let Ok(content) = fs::read_to_string(home_dir.join("local-overlay.yaml")) {
            for line in content.lines() {
                let trimmed = line.trim();
                if let Some(rest) = trimmed.strip_prefix("external-controller:") {
                    let val = rest.trim().trim_matches('"').trim_matches('\'');
                    if let Some((h, p)) = val.split_once(':') {
                        host = h.trim().to_string();
                        if let Ok(parsed) = p.trim().parse::<u16>() {
                            port = parsed;
                        }
                    }
                } else if let Some(rest) = trimmed.strip_prefix("secret:") {
                    secret = rest.trim().trim_matches('"').trim_matches('\'').to_string();
                }
            }
        }

        Self {
            home_dir,
            scripts_dir,
            host,
            port,
            secret,
        }
    }

    fn zashboard_url(&self) -> String {
        let mut url = format!(
            "http://{}:{}/ui/?http=true&hostname={}&port={}&label=Concord",
            self.host, self.port, self.host, self.port
        );
        if !self.secret.is_empty() {
            url.push_str("&secret=");
            url.push_str(&pct_encode(&self.secret));
        }
        url
    }
}

fn pct_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 3);
    for b in input.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

fn decode_chunked(body: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut pos = 0;
    while pos < body.len() {
        let Some(rel_end) = body[pos..].windows(2).position(|w| w == b"\r\n") else {
            break;
        };
        let size_str = String::from_utf8_lossy(&body[pos..pos + rel_end]);
        let size_hex = size_str.split(';').next().unwrap_or("").trim();
        let Ok(chunk_len) = usize::from_str_radix(size_hex, 16) else {
            break;
        };
        pos += rel_end + 2;
        if chunk_len == 0 || pos + chunk_len > body.len() {
            break;
        }
        out.extend_from_slice(&body[pos..pos + chunk_len]);
        pos += chunk_len + 2;
    }
    out
}

fn clash_api_request(
    cfg: &LocalConfig,
    method: &str,
    path: &str,
    json_body: Option<&str>,
) -> Option<(u16, Vec<u8>)> {
    let addr = format!("{}:{}", cfg.host, cfg.port);
    let mut stream = TcpStream::connect_timeout(&addr.parse().ok()?, Duration::from_millis(800)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(1500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(1500)));

    let body_bytes = json_body.unwrap_or("").as_bytes();
    let mut req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n"
    );
    if !cfg.secret.is_empty() {
        req.push_str(&format!("Authorization: Bearer {}\r\n", cfg.secret));
    }
    if json_body.is_some() {
        req.push_str("Content-Type: application/json\r\n");
        req.push_str(&format!("Content-Length: {}\r\n", body_bytes.len()));
    }
    req.push_str("\r\n");

    stream.write_all(req.as_bytes()).ok()?;
    if !body_bytes.is_empty() {
        stream.write_all(body_bytes).ok()?;
    }

    let mut raw = Vec::new();
    let _ = stream.read_to_end(&mut raw);
    let header_end = raw.windows(4).position(|w| w == b"\r\n\r\n")?;
    let header_str = String::from_utf8_lossy(&raw[..header_end]);
    let status: u16 = header_str
        .lines()
        .next()?
        .split_whitespace()
        .nth(1)?
        .parse()
        .ok()?;
    let body_slice = &raw[header_end + 4..];
    let is_chunked = header_str
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked");
    let body = if is_chunked {
        decode_chunked(body_slice)
    } else {
        body_slice.to_vec()
    };
    Some((status, body))
}

const GROUP_MEDIA: &str = "日常流媒体";
const GROUP_AI: &str = "AI-专线";

#[derive(Clone, Default, Debug, PartialEq, Eq)]
struct GroupState {
    now: String,
    all: Vec<String>,
}

#[derive(Clone, Default, Debug, PartialEq, Eq)]
struct LiveState {
    online: bool,
    media: GroupState,
    ai: GroupState,
}

struct SharedState {
    state: LiveState,
    revision: u64,
}

fn extract_group_state(proxies: Option<&Value>, group: &str) -> GroupState {
    let Some(g) = proxies.and_then(|p| p.get(group)) else {
        return GroupState {
            now: "?".to_string(),
            all: Vec::new(),
        };
    };
    let now = g
        .get("now")
        .and_then(|v| v.as_str())
        .unwrap_or("?")
        .to_string();
    let all = g
        .get("all")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    GroupState { now, all }
}

fn parse_live_state(body: &[u8]) -> LiveState {
    let Ok(json) = serde_json::from_slice::<Value>(body) else {
        return LiveState::default();
    };
    let proxies = json.get("proxies");
    LiveState {
        online: true,
        media: extract_group_state(proxies, GROUP_MEDIA),
        ai: extract_group_state(proxies, GROUP_AI),
    }
}

fn fetch_live_state(cfg: &LocalConfig) -> LiveState {
    let Some((status, body)) = clash_api_request(cfg, "GET", "/proxies", None) else {
        return LiveState::default();
    };
    if status != 200 {
        return LiveState::default();
    }
    parse_live_state(&body)
}

fn escape_mnemonic(text: &str) -> String {
    text.replace('&', "&&")
}

fn format_node_label(node: &str, index: usize) -> String {
    let escaped = escape_mnemonic(node);
    if node == "DIRECT" {
        "DIRECT (直连)".to_string()
    } else if index == 0 {
        format!("{escaped} (默认)")
    } else {
        escaped
    }
}

struct DynamicGroupMenu {
    prefix: &'static str,
    submenu: Submenu,
    rendered_nodes: Vec<String>,
    items: Vec<(String, CheckMenuItem)>,
    showing_placeholder: bool,
}

impl DynamicGroupMenu {
    fn new(title: &str, prefix: &'static str) -> Self {
        let submenu = Submenu::new(title, true);
        let mut menu = Self {
            prefix,
            submenu,
            rendered_nodes: Vec::new(),
            items: Vec::new(),
            showing_placeholder: false,
        };
        menu.show_placeholder("(等待 Concord 启动...)");
        menu
    }

    fn clear_children(&mut self) {
        while self.submenu.remove_at(0).is_some() {}
        self.items.clear();
        self.rendered_nodes.clear();
        self.showing_placeholder = false;
    }

    fn show_placeholder(&mut self, text: &str) {
        self.clear_children();
        let placeholder = MenuItem::new(text, false, None);
        let _ = self.submenu.append(&placeholder);
        self.showing_placeholder = true;
    }

    fn sync(&mut self, online: bool, state: &GroupState) {
        if !online {
            if self.items.is_empty() {
                if !self.showing_placeholder {
                    self.show_placeholder("(Concord 未运行)");
                }
            } else {
                for (_, item) in &self.items {
                    item.set_enabled(false);
                }
            }
            return;
        }

        if state.all.is_empty() {
            if !self.showing_placeholder || !self.items.is_empty() {
                self.show_placeholder("(无可用节点)");
            }
            return;
        }

        if self.rendered_nodes != state.all || self.showing_placeholder {
            self.clear_children();
            for (idx, node) in state.all.iter().enumerate() {
                let id = format!("{}{}", self.prefix, node);
                let label = format_node_label(node, idx);
                let checked = node == &state.now;
                let item = CheckMenuItem::with_id(id, label, true, checked, None);
                if self.submenu.append(&item).is_ok() {
                    self.items.push((node.clone(), item));
                }
            }
            self.rendered_nodes = state.all.clone();
        } else {
            for (node, item) in &self.items {
                item.set_enabled(true);
                item.set_checked(node == &state.now);
            }
        }
    }
}

fn switch_group_node(cfg: &LocalConfig, group: &str, node: &str) {
    let path = format!("/proxies/{}", pct_encode(group));
    let payload = serde_json::json!({ "name": node }).to_string();
    let _ = clash_api_request(cfg, "PUT", &path, Some(&payload));
}

fn run_ps_script(script_path: &Path, args: &[&str], show_window: bool) {
    if !script_path.exists() {
        if show_window {
            let msg = format!(
                "Write-Host '[error] Script not found: {}' -ForegroundColor Red; Read-Host 'Press Enter to close' | Out-Null",
                script_path.display().to_string().replace('\'', "''")
            );
            let _ = Command::new("powershell.exe")
                .arg("-NoProfile")
                .arg("-Command")
                .arg(msg)
                .spawn();
        }
        return;
    }
    let mut cmd = Command::new("powershell.exe");
    cmd.arg("-NoProfile")
        .arg("-ExecutionPolicy")
        .arg("Bypass")
        .arg("-File")
        .arg(script_path);
    for a in args {
        cmd.arg(a);
    }
    if !show_window {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
    }
    let _ = cmd.spawn();
}

fn native_tray_icon_size() -> u32 {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSMICON};
        let s = GetSystemMetrics(SM_CXSMICON);
        if s >= 16 && s <= 128 {
            return s as u32;
        }
    }
    32
}

fn make_icon(online: bool) -> Icon {
    // Render at exact native DPI tray icon pixel size (e.g. 32px @ 200% 4K, 24px @ 150% 4K)
    // using analytical SDF supersampling for razor-sharp edges with zero scaling blur.
    let size = native_tray_icon_size();
    let rgba = icon_sdf::render_rgba(size, online);
    Icon::from_rgba(rgba, size, size).expect("valid icon")
}

fn enable_high_dpi() {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::HiDpi::{
            SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        };
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
}

fn main() {
    enable_high_dpi();
    let cfg = Arc::new(LocalConfig::load());

    let item_status = MenuItem::with_id("status", "Concord: 检测中...", false, None);
    let item_open_ui = MenuItem::with_id("open_ui", "打开 Zashboard 面板", true, None);

    let mut media_menu = DynamicGroupMenu::new(GROUP_MEDIA, "media:");
    let mut ai_menu = DynamicGroupMenu::new(GROUP_AI, "ai:");

    let item_update = MenuItem::with_id("update_sub", "更新订阅并热重载", true, None);
    let item_restart = MenuItem::with_id("svc_restart", "重启 Concord 服务", true, None);
    let item_start = MenuItem::with_id("svc_start", "启动 Concord 服务", true, None);
    let item_stop = MenuItem::with_id("svc_stop", "停止 Concord 服务", true, None);
    let item_open_dir = MenuItem::with_id("open_dir", "打开运行目录 (D:\\Concord)", true, None);
    let item_quit = MenuItem::with_id("quit", "退出托盘（后台服务保持运行）", true, None);

    let menu = Menu::with_items(&[
        &item_status,
        &PredefinedMenuItem::separator(),
        &item_open_ui,
        &media_menu.submenu,
        &ai_menu.submenu,
        &PredefinedMenuItem::separator(),
        &item_update,
        &item_restart,
        &item_start,
        &item_stop,
        &item_open_dir,
        &PredefinedMenuItem::separator(),
        &item_quit,
    ])
    .expect("build tray menu");

    let initial = fetch_live_state(&cfg);
    let initial_online = initial.online;
    let tray = TrayIconBuilder::new()
        .with_menu(Box::new(menu))
        .with_tooltip("Concord (edge-routing)")
        .with_icon(make_icon(initial_online))
        .build()
        .expect("create tray icon");

    let mut last_icon_online: Option<bool> = Some(initial_online);
    let mut apply_state = |st: &LiveState| {
        if st.online {
            let media_now = if st.media.now.is_empty() {
                "?"
            } else {
                st.media.now.as_str()
            };
            let ai_now = if st.ai.now.is_empty() {
                "?"
            } else {
                st.ai.now.as_str()
            };
            item_status.set_text(escape_mnemonic(&format!(
                "Concord 运行中 | 日常: {} | AI: {}",
                media_now, ai_now
            )));
            let _ = tray.set_tooltip(Some(format!(
                "Concord 运行中\n{}: {}\n{}: {}",
                GROUP_MEDIA, media_now, GROUP_AI, ai_now
            )));
        } else {
            item_status.set_text("Concord: 未运行 (点击启动服务)");
            let _ = tray.set_tooltip(Some("Concord: 未运行"));
        }
        if last_icon_online != Some(st.online) {
            let _ = tray.set_icon(Some(make_icon(st.online)));
            last_icon_online = Some(st.online);
        }
        media_menu.sync(st.online, &st.media);
        ai_menu.sync(st.online, &st.ai);
    };

    apply_state(&initial);
    let shared_state = Arc::new(Mutex::new(SharedState {
        state: initial,
        revision: 0,
    }));

    // Left-click on tray icon opens Zashboard directly with auto-login
    {
        let cfg_click = cfg.clone();
        TrayIconEvent::set_event_handler(Some(move |event: TrayIconEvent| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let _ = open::that(cfg_click.zashboard_url());
            }
        }));
    }

    // Handle menu clicks
    {
        let cfg_menu = cfg.clone();
        let state_menu = shared_state.clone();
        MenuEvent::set_event_handler(Some(Arc::new(move |event: MenuEvent| {
            let id = event.id.0.as_str();
            match id {
                "open_ui" => {
                    let _ = open::that(cfg_menu.zashboard_url());
                }
                "open_dir" => {
                    let _ = open::that(&cfg_menu.home_dir);
                }
                "update_sub" => {
                    let script = cfg_menu.scripts_dir.join("update-sub.ps1");
                    run_ps_script(&script, &["-PauseOnError"], true);
                }
                "svc_restart" => {
                    let script = cfg_menu.scripts_dir.join("concord-service.ps1");
                    run_ps_script(&script, &["restart"], false);
                }
                "svc_start" => {
                    let script = cfg_menu.scripts_dir.join("concord-service.ps1");
                    run_ps_script(&script, &["start"], false);
                }
                "svc_stop" => {
                    let script = cfg_menu.scripts_dir.join("concord-service.ps1");
                    run_ps_script(&script, &["stop"], false);
                }
                "quit" => {
                    #[cfg(windows)]
                    unsafe {
                        windows::Win32::UI::WindowsAndMessaging::PostQuitMessage(0);
                    }
                }
                _ if id.starts_with("media:") => {
                    let node = id["media:".len()..].to_string();
                    let cfg_switch = cfg_menu.clone();
                    let state_switch = state_menu.clone();
                    thread::spawn(move || {
                        switch_group_node(&cfg_switch, GROUP_MEDIA, &node);
                        let st = fetch_live_state(&cfg_switch);
                        if let Ok(mut guard) = state_switch.lock() {
                            guard.state = st;
                            guard.revision = guard.revision.wrapping_add(1);
                        }
                    });
                }
                _ if id.starts_with("ai:") => {
                    let node = id["ai:".len()..].to_string();
                    let cfg_switch = cfg_menu.clone();
                    let state_switch = state_menu.clone();
                    thread::spawn(move || {
                        switch_group_node(&cfg_switch, GROUP_AI, &node);
                        let st = fetch_live_state(&cfg_switch);
                        if let Ok(mut guard) = state_switch.lock() {
                            guard.state = st;
                            guard.revision = guard.revision.wrapping_add(1);
                        }
                    });
                }
                _ => {}
            }
        })));
    }

    // Background polling to keep menu items and live selection in sync with Concord /proxies
    {
        let cfg_bg = cfg.clone();
        let state_bg = shared_state.clone();
        thread::spawn(move || {
            let mut was_online = initial_online;
            loop {
                let poll_secs = if was_online { 5 } else { 2 };
                thread::sleep(Duration::from_secs(poll_secs));
                let st = fetch_live_state(&cfg_bg);
                was_online = st.online;
                if let Ok(mut guard) = state_bg.lock() {
                    if guard.state != st {
                        guard.state = st;
                        guard.revision = guard.revision.wrapping_add(1);
                    }
                }
            }
        });
    }

    // Win32 message loop with lightweight UI sync timer (500ms, no-op unless state revision changed)
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            DispatchMessageW, GetMessageW, SetTimer, TranslateMessage, MSG, WM_TIMER,
        };
        let _ = SetTimer(HWND::default(), 1, 500, None);
        let mut last_revision: u64 = 0;
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, HWND::default(), 0, 0).0 > 0 {
            if msg.message == WM_TIMER {
                let pending = shared_state.lock().ok().and_then(|guard| {
                    if guard.revision != last_revision {
                        last_revision = guard.revision;
                        Some(guard.state.clone())
                    } else {
                        None
                    }
                });
                if let Some(st) = pending {
                    apply_state(&st);
                }
            }
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_live_state_reads_dynamic_groups_and_order() {
        let payload = br#"{
            "proxies": {
                "\u65e5\u5e38\u6d41\u5a92\u4f53": {
                    "type": "Selector",
                    "now": "WARP-AWG",
                    "all": ["WARP-AWG", "CF-MEDIA", "DIRECT"]
                },
                "AI-\u4e13\u7ebf": {
                    "type": "Selector",
                    "now": "GCP-AI",
                    "all": ["GCP-AI", "JP-AI-Backup", "\u65e5\u5e38\u6d41\u5a92\u4f53", "DIRECT"]
                }
            }
        }"#;
        let st = parse_live_state(payload);
        assert!(st.online);
        assert_eq!(st.media.now, "WARP-AWG");
        assert_eq!(st.media.all, vec!["WARP-AWG", "CF-MEDIA", "DIRECT"]);
        assert_eq!(st.ai.now, "GCP-AI");
        assert_eq!(
            st.ai.all,
            vec!["GCP-AI", "JP-AI-Backup", "日常流媒体", "DIRECT"]
        );
    }

    #[test]
    fn parse_live_state_handles_invalid_json_and_missing_group() {
        let bad = parse_live_state(b"not-json");
        assert!(!bad.online);

        let partial = parse_live_state(br#"{"proxies": {}}"#);
        assert!(partial.online);
        assert_eq!(partial.media.now, "?");
        assert!(partial.media.all.is_empty());
        assert_eq!(partial.ai.now, "?");
        assert!(partial.ai.all.is_empty());
    }

    #[test]
    fn format_node_label_handles_default_direct_and_ampersand() {
        assert_eq!(format_node_label("GCP-AI", 0), "GCP-AI (默认)");
        assert_eq!(format_node_label("CF-MEDIA", 1), "CF-MEDIA");
        assert_eq!(format_node_label("DIRECT", 0), "DIRECT (直连)");
        assert_eq!(format_node_label("DIRECT", 2), "DIRECT (直连)");
        assert_eq!(format_node_label("US&JP", 0), "US&&JP (默认)");
    }
}
