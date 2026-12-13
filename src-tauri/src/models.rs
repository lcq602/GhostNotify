use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentProcessInfo {
    pub name: String,
    pub pid: u32,
    pub cpu_usage: f32,
    pub memory_mb: f64,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemMetrics {
    pub cpu_usage: f32,
    pub cpu_cores: usize,
    pub cpu_brand: String,
    pub memory_used_bytes: u64,
    pub memory_total_bytes: u64,
    pub memory_usage: f32,
    pub gpu_supported: bool,
    pub gpu_usage: Option<f32>,
    pub gpu_name: Option<String>,
    pub gpu_vram_used_bytes: Option<u64>,
    pub gpu_vram_total_bytes: Option<u64>,
    pub active_agents: usize,
    pub detected_agents: Vec<AgentProcessInfo>,
    pub system_status: String,
    pub uptime_seconds: u64,
    pub timestamp: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct OkxTickerItemConfig {
    pub inst_id: String,
    pub label: String,
    pub enabled: bool,
}

impl Default for OkxTickerItemConfig {
    fn default() -> Self {
        Self {
            inst_id: "BTC-USDT".to_string(),
            label: "BTC".to_string(),
            enabled: true,
        }
    }
}

pub fn default_okx_tickers() -> Vec<OkxTickerItemConfig> {
    vec![
        OkxTickerItemConfig {
            inst_id: "BTC-USDT".to_string(),
            label: "BTC".to_string(),
            enabled: true,
        },
        OkxTickerItemConfig {
            inst_id: "ETH-USDT".to_string(),
            label: "ETH".to_string(),
            enabled: true,
        },
        OkxTickerItemConfig {
            inst_id: "SOL-USDT".to_string(),
            label: "SOL".to_string(),
            enabled: true,
        },
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OkxTickerQuote {
    pub inst_id: String,
    pub label: String,
    pub last: f64,
    pub open_24h: f64,
    pub high_24h: f64,
    pub low_24h: f64,
    pub vol_24h: f64,
    pub vol_ccy_24h: f64,
    pub sod_utc8: f64,
    pub change_24h_pct: f64,
    pub change_utc8_pct: f64,
    pub ts: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OkxMarketSnapshot {
    pub quotes: Vec<OkxTickerQuote>,
    pub fetched_at: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RssFeedConfig {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default = "default_rss_category")]
    pub category: String,
    #[serde(default = "default_rss_priority")]
    pub priority: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_rss_category() -> String {
    "news".to_string()
}

fn default_rss_priority() -> String {
    "normal".to_string()
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RssFetchResult {
    pub feed_id: String,
    pub feed_title: Option<String>,
    pub messages: Vec<GhostMessage>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct CloudflareConfig {
    pub enabled: bool,
    pub worker_url: String,
    pub channel: String,
    pub client_id: String,
    pub proxy_mode: String, // "system" | "custom" | "none"
    pub proxy: String,
    pub publish_token: String,
    pub subscribe_token: String,
}

impl Default for CloudflareConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            worker_url: String::new(),
            channel: "stocks".to_string(),
            client_id: "ghostdisplay-desktop".to_string(),
            proxy_mode: "system".to_string(),
            proxy: String::new(),
            publish_token: String::new(),
            subscribe_token: String::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct MqttSourceConfig {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub worker_url: String,
    pub channel: String,
    pub client_id: String,
    pub proxy_mode: String,
    pub proxy: String,
    pub publish_token: String,
    pub subscribe_token: String,
}

impl Default for MqttSourceConfig {
    fn default() -> Self {
        CloudflareConfig::default().to_mqtt_source("mqtt_default", "默认 MQTT 源")
    }
}

impl MqttSourceConfig {
    pub fn to_cloudflare_config(&self) -> CloudflareConfig {
        CloudflareConfig {
            enabled: self.enabled,
            worker_url: self.worker_url.clone(),
            channel: self.channel.clone(),
            client_id: self.client_id.clone(),
            proxy_mode: self.proxy_mode.clone(),
            proxy: self.proxy.clone(),
            publish_token: self.publish_token.clone(),
            subscribe_token: self.subscribe_token.clone(),
        }
    }
}

impl CloudflareConfig {
    pub fn to_mqtt_source(&self, id: &str, name: &str) -> MqttSourceConfig {
        MqttSourceConfig {
            id: id.to_string(),
            name: name.to_string(),
            enabled: self.enabled,
            worker_url: self.worker_url.clone(),
            channel: self.channel.clone(),
            client_id: self.client_id.clone(),
            proxy_mode: self.proxy_mode.clone(),
            proxy: self.proxy.clone(),
            publish_token: self.publish_token.clone(),
            subscribe_token: self.subscribe_token.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudflareActionResult {
    pub success: bool,
    pub message: String,
    pub data: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CategoryConfig {
    pub id: String,
    pub label: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

pub fn default_message_categories() -> Vec<CategoryConfig> {
    vec![
        CategoryConfig {
            id: "agent".to_string(),
            label: "Agent".to_string(),
            enabled: true,
        },
        CategoryConfig {
            id: "news".to_string(),
            label: "新闻".to_string(),
            enabled: true,
        },
        CategoryConfig {
            id: "dev".to_string(),
            label: "开发".to_string(),
            enabled: true,
        },
        CategoryConfig {
            id: "system".to_string(),
            label: "系统".to_string(),
            enabled: true,
        },
        CategoryConfig {
            id: "custom".to_string(),
            label: "自定义".to_string(),
            enabled: true,
        },
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct GhostSettings {
    pub settings_version: u32,
    pub theme: String,
    pub glass_opacity: f32,
    pub glass_blur: u32,
    pub accent_color: String,
    pub font_family: String,
    pub font_size: u32,
    pub sound_enabled: bool,
    pub auto_read_duration_sec: u32,
    pub auto_hide: bool,
    pub auto_hide_delay_sec: u32,
    pub auto_expand_drawer: bool,
    pub auto_collapse_on_leave: bool,
    pub dock_edge: String,
    pub target_monitor: String,
    pub drawer_offset_ratio: f32,
    pub tray_left_click_action: String, // "settings" | "drawer"
    pub hotkey_enabled: bool,
    pub hotkey_toggle_drawer: String,
    pub hotkey_toggle_passthrough: String,
    pub always_on_top: bool,
    pub click_through: bool,
    pub alt_hover_override: bool,
    pub dim_on_blur: bool,
    pub skip_taskbar: bool,
    pub max_visible_messages: usize,
    pub refresh_interval_ms: u32,
    pub launch_on_startup: bool,
    pub cloudflare: CloudflareConfig,
    pub ws_endpoint: String,
    pub ws_auto_connect: bool,
    pub http_endpoint: String,
    pub http_poll_interval_sec: u32,
    pub rss_feeds: Vec<RssFeedConfig>,
    pub rss_poll_interval_min: u32,
    pub rss_max_items_per_feed: usize,
    pub message_categories: Vec<CategoryConfig>,
    pub mqtt_sources: Vec<MqttSourceConfig>,
    pub top_panel_mode: String, // today | ticker | system | inbox
    pub focus_until: u64,
    pub compact_list: bool,
    pub okx_tickers: Vec<OkxTickerItemConfig>,
    pub okx_poll_interval_sec: u32,
    pub okx_change_basis: String, // "24h" | "utc8"
    pub okx_color_scheme: String, // "green_up" | "red_up"
    pub okx_show_high_low: bool,
    pub okx_show_volume: bool,
    pub okx_show_open: bool,
}

impl Default for GhostSettings {
    fn default() -> Self {
        let default_cf = CloudflareConfig::default();
        Self {
            settings_version: 6,
            theme: "obsidian".to_string(),
            glass_opacity: 0.9,
            glass_blur: 22,
            accent_color: "#74a9f5".to_string(),
            font_family: "Segoe UI Variable".to_string(),
            font_size: 13,
            sound_enabled: true,
            auto_read_duration_sec: 0,
            auto_hide: false,
            auto_hide_delay_sec: 12,
            auto_expand_drawer: true,
            auto_collapse_on_leave: true,
            dock_edge: "right".to_string(),
            target_monitor: "auto".to_string(),
            drawer_offset_ratio: 0.5,
            tray_left_click_action: "settings".to_string(),
            hotkey_enabled: true,
            hotkey_toggle_drawer: "Alt+G".to_string(),
            hotkey_toggle_passthrough: "Alt+Shift+P".to_string(),
            always_on_top: true,
            click_through: false,
            alt_hover_override: true,
            dim_on_blur: true,
            skip_taskbar: true,
            max_visible_messages: 12,
            refresh_interval_ms: 2000,
            launch_on_startup: false,
            cloudflare: default_cf.clone(),
            ws_endpoint: String::new(),
            ws_auto_connect: false,
            http_endpoint: String::new(),
            http_poll_interval_sec: 15,
            rss_feeds: Vec::new(),
            rss_poll_interval_min: 15,
            rss_max_items_per_feed: 5,
            message_categories: default_message_categories(),
            mqtt_sources: vec![default_cf.to_mqtt_source("mqtt_default", "默认 MQTT 源")],
            top_panel_mode: "today".to_string(),
            focus_until: 0,
            compact_list: false,
            okx_tickers: default_okx_tickers(),
            okx_poll_interval_sec: 30,
            okx_change_basis: "24h".to_string(),
            okx_color_scheme: "green_up".to_string(),
            okx_show_high_low: true,
            okx_show_volume: false,
            okx_show_open: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub monitor_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EdgeSnapResult {
    pub busy: bool,
    pub edge: String,
    pub offset_ratio: f32,
    pub state: Option<WindowState>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MonitorInfo {
    pub name: Option<String>,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub work_x: i32,
    pub work_y: i32,
    pub work_width: u32,
    pub work_height: u32,
    pub scale_factor: f64,
    pub is_primary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InteractiveRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct HitRegionConfig {
    pub mode: String, // "expanded" | "collapsed" | "stealth" | "passthrough"
    pub dock_edge: String,
    pub alt_override: bool,
    pub rects: Vec<InteractiveRect>,
    pub escape_rects: Vec<InteractiveRect>,
}

impl Default for HitRegionConfig {
    fn default() -> Self {
        Self {
            mode: "expanded".to_string(),
            dock_edge: "right".to_string(),
            alt_override: true,
            rects: Vec::new(),
            escape_rects: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GhostMessage {
    pub id: String,
    pub title: String,
    pub content: String,
    pub source: String,
    pub category: String,
    pub priority: String,
    pub timestamp: u64,
    pub read: bool,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub snoozed_until: u64,
    #[serde(default)]
    pub images: Vec<String>,
    #[serde(default)]
    pub metadata: Option<Value>,
}
