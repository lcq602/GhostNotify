use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use crate::storage;

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let title_item = MenuItemBuilder::with_id("tray_title", "GhostDisplay 桌面信息屏")
        .enabled(false)
        .build(app)?;
    let settings_item = MenuItemBuilder::with_id("tray_settings", "打开设置面板").build(app)?;
    let show_item = MenuItemBuilder::with_id("tray_show", "显示 / 展开信息屏").build(app)?;
    let stealth_item = MenuItemBuilder::with_id("tray_stealth", "切换隐身模式").build(app)?;
    let passthrough_item = MenuItemBuilder::with_id("tray_passthrough", "切换鼠标穿透").build(app)?;
    let rss_sync_item = MenuItemBuilder::with_id("tray_rss_sync", "立即同步 RSS 订阅").build(app)?;
    let clear_item = MenuItemBuilder::with_id("tray_clear", "全部标为已读").build(app)?;
    let clear_read_item = MenuItemBuilder::with_id("tray_clear_read", "清理已读消息").build(app)?;
    let reset_item = MenuItemBuilder::with_id("tray_reset", "重置停靠位置").build(app)?;
    let quit_item = MenuItemBuilder::with_id("tray_quit", "退出 GhostDisplay").build(app)?;

    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let sep3 = PredefinedMenuItem::separator(app)?;

    let menu = MenuBuilder::new(app)
        .items(&[
            &title_item,
            &sep1,
            &settings_item,
            &show_item,
            &stealth_item,
            &passthrough_item,
            &rss_sync_item,
            &clear_item,
            &clear_read_item,
            &sep2,
            &reset_item,
            &sep3,
            &quit_item,
        ])
        .build()?;

    let mut builder = TrayIconBuilder::with_id("ghost-tray")
        .menu(&menu)
        .tooltip("GhostDisplay - 桌面透明信息显示屏")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray_settings" => {
                open_or_focus_settings(app);
            }
            "tray_show" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.set_ignore_cursor_events(false);
                    let _ = w.set_focus();
                }
                let _ = app.emit("ghost://tray-action", "show");
            }
            "tray_stealth" => {
                let _ = app.emit("ghost://tray-action", "toggle_stealth");
            }
            "tray_passthrough" => {
                let _ = app.emit("ghost://tray-action", "toggle_click_through");
            }
            "tray_rss_sync" => {
                let _ = app.emit("ghost://rss-sync", true);
            }
            "tray_clear" => {
                let _ = app.emit("ghost://tray-action", "mark_all_read");
            }
            "tray_clear_read" => {
                let _ = app.emit("ghost://tray-action", "clear_read");
            }
            "tray_reset" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.set_ignore_cursor_events(false);
                }
                let _ = app.emit("ghost://tray-action", "reset_position");
            }
            "tray_quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                let settings = storage::load_settings(app);
                if settings.tray_left_click_action == "drawer" {
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.show();
                        let _ = w.unminimize();
                        let _ = w.set_ignore_cursor_events(false);
                    }
                    let _ = app.emit("ghost://hotkey-toggle-drawer", true);
                } else {
                    toggle_settings(app);
                }
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app)?;
    Ok(())
}

fn open_or_focus_settings(app: &AppHandle) {
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(existing) = app_handle.get_webview_window("settings") {
            let _ = existing.show();
            let _ = existing.unminimize();
            let _ = existing.set_focus();
        } else {
            let _ = tauri::WebviewWindowBuilder::new(
                &app_handle,
                "settings",
                tauri::WebviewUrl::App("index.html?view=settings".into()),
            )
            .title("GhostDisplay - 设置")
            .inner_size(880.0, 640.0)
            .min_inner_size(720.0, 520.0)
            .decorations(false)
            .transparent(false)
            .resizable(true)
            .center()
            .build();
        }
    });
}

fn toggle_settings(app: &AppHandle) {
    if let Some(existing) = app.get_webview_window("settings") {
        if existing.is_visible().unwrap_or(false) {
            let _ = existing.close();
            return;
        }
    }
    open_or_focus_settings(app);
}

pub fn update_tray_tooltip(app: &AppHandle, unread_count: usize, cf_status: &str) {
    let Some(tray) = app.tray_by_id("ghost-tray") else {
        return;
    };
    let cf_label = match cf_status {
        "connected" => "MQTT 已连接",
        "connecting" => "MQTT 连接中",
        "error" => "MQTT 异常",
        _ => "MQTT 未启用",
    };
    let text = if unread_count > 0 {
        format!("GhostDisplay · {unread_count} 条未读 · {cf_label}")
    } else {
        format!("GhostDisplay · 暂无未读 · {cf_label}")
    };
    let _ = tray.set_tooltip(Some(text));
}
