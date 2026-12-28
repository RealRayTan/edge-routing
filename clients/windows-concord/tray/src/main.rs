#![windows_subsystem = "windows"]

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

#[derive(Clone, Default)]
struct LiveState {
    online: bool,
    media_now: String,
    ai_now: String,
}

fn fetch_live_state(cfg: &LocalConfig) -> LiveState {
    let Some((status, body)) = clash_api_request(cfg, "GET", "/proxies", None) else {
        return LiveState::default();
    };
    if status != 200 {
        return LiveState::default();
    }
    let Ok(json) = serde_json::from_slice::<Value>(&body) else {
        return LiveState::default();
    };
    let proxies = json.get("proxies");
    let media_now = proxies
        .and_then(|p| p.get("日常流媒体"))
        .and_then(|g| g.get("now"))
        .and_then(|v| v.as_str())
        .unwrap_or("?")
        .to_string();
    let ai_now = proxies
        .and_then(|p| p.get("AI-专线"))
        .and_then(|g| g.get("now"))
        .and_then(|v| v.as_str())
        .unwrap_or("?")
        .to_string();
    LiveState {
        online: true,
        media_now,
        ai_now,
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

fn sd_rounded_box(px: f32, py: f32, bx: f32, by: f32, r: f32) -> f32 {
    let qx = px.abs() - bx + r;
    let qy = py.abs() - by + r;
    let outside = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt();
    let inside = qx.max(qy).min(0.0);
    outside + inside - r
}

fn sd_arc_c(px: f32, py: f32, radius: f32, half_gap_rad: f32, thickness: f32) -> f32 {
    // Symmetric around x-axis; gap faces right (+x) with angle in [-half_gap_rad, +half_gap_rad]
    let ay = py.abs();
    let angle = ay.atan2(px);
    if angle >= half_gap_rad {
        // On the arc body
        ((px * px + ay * ay).sqrt() - radius).abs() - thickness
    } else {
        // Distance to rounded cap endpoint at angle = half_gap_rad
        let ex = radius * half_gap_rad.cos();
        let ey = radius * half_gap_rad.sin();
        ((px - ex).powi(2) + (ay - ey).powi(2)).sqrt() - thickness
    }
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
    // using 8x8 analytical SDF supersampling for razor-sharp edges with zero scaling blur.
    let size = native_tray_icon_size();
    let mut rgba = vec![0u8; (size * size * 4) as usize];

    // Warm Xuan-paper cream squircle (#FBF7EE) + Terracotta C (#C47152)
    // Offline: soft neutral paper (#ECEEF0) + muted slate (#8A94A0)
    let (bg_r, bg_g, bg_b) = if online {
        (251.0f32, 247.0f32, 238.0f32)
    } else {
        (236.0f32, 238.0f32, 240.0f32)
    };
    let (fg_r, fg_g, fg_b) = if online {
        (196.0f32, 113.0f32, 82.0f32)
    } else {
        (138.0f32, 148.0f32, 160.0f32)
    };

    const SUB: u32 = 8;
    let inv_total = 1.0 / ((SUB * SUB) as f32);
    let half_gap = 0.72f32; // ~41 deg half-opening for friendly chunky C

    for y in 0..size {
        for x in 0..size {
            let mut acc_r = 0.0f32;
            let mut acc_g = 0.0f32;
            let mut acc_b = 0.0f32;
            let mut acc_a = 0.0f32;

            for sy in 0..SUB {
                for sx in 0..SUB {
                    // Normalized coordinates in [-1, 1]
                    let u = ((x as f32 + (sx as f32 + 0.5) / SUB as f32) / size as f32) * 2.0 - 1.0;
                    let v = ((y as f32 + (sy as f32 + 0.5) / SUB as f32) / size as f32) * 2.0 - 1.0;

                    // Warm cream rounded square (squircle-like large corner radius), zero black bg
                    if sd_rounded_box(u, v, 0.94, 0.94, 0.42) <= 0.0 {
                        // Chunky rounded-cap terracotta C centered slightly left for visual balance
                        if sd_arc_c(u + 0.04, v, 0.44, half_gap, 0.19) <= 0.0 {
                            acc_r += fg_r;
                            acc_g += fg_g;
                            acc_b += fg_b;
                        } else {
                            acc_r += bg_r;
                            acc_g += bg_g;
                            acc_b += bg_b;
                        }
                        acc_a += 1.0;
                    }
                }
            }

            let alpha = acc_a * inv_total;
            let idx = ((y * size + x) * 4) as usize;
            if alpha > 0.0 {
                let norm = 1.0 / acc_a;
                rgba[idx] = (acc_r * norm).round().clamp(0.0, 255.0) as u8;
                rgba[idx + 1] = (acc_g * norm).round().clamp(0.0, 255.0) as u8;
                rgba[idx + 2] = (acc_b * norm).round().clamp(0.0, 255.0) as u8;
                rgba[idx + 3] = (alpha * 255.0).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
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

    let m_warp = CheckMenuItem::with_id("media:WARP-AWG", "WARP-AWG (默认)", true, false, None);
    let m_cf = CheckMenuItem::with_id("media:CF-MEDIA", "CF-MEDIA (兜底)", true, false, None);
    let m_direct = CheckMenuItem::with_id("media:DIRECT", "DIRECT (直连)", true, false, None);
    let sub_media = Submenu::with_items("日常流媒体", true, &[&m_warp, &m_cf, &m_direct]).unwrap();

    let a_gcp = CheckMenuItem::with_id("ai:GCP-AI", "GCP-AI (默认)", true, false, None);
    let a_media = CheckMenuItem::with_id("ai:日常流媒体", "日常流媒体", true, false, None);
    let a_direct = CheckMenuItem::with_id("ai:DIRECT", "DIRECT (直连)", true, false, None);
    let sub_ai = Submenu::with_items("AI-专线", true, &[&a_gcp, &a_media, &a_direct]).unwrap();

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
        &sub_media,
        &sub_ai,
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
    let tray = TrayIconBuilder::new()
        .with_menu(Box::new(menu))
        .with_tooltip("Concord (edge-routing)")
        .with_icon(make_icon(initial.online))
        .build()
        .expect("create tray icon");

    let apply_state = |st: &LiveState| {
        if st.online {
            item_status.set_text(format!(
                "Concord 运行中 | 日常: {} | AI: {}",
                st.media_now, st.ai_now
            ));
            let _ = tray.set_tooltip(Some(format!(
                "Concord 运行中\n日常流媒体: {}\nAI-专线: {}",
                st.media_now, st.ai_now
            )));
            let _ = tray.set_icon(Some(make_icon(true)));
        } else {
            item_status.set_text("Concord: 未运行 (点击启动服务)");
            let _ = tray.set_tooltip(Some("Concord: 未运行"));
            let _ = tray.set_icon(Some(make_icon(false)));
        }
        m_warp.set_checked(st.media_now == "WARP-AWG");
        m_cf.set_checked(st.media_now == "CF-MEDIA");
        m_direct.set_checked(st.media_now == "DIRECT");
        a_gcp.set_checked(st.ai_now == "GCP-AI");
        a_media.set_checked(st.ai_now == "日常流媒体");
        a_direct.set_checked(st.ai_now == "DIRECT");
    };

    apply_state(&initial);
    let shared_state = Arc::new(Mutex::new(initial));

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
                    let node = &id["media:".len()..];
                    switch_group_node(&cfg_menu, "日常流媒体", node);
                    let st = fetch_live_state(&cfg_menu);
                    if let Ok(mut guard) = state_menu.lock() {
                        *guard = st;
                    }
                }
                _ if id.starts_with("ai:") => {
                    let node = &id["ai:".len()..];
                    switch_group_node(&cfg_menu, "AI-专线", node);
                    let st = fetch_live_state(&cfg_menu);
                    if let Ok(mut guard) = state_menu.lock() {
                        *guard = st;
                    }
                }
                _ => {}
            }
        })));
    }

    // Background polling every 5s to keep menu status in sync
    {
        let cfg_bg = cfg.clone();
        let state_bg = shared_state.clone();
        thread::spawn(move || loop {
            thread::sleep(Duration::from_secs(5));
            let st = fetch_live_state(&cfg_bg);
            if let Ok(mut guard) = state_bg.lock() {
                *guard = st;
            }
        });
    }

    // Win32 message loop with periodic UI refresh timer (1.5s)
    #[cfg(windows)]
    unsafe {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            DispatchMessageW, GetMessageW, SetTimer, TranslateMessage, MSG, WM_TIMER,
        };
        let _ = SetTimer(HWND::default(), 1, 1500, None);
        let mut msg = MSG::default();
        while GetMessageW(&mut msg, HWND::default(), 0, 0).0 > 0 {
            if msg.message == WM_TIMER {
                if let Ok(st) = shared_state.lock() {
                    apply_state(&st);
                }
            }
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}
