use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

use crate::models::{
    default_message_categories, default_okx_tickers, GhostMessage, GhostSettings, WindowState,
};

const SETTINGS_FILE: &str = "settings.json";
const WINDOW_STATE_FILE: &str = "window_state.json";
const MESSAGES_FILE: &str = "messages.json";
const RSS_SEEN_FILE: &str = "rss_seen.json";

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("failed to resolve app_data_dir: {e}"))?;
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| format!("failed to create app_data_dir: {e}"))?;
    }
    Ok(dir)
}

pub fn migrate_settings_if_needed(settings: &mut GhostSettings) -> bool {
    let mut changed = false;
    if settings.settings_version < 3 {
        settings.auto_collapse_on_leave = true;
        changed = true;
    }
    if settings.settings_version < 4 {
        if settings.message_categories.is_empty() {
            settings.message_categories = default_message_categories();
        } else {
            settings.message_categories.retain(|c| c.id != "stock");
            for cat in &mut settings.message_categories {
                if cat.id == "news" && cat.label.trim() == "AI 新闻" {
                    cat.label = "新闻".to_string();
                }
            }
        }
        changed = true;
    }
    if settings.settings_version < 5 {
        if settings.mqtt_sources.is_empty() && !settings.cloudflare.worker_url.trim().is_empty() {
            let label = if settings.cloudflare.channel.trim().is_empty() {
                "默认 MQTT 源".to_string()
            } else {
                format!("MQTT · {}", settings.cloudflare.channel.trim())
            };
            settings
                .mqtt_sources
                .push(settings.cloudflare.to_mqtt_source("mqtt_default", &label));
        }
        settings.settings_version = 5;
        changed = true;
    }
    if settings.settings_version < 6 {
        if settings.top_panel_mode.trim().is_empty() {
            settings.top_panel_mode = "ticker".to_string();
        }
        if settings.okx_tickers.is_empty() {
            settings.okx_tickers = default_okx_tickers();
        }
        if settings.okx_poll_interval_sec == 0 {
            settings.okx_poll_interval_sec = 30;
        }
        settings.settings_version = 6;
        changed = true;
    }
    changed
}

pub fn load_settings(app: &AppHandle) -> GhostSettings {
    let Ok(dir) = data_dir(app) else {
        return GhostSettings::default();
    };
    let path = dir.join(SETTINGS_FILE);
    let mut settings = match fs::read_to_string(&path) {
        Ok(raw) => serde_json::from_str::<GhostSettings>(&raw).unwrap_or_default(),
        Err(_) => GhostSettings::default(),
    };
    if migrate_settings_if_needed(&mut settings) {
        let _ = save_settings(app, &settings);
    }
    settings
}

pub fn save_settings(app: &AppHandle, settings: &GhostSettings) -> Result<(), String> {
    let dir = data_dir(app)?;
    let path = dir.join(SETTINGS_FILE);
    let json = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("failed to serialize settings: {e}"))?;
    fs::write(path, json).map_err(|e| format!("failed to write settings: {e}"))
}

pub fn load_window_state(app: &AppHandle) -> Option<WindowState> {
    let dir = data_dir(app).ok()?;
    let path = dir.join(WINDOW_STATE_FILE);
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str::<WindowState>(&raw).ok()
}

pub fn save_window_state(app: &AppHandle, state: &WindowState) -> Result<(), String> {
    let dir = data_dir(app)?;
    let path = dir.join(WINDOW_STATE_FILE);
    let json = serde_json::to_string_pretty(state)
        .map_err(|e| format!("failed to serialize window state: {e}"))?;
    fs::write(path, json).map_err(|e| format!("failed to write window state: {e}"))
}

pub fn load_messages(app: &AppHandle) -> Option<Vec<GhostMessage>> {
    let dir = data_dir(app).ok()?;
    let path = dir.join(MESSAGES_FILE);
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str::<Vec<GhostMessage>>(&raw).ok()
}

pub fn save_messages(app: &AppHandle, messages: &[GhostMessage]) -> Result<(), String> {
    let dir = data_dir(app)?;
    let path = dir.join(MESSAGES_FILE);
    let json = serde_json::to_string_pretty(messages)
        .map_err(|e| format!("failed to serialize messages: {e}"))?;
    fs::write(path, json).map_err(|e| format!("failed to write messages: {e}"))
}

pub fn load_seen_rss_keys(app: &AppHandle) -> Vec<String> {
    let Ok(dir) = data_dir(app) else {
        return Vec::new();
    };
    let path = dir.join(RSS_SEEN_FILE);
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<String>>(&raw).unwrap_or_default()
}

pub fn save_seen_rss_keys(app: &AppHandle, keys: &[String]) -> Result<(), String> {
    let dir = data_dir(app)?;
    let path = dir.join(RSS_SEEN_FILE);
    let json = serde_json::to_string(keys)
        .map_err(|e| format!("failed to serialize seen rss keys: {e}"))?;
    fs::write(path, json).map_err(|e| format!("failed to write seen rss keys: {e}"))
}

#[cfg(target_os = "windows")]
pub fn get_launch_on_startup() -> Result<bool, String> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let run_key = hkcu
        .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run")
        .map_err(|e| format!("failed to open Run registry key: {e}"))?;
    let val: Result<String, _> = run_key.get_value("GhostDisplay");
    Ok(val.is_ok())
}

#[cfg(not(target_os = "windows"))]
pub fn get_launch_on_startup() -> Result<bool, String> {
    Ok(false)
}

#[cfg(target_os = "windows")]
pub fn set_launch_on_startup(enabled: bool) -> Result<(), String> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let run_key = hkcu
        .open_subkey_with_flags(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Run",
            KEY_READ | KEY_WRITE,
        )
        .map_err(|e| format!("failed to open Run registry key: {e}"))?;

    if enabled {
        let exe_path =
            std::env::current_exe().map_err(|e| format!("failed to resolve current_exe: {e}"))?;
        let quoted = format!("\"{}\"", exe_path.to_string_lossy());
        run_key
            .set_value("GhostDisplay", &quoted)
            .map_err(|e| format!("failed to set autostart registry value: {e}"))?;
    } else {
        match run_key.delete_value("GhostDisplay") {
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("failed to remove autostart registry value: {e}")),
        }
    }
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn set_launch_on_startup(_enabled: bool) -> Result<(), String> {
    Err("Launch on startup is only implemented on Windows".to_string())
}

#[cfg(test)]
mod tests {
    use super::migrate_settings_if_needed;
    use crate::models::{CategoryConfig, GhostSettings};

    #[test]
    fn upgrades_legacy_settings_and_preserves_current_opt_out() {
        let mut legacy = GhostSettings {
            settings_version: 2,
            auto_collapse_on_leave: false,
            message_categories: vec![
                CategoryConfig { id: "news".to_string(), label: "AI 新闻".to_string(), enabled: true },
                CategoryConfig { id: "stock".to_string(), label: "股票".to_string(), enabled: true },
                CategoryConfig { id: "custom".to_string(), label: "自定义".to_string(), enabled: true },
            ],
            ..GhostSettings::default()
        };
        assert!(migrate_settings_if_needed(&mut legacy));
        assert_eq!(legacy.settings_version, 6);
        assert!(legacy.auto_collapse_on_leave);
        assert!(!legacy.mqtt_sources.is_empty());
        assert!(!legacy.okx_tickers.is_empty());
        assert!(!legacy.message_categories.iter().any(|c| c.id == "stock"));
        assert_eq!(
            legacy
                .message_categories
                .iter()
                .find(|c| c.id == "news")
                .map(|c| c.label.as_str()),
            Some("新闻")
        );

        let mut user_disabled = GhostSettings {
            settings_version: 6,
            auto_collapse_on_leave: false,
            ..GhostSettings::default()
        };
        assert!(!migrate_settings_if_needed(&mut user_disabled));
        assert!(!user_disabled.auto_collapse_on_leave);
    }
}
