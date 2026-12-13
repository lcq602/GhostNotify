mod cloudflare;
mod hotkey;
mod market;
mod models;
mod rss;
mod single_instance;
mod storage;
mod system_monitor;
mod tray;
mod window_ctrl;

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use cloudflare::{CloudflareManager, CloudflareStatusPayload};
use hotkey::{HotkeyConfig, HotkeyManager};
use models::{
    CloudflareActionResult, CloudflareConfig, EdgeSnapResult, GhostMessage, GhostSettings,
    HitRegionConfig, MonitorInfo, MqttSourceConfig, OkxMarketSnapshot, OkxTickerItemConfig,
    RssFeedConfig, RssFetchResult, SystemMetrics, WindowState,
};
use system_monitor::SystemMonitorHandle;
use window_ctrl::WindowRuntimeState;

struct AppRuntime {
    monitor: OnceLock<SystemMonitorHandle>,
    settings: Mutex<GhostSettings>,
    window_runtime: Arc<WindowRuntimeState>,
    registered_agents: Mutex<HashSet<String>>,
    cloudflare: OnceLock<CloudflareManager>,
    hotkeys: OnceLock<HotkeyManager>,
}

#[tauri::command]
async fn get_system_metrics(state: State<'_, AppRuntime>) -> Result<SystemMetrics, String> {
    let agents: Vec<String> = state
        .registered_agents
        .lock()
        .map(|set| set.iter().cloned().collect())
        .unwrap_or_default();
    state
        .monitor
        .get_or_init(SystemMonitorHandle::new)
        .snapshot(agents)
        .await
}

#[tauri::command]
fn register_external_agent(state: State<'_, AppRuntime>, name: String) -> Result<usize, String> {
    let mut guard = state
        .registered_agents
        .lock()
        .map_err(|_| "agent state poisoned".to_string())?;
    let trimmed = name.trim().to_string();
    if !trimmed.is_empty() {
        guard.insert(trimmed);
    }
    Ok(guard.len())
}

#[tauri::command]
fn unregister_external_agent(state: State<'_, AppRuntime>, name: String) -> Result<usize, String> {
    let mut guard = state
        .registered_agents
        .lock()
        .map_err(|_| "agent state poisoned".to_string())?;
    guard.remove(name.trim());
    Ok(guard.len())
}

#[tauri::command]
fn load_settings(state: State<'_, AppRuntime>) -> Result<GhostSettings, String> {
    state
        .settings
        .lock()
        .map(|s| s.clone())
        .map_err(|_| "无法读取设置".into())
}

fn effective_mqtt_sources(settings: &GhostSettings) -> Vec<MqttSourceConfig> {
    if !settings.mqtt_sources.is_empty() {
        settings.mqtt_sources.clone()
    } else if !settings.cloudflare.worker_url.trim().is_empty() {
        vec![
            settings
                .cloudflare
                .to_mqtt_source("mqtt_default", "默认 MQTT 源"),
        ]
    } else {
        Vec::new()
    }
}

#[tauri::command]
fn save_settings(
    app: AppHandle,
    state: State<'_, AppRuntime>,
    window: WebviewWindow,
    patch: serde_json::Map<String, serde_json::Value>,
) -> Result<(), String> {
    // Main and settings windows can both edit preferences. Merge only changed fields.
    let mut current = state.settings.lock().map_err(|_| "无法保存设置")?;
    let mut next = serde_json::to_value(&*current).map_err(|e| e.to_string())?;
    for (key, value) in &patch {
        if next.get(key).is_none() {
            return Err(format!("未知设置项 {key}"));
        }
        next[key] = value.clone();
    }
    let settings: GhostSettings = serde_json::from_value(next).map_err(|e| e.to_string())?;
    storage::save_settings(&app, &settings)?;
    if let Some(main_win) = app.get_webview_window("main") {
        if settings.always_on_top != current.always_on_top {
            let _ = main_win.set_always_on_top(settings.always_on_top);
        }
        if settings.skip_taskbar != current.skip_taskbar {
            let _ = main_win.set_skip_taskbar(settings.skip_taskbar);
        }
    }
    if let Some(cf) = state.cloudflare.get() {
        cf.update_sources(effective_mqtt_sources(&settings));
    }
    if let Some(hk) = state.hotkeys.get() {
        hk.update(HotkeyConfig {
            enabled: settings.hotkey_enabled,
            toggle_drawer: settings.hotkey_toggle_drawer.clone(),
            toggle_passthrough: settings.hotkey_toggle_passthrough.clone(),
        });
    }
    *current = settings;
    drop(current);
    let peer = if window.label() == "main" {
        "settings"
    } else {
        "main"
    };
    let _ = app.emit_to(peer, "ghost://settings-updated", &patch);
    Ok(())
}

#[tauri::command]
async fn open_settings_window(app: AppHandle) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("settings") {
        let _ = existing.show();
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(());
    }

    WebviewWindowBuilder::new(
        &app,
        "settings",
        WebviewUrl::App("index.html?view=settings".into()),
    )
    .title("GhostDisplay - 偏好设置")
    .inner_size(880.0, 640.0)
    .min_inner_size(720.0, 520.0)
    .decorations(false)
    .transparent(false)
    .resizable(true)
    .center()
    .build()
    .map_err(|e| format!("创建设置窗口失败: {e}"))?;

    Ok(())
}

#[tauri::command]
fn load_messages(app: AppHandle) -> Option<Vec<GhostMessage>> {
    storage::load_messages(&app)
}

#[tauri::command]
fn save_messages(app: AppHandle, messages: Vec<GhostMessage>) -> Result<(), String> {
    storage::save_messages(&app, &messages)
}

#[tauri::command]
fn load_seen_rss_keys(app: AppHandle) -> Vec<String> {
    storage::load_seen_rss_keys(&app)
}

#[tauri::command]
fn save_seen_rss_keys(app: AppHandle, keys: Vec<String>) -> Result<(), String> {
    storage::save_seen_rss_keys(&app, &keys)
}

#[tauri::command]
fn push_message(app: AppHandle, message: GhostMessage) -> Result<(), String> {
    app.emit("ghost://push-message", &message)
        .map_err(|e| format!("failed to emit push-message: {e}"))
}

fn resolve_net_cfg(settings: &GhostSettings) -> CloudflareConfig {
    settings
        .mqtt_sources
        .first()
        .map(|s| s.to_cloudflare_config())
        .unwrap_or_else(|| settings.cloudflare.clone())
}

#[tauri::command]
async fn fetch_rss_feed(app: AppHandle, feed: RssFeedConfig, max_items: usize) -> RssFetchResult {
    let settings = app.state::<AppRuntime>().settings.lock().unwrap().clone();
    let net_cfg = resolve_net_cfg(&settings);
    rss::fetch_single_feed(&feed, max_items, &net_cfg).await
}

#[tauri::command]
async fn fetch_all_rss_feeds(
    app: AppHandle,
    feeds: Vec<RssFeedConfig>,
    max_items: usize,
) -> Vec<RssFetchResult> {
    let settings = app.state::<AppRuntime>().settings.lock().unwrap().clone();
    let net_cfg = resolve_net_cfg(&settings);
    rss::fetch_all_feeds(feeds, max_items, net_cfg).await
}

#[tauri::command]
async fn fetch_okx_tickers(
    app: AppHandle,
    symbols: Option<Vec<OkxTickerItemConfig>>,
) -> OkxMarketSnapshot {
    let settings = app.state::<AppRuntime>().settings.lock().unwrap().clone();
    let net_cfg = resolve_net_cfg(&settings);
    let list = symbols.unwrap_or(settings.okx_tickers);
    market::fetch_okx_market_snapshot(&list, &net_cfg).await
}

#[tauri::command]
async fn cloudflare_check_health(config: CloudflareConfig) -> CloudflareActionResult {
    cloudflare::check_health(&config).await
}

#[tauri::command]
async fn cloudflare_send_test(
    config: CloudflareConfig,
    payload: Option<serde_json::Value>,
) -> CloudflareActionResult {
    cloudflare::send_test_message(&config, payload).await
}

#[tauri::command]
async fn cloudflare_fetch_messages(
    config: CloudflareConfig,
    limit: usize,
) -> CloudflareActionResult {
    cloudflare::fetch_recent_messages(&config, limit).await
}

#[tauri::command]
fn get_cloudflare_status(state: State<'_, AppRuntime>) -> CloudflareStatusPayload {
    state
        .cloudflare
        .get()
        .map(|cf| cf.status())
        .unwrap_or(CloudflareStatusPayload {
            status: "disconnected".to_string(),
            error: String::new(),
            last_seq: 0,
            proxy: None,
            sources: HashMap::new(),
        })
}

#[tauri::command]
fn reconnect_cloudflare(state: State<'_, AppRuntime>) {
    if let Some(cf) = state.cloudflare.get() {
        cf.trigger_reconnect();
    }
}

fn resolve_main_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window("main")
        .ok_or_else(|| "main dashboard window not found".to_string())
}

#[tauri::command]
fn get_monitors(app: AppHandle, window: WebviewWindow) -> Vec<MonitorInfo> {
    let target = app.get_webview_window("main").unwrap_or(window);
    window_ctrl::get_monitors_info(&target)
}

#[tauri::command]
fn dock_window(
    app: AppHandle,
    edge: String,
    offset_ratio: f32,
    target_monitor: Option<String>,
) -> Result<WindowState, String> {
    let main_win = resolve_main_window(&app)?;
    let preferred = target_monitor.unwrap_or_else(|| {
        app.state::<AppRuntime>()
            .settings
            .lock()
            .unwrap()
            .target_monitor
            .clone()
    });
    let state = window_ctrl::dock_to_edge(&main_win, &edge, offset_ratio, Some(&preferred))?;
    let _ = storage::save_window_state(&app, &state);
    Ok(state)
}

#[tauri::command]
fn update_tray_tooltip(app: AppHandle, unread_count: usize, cf_status: String) {
    tray::update_tray_tooltip(&app, unread_count, &cf_status);
}

#[tauri::command]
fn snap_main_window_after_drag(
    app: AppHandle,
    current_edge: String,
    current_ratio: f32,
) -> Result<EdgeSnapResult, String> {
    let main_win = resolve_main_window(&app)?;
    window_ctrl::snap_to_nearby_edge(&app, &main_win, &current_edge, current_ratio)
}

#[tauri::command]
fn save_window_geometry(app: AppHandle) -> Result<WindowState, String> {
    let main_win = resolve_main_window(&app)?;
    window_ctrl::capture_and_save_window_state(&app, &main_win)
}

#[tauri::command]
fn get_window_geometry(app: AppHandle) -> Result<WindowState, String> {
    let window = resolve_main_window(&app)?;
    let pos = window
        .outer_position()
        .map_err(|e| format!("outer_position error: {e}"))?;
    let size = window
        .outer_size()
        .map_err(|e| format!("outer_size error: {e}"))?;
    let monitor_name = window
        .current_monitor()
        .ok()
        .flatten()
        .and_then(|m| m.name().cloned());

    Ok(WindowState {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        monitor_name,
    })
}

#[tauri::command]
fn set_always_on_top(app: AppHandle, on_top: bool) -> Result<(), String> {
    let main_win = resolve_main_window(&app)?;
    main_win
        .set_always_on_top(on_top)
        .map_err(|e| format!("set_always_on_top failed: {e}"))
}

#[tauri::command]
fn set_click_through(
    app: AppHandle,
    state: State<'_, AppRuntime>,
    ignore: bool,
) -> Result<(), String> {
    let main_win = resolve_main_window(&app)?;
    window_ctrl::apply_click_through_flag(&main_win, &state.window_runtime, ignore)
}

#[tauri::command]
fn set_skip_taskbar(app: AppHandle, skip: bool) -> Result<(), String> {
    let main_win = resolve_main_window(&app)?;
    main_win
        .set_skip_taskbar(skip)
        .map_err(|e| format!("set_skip_taskbar failed: {e}"))
}

#[tauri::command]
fn update_hit_region(state: State<'_, AppRuntime>, config: HitRegionConfig) -> Result<(), String> {
    let mut guard = state
        .window_runtime
        .hit_region
        .lock()
        .map_err(|_| "hit_region lock poisoned".to_string())?;
    *guard = config;
    Ok(())
}

#[tauri::command]
fn start_window_drag(window: WebviewWindow) -> Result<(), String> {
    window
        .start_dragging()
        .map_err(|e| format!("start_dragging failed: {e}"))
}

#[tauri::command]
fn get_cursor_physical_pos() -> Result<(i32, i32), String> {
    window_ctrl::get_cursor_physical_pos()
}

#[tauri::command]
fn drag_docked_pill(
    app: AppHandle,
    window: WebviewWindow,
    edge: String,
    start_ratio: f32,
    start_cx: i32,
    start_cy: i32,
) -> Result<f32, String> {
    let settings = app.state::<AppRuntime>().settings.lock().unwrap().clone();
    window_ctrl::drag_docked_pill_step(
        &window,
        &edge,
        start_ratio,
        start_cx,
        start_cy,
        Some(&settings.target_monitor),
    )
}

#[tauri::command]
fn set_launch_on_startup(enabled: bool) -> Result<bool, String> {
    storage::set_launch_on_startup(enabled)?;
    storage::get_launch_on_startup()
}

#[tauri::command]
fn get_launch_on_startup() -> Result<bool, String> {
    storage::get_launch_on_startup()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let single_guard = match single_instance::acquire_or_signal_existing() {
        Some(guard) => guard,
        None => std::process::exit(0),
    };
    let mut single_guard_slot = Some(single_guard);

    let window_runtime = Arc::new(WindowRuntimeState::new());
    let runtime_for_setup = Arc::clone(&window_runtime);

    let app_runtime = AppRuntime {
        monitor: OnceLock::new(),
        settings: Mutex::new(GhostSettings::default()),
        window_runtime,
        registered_agents: Mutex::new(HashSet::new()),
        cloudflare: OnceLock::new(),
        hotkeys: OnceLock::new(),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(app_runtime)
        .setup(move |app| {
            let handle = app.handle().clone();
            if let Some(guard) = single_guard_slot.take() {
                single_instance::start_wake_listener(handle.clone(), guard);
            }

            let mut settings = storage::load_settings(&handle);
            settings.click_through = false;
            if let Ok(enabled) = storage::get_launch_on_startup() {
                settings.launch_on_startup = enabled;
            }
            *app.state::<AppRuntime>().settings.lock().unwrap() = settings.clone();

            if let Some(window) = app.get_webview_window("main") {
                window_ctrl::restore_window_state(&handle, &window);
                let _ = window.set_always_on_top(settings.always_on_top);
                let _ = window.set_skip_taskbar(settings.skip_taskbar);
            }

            let cf_manager =
                CloudflareManager::start(handle.clone(), effective_mqtt_sources(&settings));
            let _ = app.state::<AppRuntime>().cloudflare.set(cf_manager);

            let hk_manager = HotkeyManager::start(
                handle.clone(),
                HotkeyConfig {
                    enabled: settings.hotkey_enabled,
                    toggle_drawer: settings.hotkey_toggle_drawer.clone(),
                    toggle_passthrough: settings.hotkey_toggle_passthrough.clone(),
                },
            );
            let _ = app.state::<AppRuntime>().hotkeys.set(hk_manager);

            let _ = tray::setup_tray(&handle);
            window_ctrl::start_cursor_watcher(handle, runtime_for_setup);

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_system_metrics,
            register_external_agent,
            unregister_external_agent,
            load_settings,
            save_settings,
            open_settings_window,
            load_messages,
            save_messages,
            load_seen_rss_keys,
            save_seen_rss_keys,
            push_message,
            fetch_rss_feed,
            fetch_all_rss_feeds,
            fetch_okx_tickers,
            cloudflare_check_health,
            cloudflare_send_test,
            cloudflare_fetch_messages,
            get_cloudflare_status,
            reconnect_cloudflare,
            get_monitors,
            dock_window,
            update_tray_tooltip,
            snap_main_window_after_drag,
            save_window_geometry,
            get_window_geometry,
            set_always_on_top,
            set_click_through,
            set_skip_taskbar,
            update_hit_region,
            start_window_drag,
            get_cursor_physical_pos,
            drag_docked_pill,
            set_launch_on_startup,
            get_launch_on_startup,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
