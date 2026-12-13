use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::{AUTHORIZATION, USER_AGENT};
use url::Url;

use crate::models::{CloudflareActionResult, CloudflareConfig, MqttSourceConfig};

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceStatusPayload {
    pub id: String,
    pub name: String,
    pub status: String,
    pub error: String,
    pub last_seq: u64,
    pub proxy: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudflareStatusPayload {
    pub status: String,
    pub error: String,
    pub last_seq: u64,
    pub proxy: Option<String>,
    pub sources: HashMap<String, SourceStatusPayload>,
}

pub struct CloudflareManager {
    sources_tx: watch::Sender<Vec<MqttSourceConfig>>,
    reconnect_tx: tokio::sync::mpsc::UnboundedSender<()>,
    latest_status: Arc<Mutex<CloudflareStatusPayload>>,
}

// A watch notification interrupts the live WebSocket. Suppress unchanged settings.
fn replace_changed<T: PartialEq>(current: &mut T, next: T) -> bool {
    if *current == next {
        return false;
    }
    *current = next;
    true
}

impl CloudflareManager {
    pub fn start(app: AppHandle, initial_sources: Vec<MqttSourceConfig>) -> Self {
        let (sources_tx, sources_rx) = watch::channel(initial_sources);
        let (reconnect_tx, reconnect_rx) = tokio::sync::mpsc::unbounded_channel();
        let latest_status = Arc::new(Mutex::new(CloudflareStatusPayload {
            status: "disconnected".to_string(),
            error: String::new(),
            last_seq: 0,
            proxy: None,
            sources: HashMap::new(),
        }));

        let status_ref = Arc::clone(&latest_status);
        tauri::async_runtime::spawn(async move {
            run_multi_supervisor(app, sources_rx, reconnect_rx, status_ref).await;
        });

        Self {
            sources_tx,
            reconnect_tx,
            latest_status,
        }
    }

    pub fn update_sources(&self, sources: Vec<MqttSourceConfig>) {
        self.sources_tx
            .send_if_modified(|current| replace_changed(current, sources));
    }

    pub fn trigger_reconnect(&self) {
        let _ = self.reconnect_tx.send(());
    }

    pub fn status(&self) -> CloudflareStatusPayload {
        self.latest_status
            .lock()
            .map(|g| g.clone())
            .unwrap_or(CloudflareStatusPayload {
                status: "disconnected".to_string(),
                error: String::new(),
                last_seq: 0,
                proxy: None,
                sources: HashMap::new(),
            })
    }
}

fn recompute_and_emit_status(app: &AppHandle, store: &Arc<Mutex<CloudflareStatusPayload>>) {
    let payload_opt = store.lock().ok().map(|mut guard| {
        let mut any_connected = false;
        let mut any_connecting = false;
        let mut first_error = String::new();
        let mut max_seq = 0u64;
        let mut first_proxy: Option<String> = None;

        for st in guard.sources.values() {
            max_seq = max_seq.max(st.last_seq);
            if first_proxy.is_none() && st.proxy.is_some() {
                first_proxy = st.proxy.clone();
            }
            match st.status.as_str() {
                "connected" => any_connected = true,
                "connecting" => any_connecting = true,
                "error" if first_error.is_empty() => first_error = st.error.clone(),
                _ => {}
            }
        }

        let overall = if any_connected {
            "connected"
        } else if any_connecting {
            "connecting"
        } else if !first_error.is_empty() {
            "error"
        } else {
            "disconnected"
        };

        guard.status = overall.to_string();
        guard.error = if any_connected {
            String::new()
        } else {
            first_error
        };
        guard.last_seq = max_seq;
        guard.proxy = first_proxy;
        guard.clone()
    });

    if let Some(payload) = payload_opt {
        let _ = app.emit("ghost://cloudflare-status", payload);
    }
}

fn set_source_status(
    app: &AppHandle,
    store: &Arc<Mutex<CloudflareStatusPayload>>,
    (id, name): (&str, &str),
    status: &str,
    error: String,
    last_seq: u64,
    proxy: Option<String>,
) {
    if let Ok(mut guard) = store.lock() {
        guard.sources.insert(
            id.to_string(),
            SourceStatusPayload {
                id: id.to_string(),
                name: name.to_string(),
                status: status.to_string(),
                error,
                last_seq,
                proxy,
            },
        );
    }
    recompute_and_emit_status(app, store);
}

fn emit_tagged_mqtt_message(app: &AppHandle, raw: &Value, source_id: &str, source_name: &str) {
    let mut enriched = raw.clone();
    if let Some(obj) = enriched.as_object_mut() {
        obj.insert("_mqtt_id".to_string(), Value::String(source_id.to_string()));
        obj.insert(
            "_mqtt_name".to_string(),
            Value::String(source_name.to_string()),
        );
        if obj
            .get("source")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
        {
            obj.insert("source".to_string(), Value::String(source_name.to_string()));
        }
    }
    let _ = app.emit("ghost://cloudflare-message", &enriched);
}

#[cfg(target_os = "windows")]
pub(crate) fn read_windows_system_proxy() -> Option<String> {
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let key = hkcu
        .open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings")
        .ok()?;
    let enabled: u32 = key.get_value("ProxyEnable").unwrap_or(0);
    if enabled == 0 {
        return None;
    }
    let server: String = key.get_value("ProxyServer").ok()?;
    let trimmed = server.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Format may be "127.0.0.1:4602" or "http=127.0.0.1:4602;https=127.0.0.1:4602"
    if trimmed.contains('=') {
        let mut https_entry = None;
        let mut http_entry = None;
        for part in trimmed.split(';') {
            if let Some((proto, addr)) = part.trim().split_once('=') {
                if proto.eq_ignore_ascii_case("https") {
                    https_entry = Some(addr.trim().to_string());
                } else if proto.eq_ignore_ascii_case("http") {
                    http_entry = Some(addr.trim().to_string());
                }
            }
        }
        let chosen = https_entry.or(http_entry)?;
        return Some(normalize_proxy_scheme(&chosen));
    }
    Some(normalize_proxy_scheme(trimmed))
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn read_windows_system_proxy() -> Option<String> {
    None
}

fn normalize_proxy_scheme(raw: &str) -> String {
    let t = raw.trim();
    if t.contains("://") {
        t.to_string()
    } else {
        format!("http://{t}")
    }
}

fn resolve_proxy_url(cfg: &CloudflareConfig, target_url: &Url) -> Result<Option<String>, String> {
    if target_url.scheme() != "wss" && target_url.scheme() != "https" {
        return Ok(None);
    }
    match cfg.proxy_mode.as_str() {
        "none" => Ok(None),
        "custom" => {
            let raw = cfg.proxy.trim();
            if raw.is_empty() {
                return Err("已选择自定义代理，但未填写代理地址".to_string());
            }
            let normalized = normalize_proxy_scheme(raw);
            let parsed = Url::parse(&normalized).map_err(|e| format!("代理地址格式错误: {e}"))?;
            if parsed.scheme() != "http" && parsed.scheme() != "https" {
                return Err(format!(
                    "暂不支持 {} 代理，请填写 HTTP 代理地址",
                    parsed.scheme()
                ));
            }
            Ok(Some(normalized))
        }
        _ => {
            // "system": check env vars first, then Windows Internet Settings proxy
            for var in [
                "HTTPS_PROXY",
                "https_proxy",
                "HTTP_PROXY",
                "http_proxy",
                "ALL_PROXY",
            ] {
                if let Ok(val) = std::env::var(var) {
                    let t = val.trim();
                    if !t.is_empty() {
                        let norm = normalize_proxy_scheme(t);
                        if Url::parse(&norm).is_ok() {
                            return Ok(Some(norm));
                        }
                    }
                }
            }
            Ok(read_windows_system_proxy())
        }
    }
}

fn build_ws_url(cfg: &CloudflareConfig) -> Result<Url, String> {
    let raw = cfg.worker_url.trim();
    if raw.is_empty() {
        return Err("未配置 Cloudflare Worker 地址".to_string());
    }
    let converted = if let Some(rest) = raw.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = raw.strip_prefix("http://") {
        format!("ws://{rest}")
    } else if raw.starts_with("wss://") || raw.starts_with("ws://") {
        raw.to_string()
    } else {
        format!("wss://{raw}")
    };

    let mut url = Url::parse(converted.trim_end_matches('/'))
        .map_err(|e| format!("Worker 地址格式无效: {e}"))?;
    if !url.path().ends_with("/ws") {
        let base_path = url.path().trim_end_matches('/');
        url.set_path(&format!("{base_path}/ws"));
    }

    let channel = if cfg.channel.trim().is_empty() {
        "stocks"
    } else {
        cfg.channel.trim()
    };
    let client_id = if cfg.client_id.trim().is_empty() {
        "ghostdisplay-desktop"
    } else {
        cfg.client_id.trim()
    };

    url.query_pairs_mut()
        .append_pair("channel", channel)
        .append_pair("clientId", client_id);

    Ok(url)
}

async fn connect_tcp_maybe_proxy(
    target_host: &str,
    target_port: u16,
    proxy_url: Option<&str>,
) -> Result<TcpStream, String> {
    if let Some(proxy_raw) = proxy_url {
        let p_url = Url::parse(proxy_raw).map_err(|e| format!("代理 URL 解析失败: {e}"))?;
        let p_host = p_url.host_str().ok_or("代理缺少主机名")?;
        let p_port = p_url.port_or_known_default().unwrap_or(8080);

        let mut stream = tokio::time::timeout(
            Duration::from_secs(10),
            TcpStream::connect((p_host, p_port)),
        )
        .await
        .map_err(|_| format!("连接代理超时 ({p_host}:{p_port})"))?
        .map_err(|e| format!("无法连接代理 {p_host}:{p_port}: {e}"))?;

        let connect_req = format!(
            "CONNECT {target_host}:{target_port} HTTP/1.1\r\nHost: {target_host}:{target_port}\r\nProxy-Connection: Keep-Alive\r\n\r\n"
        );
        stream
            .write_all(connect_req.as_bytes())
            .await
            .map_err(|e| format!("代理握手发送失败: {e}"))?;

        let mut buf = [0u8; 2048];
        let mut total = 0usize;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(10);

        loop {
            if tokio::time::Instant::now() > deadline {
                return Err("代理 CONNECT 响应超时".to_string());
            }
            let n = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut buf[total..]))
                .await
                .map_err(|_| "代理读取超时".to_string())?
                .map_err(|e| format!("代理读取失败: {e}"))?;
            if n == 0 {
                return Err("代理提前关闭连接".to_string());
            }
            total += n;
            if let Some(pos) = buf[..total].windows(4).position(|w| w == b"\r\n\r\n") {
                let header_str = String::from_utf8_lossy(&buf[..pos]);
                let first_line = header_str.lines().next().unwrap_or("");
                if !first_line.contains(" 200 ") && !first_line.ends_with(" 200") {
                    return Err(format!("代理隧道建立失败: {first_line}"));
                }
                return Ok(stream);
            }
            if total >= buf.len() {
                return Err("代理响应头过长".to_string());
            }
        }
    } else {
        tokio::time::timeout(
            Duration::from_secs(10),
            TcpStream::connect((target_host, target_port)),
        )
        .await
        .map_err(|_| format!("连接 {target_host}:{target_port} 超时"))?
        .map_err(|e| format!("连接 {target_host}:{target_port} 失败: {e}"))
    }
}

struct ActiveSourceWorker {
    cfg_tx: watch::Sender<MqttSourceConfig>,
    rec_tx: tokio::sync::mpsc::UnboundedSender<()>,
    handle: tauri::async_runtime::JoinHandle<()>,
}

async fn run_multi_supervisor(
    app: AppHandle,
    mut sources_rx: watch::Receiver<Vec<MqttSourceConfig>>,
    mut reconnect_rx: tokio::sync::mpsc::UnboundedReceiver<()>,
    status_store: Arc<Mutex<CloudflareStatusPayload>>,
) {
    let mut workers: HashMap<String, ActiveSourceWorker> = HashMap::new();

    loop {
        let list = sources_rx.borrow_and_update().clone();
        let wanted_ids: HashSet<String> = list.iter().map(|s| s.id.clone()).collect();

        // Stop & remove deleted sources
        let removed_ids: Vec<String> = workers
            .keys()
            .filter(|id| !wanted_ids.contains(*id))
            .cloned()
            .collect();
        for id in removed_ids {
            if let Some(w) = workers.remove(&id) {
                w.handle.abort();
            }
            if let Ok(mut guard) = status_store.lock() {
                guard.sources.remove(&id);
            }
        }

        // Update existing or spawn new source supervisors
        for src in list {
            if let Some(existing) = workers.get(&src.id) {
                existing
                    .cfg_tx
                    .send_if_modified(|current| replace_changed(current, src));
            } else {
                let source_id = src.id.clone();
                let (cfg_tx, cfg_rx) = watch::channel(src.clone());
                let (rec_tx, rec_rx) = tokio::sync::mpsc::unbounded_channel();
                let app_c = app.clone();
                let store_c = Arc::clone(&status_store);
                let handle = tauri::async_runtime::spawn(async move {
                    run_ws_supervisor(app_c, src.id, cfg_rx, rec_rx, store_c).await;
                });
                workers.insert(
                    source_id,
                    ActiveSourceWorker {
                        cfg_tx,
                        rec_tx,
                        handle,
                    },
                );
            }
        }
        recompute_and_emit_status(&app, &status_store);

        tokio::select! {
            res = sources_rx.changed() => {
                if res.is_err() { break; }
            }
            Some(_) = reconnect_rx.recv() => {
                for w in workers.values() {
                    let _ = w.rec_tx.send(());
                }
            }
        }
    }

    for (_, w) in workers {
        w.handle.abort();
    }
}

async fn run_ws_supervisor(
    app: AppHandle,
    source_id: String,
    mut config_rx: watch::Receiver<MqttSourceConfig>,
    mut reconnect_rx: tokio::sync::mpsc::UnboundedReceiver<()>,
    status_store: Arc<Mutex<CloudflareStatusPayload>>,
) {
    let mut last_seq: u64 = 0;
    let mut stream_key = None;
    let mut attempts: u32 = 0;

    loop {
        let src = config_rx.borrow_and_update().clone();
        let next_key = (
            src.worker_url.clone(),
            src.channel.clone(),
            src.client_id.clone(),
        );
        if stream_key.as_ref() != Some(&next_key) {
            last_seq = 0;
            attempts = 0;
            stream_key = Some(next_key);
        }
        let src_name = if src.name.trim().is_empty() {
            src.channel.clone()
        } else {
            src.name.clone()
        };
        let cfg = src.to_cloudflare_config();

        if !cfg.enabled {
            attempts = 0;
            set_source_status(
                &app,
                &status_store,
                (&source_id, &src_name),
                "disconnected",
                String::new(),
                last_seq,
                None,
            );
            tokio::select! {
                res = config_rx.changed() => {
                    if res.is_err() { break; }
                }
                Some(_) = reconnect_rx.recv() => {}
            }
            continue;
        }

        let ws_url = match build_ws_url(&cfg) {
            Ok(u) => u,
            Err(err) => {
                set_source_status(
                    &app,
                    &status_store,
                    (&source_id, &src_name),
                    "error",
                    err,
                    last_seq,
                    None,
                );
                tokio::select! {
                    res = config_rx.changed() => { if res.is_err() { break; } }
                    Some(_) = reconnect_rx.recv() => {}
                }
                continue;
            }
        };

        let proxy_url = match resolve_proxy_url(&cfg, &ws_url) {
            Ok(p) => p,
            Err(err) => {
                set_source_status(
                    &app,
                    &status_store,
                    (&source_id, &src_name),
                    "error",
                    err,
                    last_seq,
                    None,
                );
                tokio::select! {
                    res = config_rx.changed() => { if res.is_err() { break; } }
                    Some(_) = reconnect_rx.recv() => {}
                }
                continue;
            }
        };

        set_source_status(
            &app,
            &status_store,
            (&source_id, &src_name),
            "connecting",
            String::new(),
            last_seq,
            proxy_url.clone(),
        );

        let host = ws_url.host_str().unwrap_or_default().to_string();
        let port = ws_url.port_or_known_default().unwrap_or(443);

        let handshake = async {
            let tcp = connect_tcp_maybe_proxy(&host, port, proxy_url.as_deref()).await?;
            let mut req = ws_url
                .as_str()
                .into_client_request()
                .map_err(|e| format!("构造 WebSocket 请求失败: {e}"))?;

            req.headers_mut().insert(
                USER_AGENT,
                "GhostDisplay/1.0".parse().expect("valid UA header"),
            );

            let token = if !cfg.subscribe_token.trim().is_empty() {
                cfg.subscribe_token.trim()
            } else {
                cfg.publish_token.trim()
            };
            if !token.is_empty() {
                let auth_val = format!("Bearer {token}")
                    .parse()
                    .map_err(|e| format!("Token 格式无效: {e}"))?;
                req.headers_mut().insert(AUTHORIZATION, auth_val);
            }

            tokio_tungstenite::client_async_tls_with_config(req, tcp, None, None)
                .await
                .map_err(|e| format!("WebSocket 握手失败: {e}"))
        };
        let connect_result = tokio::select! {
            res = config_rx.changed() => {
                if res.is_err() { break; }
                continue;
            }
            Some(_) = reconnect_rx.recv() => continue,
            result = tokio::time::timeout(Duration::from_secs(20), handshake) => {
                result.unwrap_or_else(|_| Err("WebSocket 连接超时".to_string()))
            }
        };

        match connect_result {
            Ok((mut ws_stream, _resp)) => {
                attempts = 0;
                set_source_status(
                    &app,
                    &status_store,
                    (&source_id, &src_name),
                    "connected",
                    String::new(),
                    last_seq,
                    proxy_url.clone(),
                );

                // Request message replay since last_seq
                let sync_payload = json!({
                    "event": "message.sync",
                    "data": { "lastSeq": last_seq }
                })
                .to_string();
                let _ = ws_stream.send(WsMessage::Text(sync_payload.into())).await;

                if last_seq > 0 {
                    let app_clone = app.clone();
                    let cfg_clone = cfg.clone();
                    let sid_clone = source_id.clone();
                    let sname_clone = src_name.clone();
                    let min_seq = last_seq;
                    tauri::async_runtime::spawn(async move {
                        let res = fetch_recent_messages(&cfg_clone, 20).await;
                        if res.success
                            && let Some(items) = res
                                .data
                                .as_ref()
                                .and_then(|d| {
                                    d.get("data")
                                        .and_then(|x| x.get("messages").or_else(|| x.get("items")))
                                        .or_else(|| d.get("messages"))
                                })
                                .and_then(|v| v.as_array())
                        {
                            for item in items {
                                let seq = item.get("seq").and_then(|v| v.as_u64()).unwrap_or(0);
                                if seq > min_seq {
                                    emit_tagged_mqtt_message(
                                        &app_clone,
                                        item,
                                        &sid_clone,
                                        &sname_clone,
                                    );
                                }
                            }
                        }
                    });
                }

                let mut ping_interval = tokio::time::interval(Duration::from_secs(25));
                ping_interval.tick().await; // skip immediate first tick

                let mut should_exit_loop = false;

                loop {
                    tokio::select! {
                        res = config_rx.changed() => {
                            if res.is_err() {
                                should_exit_loop = true;
                            }
                            break;
                        }
                        Some(_) = reconnect_rx.recv() => {
                            break;
                        }
                        _ = ping_interval.tick() => {
                            if ws_stream.send(WsMessage::Text("ping".into())).await.is_err() {
                                break;
                            }
                        }
                        frame = ws_stream.next() => {
                            match frame {
                                Some(Ok(WsMessage::Text(txt))) => {
                                    let s = txt.trim();
                                    if s.is_empty() || s == "pong" {
                                        continue;
                                    }
                                    if let Ok(parsed) = serde_json::from_str::<Value>(s) {
                                        let event = parsed.get("event").and_then(|v| v.as_str()).unwrap_or("");
                                        if event == "message.created" {
                                            if let Some(data) = parsed.get("data") {
                                                if let Some(id) = data.get("id").and_then(|v| v.as_str()) {
                                                    let ack = json!({
                                                        "event": "message.ack",
                                                        "data": { "id": id }
                                                    }).to_string();
                                                    let _ = ws_stream.send(WsMessage::Text(ack.into())).await;
                                                }
                                                if let Some(seq) = data.get("seq").and_then(|v| v.as_u64()) {
                                                    last_seq = last_seq.max(seq);
                                                    set_source_status(&app, &status_store, (&source_id, &src_name), "connected", String::new(), last_seq, proxy_url.clone());
                                                }
                                                emit_tagged_mqtt_message(&app, data, &source_id, &src_name);
                                            }
                                        } else if event == "message.synced" {
                                            if let Some(latest) = parsed.get("data").and_then(|d| d.get("latestSeq")).and_then(|v| v.as_u64()) {
                                                last_seq = last_seq.max(latest);
                                                set_source_status(&app, &status_store, (&source_id, &src_name), "connected", String::new(), last_seq, proxy_url.clone());
                                            }
                                        } else if event == "error" {
                                            let err_msg = parsed.get("data").and_then(|d| d.get("message")).and_then(|v| v.as_str()).unwrap_or("MQTT 协议错误");
                                            set_source_status(&app, &status_store, (&source_id, &src_name), "error", err_msg.to_string(), last_seq, proxy_url.clone());
                                        }
                                    }
                                }
                                Some(Ok(WsMessage::Ping(p))) => {
                                    let _ = ws_stream.send(WsMessage::Pong(p)).await;
                                }
                                Some(Ok(WsMessage::Close(_))) | None => {
                                    break;
                                }
                                Some(Err(e)) => {
                                    set_source_status(&app, &status_store, (&source_id, &src_name), "error", format!("连接中断: {e}"), last_seq, proxy_url.clone());
                                    break;
                                }
                                _ => {}
                            }
                        }
                    }
                }

                let _ = ws_stream.close(None).await;
                if should_exit_loop {
                    break;
                }
            }
            Err(err) => {
                set_source_status(
                    &app,
                    &status_store,
                    (&source_id, &src_name),
                    "error",
                    err,
                    last_seq,
                    proxy_url.clone(),
                );
            }
        }

        // Backoff before reconnect if still enabled
        if !config_rx.borrow().enabled {
            continue;
        }
        attempts = attempts.saturating_add(1);
        let delay_ms = (2500f64 * 1.35f64.powi(attempts.min(8) as i32)).min(20000.0) as u64;

        tokio::select! {
            _ = tokio::time::sleep(Duration::from_millis(delay_ms)) => {}
            res = config_rx.changed() => {
                if res.is_err() { break; }
            }
            Some(_) = reconnect_rx.recv() => {}
        }
    }
}

fn normalize_http_base(raw_url: &str) -> Result<String, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("未配置 Cloudflare Worker 地址".to_string());
    }
    let converted = if let Some(rest) = trimmed.strip_prefix("wss://") {
        format!("https://{rest}")
    } else if let Some(rest) = trimmed.strip_prefix("ws://") {
        format!("http://{rest}")
    } else if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    Ok(converted.trim_end_matches('/').to_string())
}

pub(crate) fn build_http_client(cfg: &CloudflareConfig) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .user_agent("GhostDisplay/1.0 (CloudflareRelay)");

    match cfg.proxy_mode.as_str() {
        "none" => {
            builder = builder.no_proxy();
        }
        "custom" => {
            let raw_proxy = cfg.proxy.trim();
            if raw_proxy.is_empty() {
                return Err("已选择自定义代理，但未填写代理地址".to_string());
            }
            let normalized = normalize_proxy_scheme(raw_proxy);
            let proxy =
                reqwest::Proxy::all(&normalized).map_err(|e| format!("代理地址格式无效: {e}"))?;
            builder = builder.proxy(proxy);
        }
        _ => {
            if let Some(sys_proxy) = read_windows_system_proxy()
                && let Ok(proxy) = reqwest::Proxy::all(&sys_proxy)
            {
                builder = builder.proxy(proxy);
            }
        }
    }

    builder
        .build()
        .map_err(|e| format!("HTTP 客户端初始化失败: {e}"))
}

pub async fn check_health(cfg: &CloudflareConfig) -> CloudflareActionResult {
    let base = match normalize_http_base(&cfg.worker_url) {
        Ok(u) => u,
        Err(e) => {
            return CloudflareActionResult {
                success: false,
                message: e,
                data: None,
            };
        }
    };
    let client = match build_http_client(cfg) {
        Ok(c) => c,
        Err(e) => {
            return CloudflareActionResult {
                success: false,
                message: e,
                data: None,
            };
        }
    };

    let endpoint = format!("{base}/api/health");
    match client.get(&endpoint).send().await {
        Ok(res) => {
            let status = res.status();
            let text = res.text().await.unwrap_or_default();
            let parsed = serde_json::from_str::<Value>(&text).ok();
            if status.is_success() {
                CloudflareActionResult {
                    success: true,
                    message: "Worker 健康检查通过".to_string(),
                    data: parsed,
                }
            } else {
                CloudflareActionResult {
                    success: false,
                    message: format!("HTTP {}", status.as_u16()),
                    data: parsed,
                }
            }
        }
        Err(e) => CloudflareActionResult {
            success: false,
            message: format!("请求失败: {e}"),
            data: None,
        },
    }
}

pub async fn send_test_message(
    cfg: &CloudflareConfig,
    custom_payload: Option<Value>,
) -> CloudflareActionResult {
    let base = match normalize_http_base(&cfg.worker_url) {
        Ok(u) => u,
        Err(e) => {
            return CloudflareActionResult {
                success: false,
                message: e,
                data: None,
            };
        }
    };
    let client = match build_http_client(cfg) {
        Ok(c) => c,
        Err(e) => {
            return CloudflareActionResult {
                success: false,
                message: e,
                data: None,
            };
        }
    };

    let endpoint = format!("{base}/api/messages");
    let channel = if cfg.channel.trim().is_empty() {
        "stocks"
    } else {
        cfg.channel.trim()
    };
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    let payload = custom_payload.unwrap_or_else(|| {
        json!({
            "channel": channel,
            "source": "StockAgent",
            "type": "stock",
            "title": "股票提醒",
            "content": "NVDA 大幅下跌，请关注行情 (GhostDisplay 实时同步测试)",
            "priority": "high"
        })
    });

    let body = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_string());
    let token = cfg.publish_token.trim();
    let idempotency_key = format!("ghostdisplay-{now_ms}");

    let mut req = client
        .post(&endpoint)
        .header("Content-Type", "application/json")
        .header("Idempotency-Key", idempotency_key)
        .body(body);

    if !token.is_empty() {
        req = req.header("Authorization", format!("Bearer {token}"));
    }

    match req.send().await {
        Ok(res) => {
            let status = res.status();
            let text = res.text().await.unwrap_or_default();
            let parsed = serde_json::from_str::<Value>(&text).ok();
            if status.is_success() {
                CloudflareActionResult {
                    success: true,
                    message: "测试消息已发送至 MQTT 中转服务".to_string(),
                    data: parsed,
                }
            } else {
                let err_msg = parsed
                    .as_ref()
                    .and_then(|v| {
                        v.get("message").or_else(|| v.get("error")).and_then(|e| {
                            e.as_str()
                                .or_else(|| e.get("message").and_then(|m| m.as_str()))
                        })
                    })
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| {
                        format!(
                            "HTTP {}: {}",
                            status.as_u16(),
                            text.chars().take(120).collect::<String>()
                        )
                    });
                CloudflareActionResult {
                    success: false,
                    message: err_msg,
                    data: parsed,
                }
            }
        }
        Err(e) => CloudflareActionResult {
            success: false,
            message: format!("发送失败: {e}"),
            data: None,
        },
    }
}

pub async fn fetch_recent_messages(cfg: &CloudflareConfig, limit: usize) -> CloudflareActionResult {
    let base = match normalize_http_base(&cfg.worker_url) {
        Ok(u) => u,
        Err(e) => {
            return CloudflareActionResult {
                success: false,
                message: e,
                data: None,
            };
        }
    };
    let client = match build_http_client(cfg) {
        Ok(c) => c,
        Err(e) => {
            return CloudflareActionResult {
                success: false,
                message: e,
                data: None,
            };
        }
    };

    let channel = if cfg.channel.trim().is_empty() {
        "stocks"
    } else {
        cfg.channel.trim()
    };
    let endpoint = format!(
        "{base}/api/messages?channel={}&limit={}",
        url::form_urlencoded::byte_serialize(channel.as_bytes()).collect::<String>(),
        limit.clamp(1, 50)
    );
    let token = if !cfg.subscribe_token.trim().is_empty() {
        cfg.subscribe_token.trim()
    } else {
        cfg.publish_token.trim()
    };

    let mut req = client.get(&endpoint);
    if !token.is_empty() {
        req = req.header("Authorization", format!("Bearer {token}"));
    }

    match req.send().await {
        Ok(res) => {
            let status = res.status();
            let text = res.text().await.unwrap_or_default();
            let parsed = serde_json::from_str::<Value>(&text).ok();
            if status.is_success() {
                CloudflareActionResult {
                    success: true,
                    message: "拉取成功".to_string(),
                    data: parsed,
                }
            } else {
                CloudflareActionResult {
                    success: false,
                    message: format!("HTTP {}", status.as_u16()),
                    data: parsed,
                }
            }
        }
        Err(e) => CloudflareActionResult {
            success: false,
            message: format!("拉取失败: {e}"),
            data: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unrelated_changes_do_not_reconnect_sources() {
        let mut source = MqttSourceConfig::default();
        let mut next = source.clone();
        assert!(!replace_changed(&mut source, next.clone()));
        next.channel = "another".into();
        assert!(replace_changed(&mut source, next));
    }

    #[test]
    fn encodes_channel_and_excludes_token_from_ws_url() {
        let config = CloudflareConfig {
            worker_url: "https://example.org/relay".into(),
            channel: "alerts & news".into(),
            subscribe_token: "dummy".into(),
            ..Default::default()
        };
        let url = build_ws_url(&config).unwrap();
        assert_eq!(url.scheme(), "wss");
        assert_eq!(url.path(), "/relay/ws");
        assert_eq!(url.query_pairs().next().unwrap().1, config.channel);
        assert!(!url.as_str().contains("dummy"));
    }
}
