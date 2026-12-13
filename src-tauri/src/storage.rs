use crate::models::{
    GhostMessage, GhostSettings, WindowState, default_message_categories, default_okx_tickers,
};
use serde::Serialize;
use std::fs;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use tempfile::NamedTempFile;

// Keep the previous file intact if serialization, flushing, or replacement fails.
fn write_json(path: &Path, data: &(impl Serialize + ?Sized)) -> Result<(), String> {
    let parent = path.parent().ok_or("缺少存储目录")?;
    let mut tmp = NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    {
        let mut writer = BufWriter::new(tmp.as_file_mut());
        serde_json::to_writer(&mut writer, data).map_err(|e| e.to_string())?;
        writer.flush().map_err(|e| e.to_string())?;
    }
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(path)
        .map_err(|e| format!("保存 {} 失败: {e}", path.display()))?;
    Ok(())
}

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

fn parse_settings(raw: &str) -> Option<GhostSettings> {
    let mut data: serde_json::Value = serde_json::from_str(raw).ok()?;
    let map = data.as_object_mut()?;
    // A pre-versioned file must not inherit today's schema version or sample source.
    map.entry("settings_version").or_insert(0.into());
    if !map.contains_key("mqtt_sources")
        && map
            .get("cloudflare")
            .and_then(|cfg| cfg.get("worker_url"))
            .and_then(|url| url.as_str())
            .is_some_and(|url| !url.trim().is_empty())
    {
        map.insert("mqtt_sources".into(), serde_json::json!([]));
    }
    serde_json::from_value(data).ok()
}

pub fn load_settings(app: &AppHandle) -> GhostSettings {
    let Ok(dir) = data_dir(app) else {
        return GhostSettings::default();
    };
    let path = dir.join(SETTINGS_FILE);
    let mut settings = match fs::read_to_string(&path) {
        Ok(raw) => parse_settings(&raw).unwrap_or_default(),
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
    write_json(&path, settings)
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
    write_json(&path, state)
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
    write_json(&path, messages)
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
    write_json(&path, keys)
}

#[cfg(target_os = "windows")]
pub fn get_launch_on_startup() -> Result<bool, String> {
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;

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
    use winreg::RegKey;
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};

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
    use super::{migrate_settings_if_needed, parse_settings, write_json};
    use crate::models::{CategoryConfig, GhostSettings};

    #[test]
    fn migrates_missing_version_and_legacy_relay() {
        let raw = r#"{"cloudflare":{"worker_url":"https://relay.example","channel":"dev","enabled":true}}"#;
        let mut settings = parse_settings(raw).unwrap();
        assert!(migrate_settings_if_needed(&mut settings));
        assert_eq!(settings.mqtt_sources[0].channel, "dev");
        assert!(settings.mqtt_sources[0].enabled);
        assert!(!migrate_settings_if_needed(&mut settings));
        assert!(parse_settings(r#"{"theme":"slate"}"#).is_some());
    }

    #[test]
    fn replaces_only_complete_json_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.json");
        write_json(&path, &[1]).unwrap();
        write_json(&path, &[2, 3]).unwrap();
        let invalid = std::collections::HashMap::from([((1, 2), 3)]);
        assert!(write_json(&path, &invalid).is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), "[2,3]");
        assert_eq!(dir.path().read_dir().unwrap().count(), 1);
    }

    #[test]
    fn upgrades_legacy_settings_and_preserves_current_opt_out() {
        let mut legacy = GhostSettings {
            settings_version: 2,
            auto_collapse_on_leave: false,
            message_categories: vec![
                CategoryConfig {
                    id: "news".to_string(),
                    label: "AI 新闻".to_string(),
                    enabled: true,
                },
                CategoryConfig {
                    id: "stock".to_string(),
                    label: "股票".to_string(),
                    enabled: true,
                },
                CategoryConfig {
                    id: "custom".to_string(),
                    label: "自定义".to_string(),
                    enabled: true,
                },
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
