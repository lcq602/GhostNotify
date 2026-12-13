use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::models::{EdgeSnapResult, HitRegionConfig, MonitorInfo, WindowState};
use crate::storage;

#[cfg(target_os = "windows")]
mod win32 {
    #[repr(C)]
    pub struct Point {
        pub x: i32,
        pub y: i32,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        pub fn GetCursorPos(lp_point: *mut Point) -> i32;
        pub fn GetAsyncKeyState(v_key: i32) -> i16;
    }

    pub const VK_LBUTTON: i32 = 0x01;
    pub const VK_MENU: i32 = 0x12;

    pub fn cursor_pos() -> Option<(i32, i32)> {
        let mut pt = Point { x: 0, y: 0 };
        let ok = unsafe { GetCursorPos(&mut pt) };
        if ok != 0 { Some((pt.x, pt.y)) } else { None }
    }

    pub fn is_alt_pressed() -> bool {
        let state = unsafe { GetAsyncKeyState(VK_MENU) };
        (state as u16 & 0x8000) != 0
    }

    pub fn is_left_button_down() -> bool {
        let state = unsafe { GetAsyncKeyState(VK_LBUTTON) };
        (state as u16 & 0x8000) != 0
    }
}

#[cfg(not(target_os = "windows"))]
mod win32 {
    pub fn cursor_pos() -> Option<(i32, i32)> {
        None
    }
    pub fn is_alt_pressed() -> bool {
        false
    }
    pub fn is_left_button_down() -> bool {
        false
    }
}

pub struct WindowRuntimeState {
    pub hit_region: Mutex<HitRegionConfig>,
    pub current_click_through: AtomicBool,
}

impl WindowRuntimeState {
    pub fn new() -> Self {
        Self {
            hit_region: Mutex::new(HitRegionConfig::default()),
            current_click_through: AtomicBool::new(false),
        }
    }
}

pub fn get_monitors_info(window: &WebviewWindow) -> Vec<MonitorInfo> {
    let primary_name = window
        .primary_monitor()
        .ok()
        .flatten()
        .and_then(|m| m.name().cloned());

    let monitors = window.available_monitors().unwrap_or_default();
    monitors
        .into_iter()
        .enumerate()
        .map(|(idx, m)| {
            let name = m.name().cloned();
            let pos = m.position();
            let size = m.size();
            let work = m.work_area();
            let is_primary = match (&primary_name, &name) {
                (Some(pn), Some(n)) => pn == n,
                _ => idx == 0,
            };
            MonitorInfo {
                name,
                x: pos.x,
                y: pos.y,
                width: size.width,
                height: size.height,
                work_x: work.position.x,
                work_y: work.position.y,
                work_width: work.size.width,
                work_height: work.size.height,
                scale_factor: m.scale_factor(),
                is_primary,
            }
        })
        .collect()
}

pub fn restore_window_state(app: &AppHandle, window: &WebviewWindow) {
    let monitors = get_monitors_info(window);
    let settings = storage::load_settings(app);
    let preferred_mon = settings.target_monitor.trim();

    if let Some(saved) = storage::load_window_state(app)
        && saved.width >= 360
        && saved.height >= 420
        && saved.x > -10000
        && saved.y > -10000
    {
        let clamped_w = saved.width.clamp(360, 1200);
        let clamped_h = saved.height.clamp(420, 1400);

        // Pick preferred monitor (if specified), or monitor containing saved center, or primary
        let center_x = saved.x + (clamped_w as i32 / 2);
        let center_y = saved.y + (clamped_h as i32 / 2);
        let target_monitor = (!preferred_mon.is_empty() && preferred_mon != "auto")
            .then(|| {
                monitors
                    .iter()
                    .find(|m| m.name.as_deref() == Some(preferred_mon))
            })
            .flatten()
            .or_else(|| {
                monitors.iter().find(|m| {
                    center_x >= m.work_x
                        && center_x <= m.work_x + m.work_width as i32
                        && center_y >= m.work_y
                        && center_y <= m.work_y + m.work_height as i32
                })
            })
            .or_else(|| monitors.iter().find(|m| m.is_primary))
            .or_else(|| monitors.first());

        if let Some(mon) = target_monitor {
            let final_w = clamped_w.min(mon.work_width.saturating_sub(16).max(360));
            let final_h = clamped_h.min(mon.work_height.saturating_sub(16).max(420));
            let max_x = mon.work_x + (mon.work_width as i32 - final_w as i32).max(0);
            let max_y = mon.work_y + (mon.work_height as i32 - final_h as i32).max(0);
            let x = saved.x.clamp(mon.work_x, max_x);
            let y = saved.y.clamp(mon.work_y, max_y);
            let _ = window.set_size(PhysicalSize::new(final_w, final_h));
            let _ = window.set_position(PhysicalPosition::new(x, y));
            return;
        }
    }

    // Default placement: flush against right edge of target/primary monitor work area
    let target_mon = (!preferred_mon.is_empty() && preferred_mon != "auto")
        .then(|| {
            monitors
                .iter()
                .find(|m| m.name.as_deref() == Some(preferred_mon))
        })
        .flatten()
        .or_else(|| monitors.iter().find(|m| m.is_primary))
        .or_else(|| monitors.first());
    if let Some(mon) = target_mon {
        let scale = mon.scale_factor.max(1.0);
        let w = ((420.0 * scale).round() as u32).min(mon.work_width.saturating_sub(24).max(360));
        let h = ((640.0 * scale).round() as u32).min(mon.work_height.saturating_sub(24).max(420));
        let x = mon.work_x + (mon.work_width as i32 - w as i32).max(0);
        let y = mon.work_y + ((mon.work_height as i32 - h as i32) / 2).max(0);
        let _ = window.set_size(PhysicalSize::new(w, h));
        let _ = window.set_position(PhysicalPosition::new(x, y));
    }
}

pub fn capture_and_save_window_state(
    app: &AppHandle,
    window: &WebviewWindow,
) -> Result<WindowState, String> {
    if window.is_minimized().unwrap_or(false) {
        return Err("window is minimized".to_string());
    }
    let pos = window
        .outer_position()
        .map_err(|e| format!("failed to read outer_position: {e}"))?;
    let size = window
        .outer_size()
        .map_err(|e| format!("failed to read outer_size: {e}"))?;
    if pos.x < -10000 || pos.y < -10000 || size.width < 360 || size.height < 420 {
        return Err("ignoring invalid window geometry".to_string());
    }
    let monitor_name = window
        .current_monitor()
        .ok()
        .flatten()
        .and_then(|m| m.name().cloned());

    let state = WindowState {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
        monitor_name,
    };
    storage::save_window_state(app, &state)?;
    Ok(state)
}

pub fn get_cursor_physical_pos() -> Result<(i32, i32), String> {
    win32::cursor_pos().ok_or_else(|| "cursor position unavailable".to_string())
}

pub fn drag_docked_pill_step(
    window: &WebviewWindow,
    edge: &str,
    start_ratio: f32,
    start_cx: i32,
    start_cy: i32,
    preferred_monitor: Option<&str>,
) -> Result<f32, String> {
    if edge == "floating" {
        return Ok(start_ratio.clamp(0.0, 1.0));
    }
    let (cx, cy) = get_cursor_physical_pos()?;
    let pref = preferred_monitor.map(str::trim).unwrap_or("");
    let monitor = if !pref.is_empty() && pref != "auto" {
        window
            .available_monitors()
            .unwrap_or_default()
            .into_iter()
            .find(|m| m.name().map(|n| n.as_str()) == Some(pref))
            .or_else(|| window.current_monitor().ok().flatten())
            .or_else(|| window.primary_monitor().ok().flatten())
    } else {
        window
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| window.primary_monitor().ok().flatten())
    }
    .ok_or_else(|| "no monitor detected".to_string())?;

    let work = monitor.work_area();
    let scale = monitor.scale_factor().max(0.5);
    let is_horizontal = matches!(edge, "top" | "bottom");
    // Must match MessageIndicator / computeStealthPillRect CSS end margin (60px horizontal / 56px vertical)
    let margin_px = ((if is_horizontal { 60.0 } else { 56.0 }) * scale).round() as i32;
    let total_span = if is_horizontal {
        work.size.width as i32
    } else {
        work.size.height as i32
    };
    let usable_span = (total_span - 2 * margin_px).max(1) as f32;
    let delta = if is_horizontal {
        (cx - start_cx) as f32
    } else {
        (cy - start_cy) as f32
    };
    let next_ratio = (start_ratio + delta / usable_span).clamp(0.0, 1.0);
    let _ = dock_to_edge(window, edge, next_ratio, preferred_monitor)?;
    Ok((next_ratio * 1000.0).round() / 1000.0)
}

pub fn dock_to_edge(
    window: &WebviewWindow,
    edge: &str,
    offset_ratio: f32,
    preferred_monitor: Option<&str>,
) -> Result<WindowState, String> {
    let pref = preferred_monitor.map(str::trim).unwrap_or("");
    let monitor = if !pref.is_empty() && pref != "auto" {
        window
            .available_monitors()
            .unwrap_or_default()
            .into_iter()
            .find(|m| m.name().map(|n| n.as_str()) == Some(pref))
            .or_else(|| window.current_monitor().ok().flatten())
            .or_else(|| window.primary_monitor().ok().flatten())
    } else {
        window
            .current_monitor()
            .ok()
            .flatten()
            .or_else(|| window.primary_monitor().ok().flatten())
    }
    .ok_or_else(|| "no monitor detected".to_string())?;

    let work = monitor.work_area();
    let size = window
        .outer_size()
        .map_err(|e| format!("failed to read outer_size: {e}"))?;

    let w = size.width as i32;
    let h = size.height as i32;
    let ratio = offset_ratio.clamp(0.0, 1.0);

    let (x, y) = match edge {
        "left" => {
            let max_y = (work.size.height as i32 - h).max(0);
            (
                work.position.x,
                work.position.y + (max_y as f32 * ratio).round() as i32,
            )
        }
        "right" => {
            let max_y = (work.size.height as i32 - h).max(0);
            (
                work.position.x + work.size.width as i32 - w,
                work.position.y + (max_y as f32 * ratio).round() as i32,
            )
        }
        "top" => {
            let max_x = (work.size.width as i32 - w).max(0);
            (
                work.position.x + (max_x as f32 * ratio).round() as i32,
                work.position.y,
            )
        }
        "bottom" => {
            let max_x = (work.size.width as i32 - w).max(0);
            (
                work.position.x + (max_x as f32 * ratio).round() as i32,
                work.position.y + work.size.height as i32 - h,
            )
        }
        _ => {
            // floating: keep inside work area
            let pos = window.outer_position().unwrap_or(PhysicalPosition::new(
                work.position.x + ((work.size.width as i32 - w) / 2).max(0),
                work.position.y + ((work.size.height as i32 - h) / 2).max(0),
            ));
            (pos.x, pos.y)
        }
    };

    window
        .set_position(PhysicalPosition::new(x, y))
        .map_err(|e| format!("failed to set position: {e}"))?;

    Ok(WindowState {
        x,
        y,
        width: size.width,
        height: size.height,
        monitor_name: monitor.name().cloned(),
    })
}

pub fn compute_snap_decision(
    (pos_x, pos_y, w, h): (i32, i32, i32, i32),
    (work_x, work_y, work_w, work_h): (i32, i32, i32, i32),
    scale: f64,
    current_edge: &str,
    current_ratio: f32,
) -> (String, i32, i32, f32) {
    let snap_px = (34.0 * scale.max(0.5)).round() as i32;
    let detach_px = (52.0 * scale.max(0.5)).round() as i32;

    let work_right = work_x + work_w;
    let work_bottom = work_y + work_h;

    let max_x = (work_w - w).max(0);
    let max_y = (work_h - h).max(0);
    let clamped_x = pos_x.clamp(work_x, work_x + max_x);
    let clamped_y = pos_y.clamp(work_y, work_y + max_y);

    let dist_left = (pos_x - work_x).max(0);
    let dist_right = (work_right - (pos_x + w)).max(0);
    let dist_top = (pos_y - work_y).max(0);
    let dist_bottom = (work_bottom - (pos_y + h)).max(0);

    let candidates = [
        ("right", dist_right),
        ("left", dist_left),
        ("top", dist_top),
        ("bottom", dist_bottom),
    ];

    let nearest = candidates
        .iter()
        .min_by_key(|(_, d)| *d)
        .copied()
        .unwrap_or(("floating", detach_px + 1));

    if nearest.1 <= snap_px {
        let (nx, ny) = match nearest.0 {
            "left" => (work_x, clamped_y),
            "right" => (work_right - w, clamped_y),
            "top" => (clamped_x, work_y),
            "bottom" => (clamped_x, work_bottom - h),
            _ => (clamped_x, clamped_y),
        };
        let r = match nearest.0 {
            "left" | "right" => {
                if max_y > 0 {
                    ((ny - work_y) as f32 / max_y as f32).clamp(0.0, 1.0)
                } else {
                    0.5
                }
            }
            "top" | "bottom" => {
                if max_x > 0 {
                    ((nx - work_x) as f32 / max_x as f32).clamp(0.0, 1.0)
                } else {
                    0.5
                }
            }
            _ => current_ratio,
        };
        (nearest.0.to_string(), nx, ny, r)
    } else if nearest.1 >= detach_px {
        ("floating".to_string(), pos_x, pos_y, current_ratio)
    } else {
        (current_edge.to_string(), pos_x, pos_y, current_ratio)
    }
}

pub fn snap_to_nearby_edge(
    app: &AppHandle,
    window: &WebviewWindow,
    current_edge: &str,
    current_ratio: f32,
) -> Result<EdgeSnapResult, String> {
    if win32::is_left_button_down() {
        return Ok(EdgeSnapResult {
            busy: true,
            edge: current_edge.to_string(),
            offset_ratio: current_ratio,
            state: None,
        });
    }

    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
        .ok_or_else(|| "no monitor detected".to_string())?;

    let work = monitor.work_area();
    let pos = window
        .outer_position()
        .map_err(|e| format!("failed to read outer_position: {e}"))?;
    let size = window
        .outer_size()
        .map_err(|e| format!("failed to read outer_size: {e}"))?;

    if size.width < 360 || size.height < 420 {
        return Err("ignoring invalid window size".to_string());
    }

    let scale = monitor.scale_factor().max(0.5);
    let (target_edge, final_x, final_y, ratio) = compute_snap_decision(
        (pos.x, pos.y, size.width as i32, size.height as i32),
        (
            work.position.x,
            work.position.y,
            work.size.width as i32,
            work.size.height as i32,
        ),
        scale,
        current_edge,
        current_ratio,
    );

    if (final_x, final_y) != (pos.x, pos.y) {
        let _ = window.set_position(PhysicalPosition::new(final_x, final_y));
    }

    let saved_state = WindowState {
        x: final_x,
        y: final_y,
        width: size.width,
        height: size.height,
        monitor_name: monitor.name().cloned(),
    };
    let _ = storage::save_window_state(app, &saved_state);

    Ok(EdgeSnapResult {
        busy: false,
        edge: target_edge,
        offset_ratio: ratio,
        state: Some(saved_state),
    })
}

pub fn apply_click_through_flag(
    window: &WebviewWindow,
    runtime: &WindowRuntimeState,
    ignore: bool,
) -> Result<(), String> {
    let prev = runtime.current_click_through.load(Ordering::Relaxed);
    if prev != ignore {
        window
            .set_ignore_cursor_events(ignore)
            .map_err(|e| format!("set_ignore_cursor_events failed: {e}"))?;
        runtime
            .current_click_through
            .store(ignore, Ordering::Relaxed);
    }
    Ok(())
}

pub fn start_cursor_watcher(app: AppHandle, runtime: Arc<WindowRuntimeState>) {
    thread::Builder::new()
        .name("ghost-cursor-watcher".to_string())
        .spawn(move || {
            let mut last_wake_emit = Instant::now() - Duration::from_secs(10);
            let mut last_left_emit = Instant::now() - Duration::from_secs(10);
            let mut last_inside_expanded_at = Instant::now();
            let mut collapsed_drag_active = false;
            let mut prev_mode = String::new();
            let mut next_sleep_ms: u64 = 60;

            loop {
                thread::sleep(Duration::from_millis(next_sleep_ms));
                next_sleep_ms = 60;

                let Some(window) = app.get_webview_window("main") else {
                    continue;
                };
                if !window.is_visible().unwrap_or(true) {
                    continue;
                }

                let Some((cx, cy)) = win32::cursor_pos() else {
                    continue;
                };
                let Ok(win_pos) = window.outer_position() else {
                    continue;
                };
                let Ok(win_size) = window.outer_size() else {
                    continue;
                };
                let scale = window.scale_factor().unwrap_or(1.0).max(0.5);

                let config = runtime
                    .hit_region
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_default();

                if config.mode != prev_mode {
                    prev_mode = config.mode.clone();
                    last_inside_expanded_at = Instant::now();
                }

                let rel_x = (cx - win_pos.x) as f64 / scale;
                let rel_y = (cy - win_pos.y) as f64 / scale;
                let win_w = win_size.width as f64 / scale;
                let win_h = win_size.height as f64 / scale;

                // Small 4px bleed on the docked edge prevents DPI rounding from missing the screen border
                let edge_bleed = 4.0;
                let in_window_edge = match config.dock_edge.as_str() {
                    "right" => {
                        rel_x >= 0.0
                            && rel_x <= (win_w + edge_bleed)
                            && rel_y >= -edge_bleed
                            && rel_y <= (win_h + edge_bleed)
                    }
                    "left" => {
                        rel_x >= -edge_bleed
                            && rel_x <= win_w
                            && rel_y >= -edge_bleed
                            && rel_y <= (win_h + edge_bleed)
                    }
                    "top" => {
                        rel_x >= -edge_bleed
                            && rel_x <= (win_w + edge_bleed)
                            && rel_y >= -edge_bleed
                            && rel_y <= win_h
                    }
                    "bottom" => {
                        rel_x >= -edge_bleed
                            && rel_x <= (win_w + edge_bleed)
                            && rel_y >= 0.0
                            && rel_y <= (win_h + edge_bleed)
                    }
                    _ => rel_x >= 0.0 && rel_x <= win_w && rel_y >= 0.0 && rel_y <= win_h,
                };
                let in_window = rel_x >= 0.0 && rel_x <= win_w && rel_y >= 0.0 && rel_y <= win_h;
                let alt_override = config.alt_override && win32::is_alt_pressed();

                let inside_rects = |pad: f64| -> bool {
                    if !in_window_edge {
                        return false;
                    }
                    if config.rects.is_empty() {
                        return in_window;
                    }
                    config.rects.iter().any(|r| {
                        rel_x >= (r.x - pad)
                            && rel_x <= (r.x + r.width + pad)
                            && rel_y >= (r.y - pad)
                            && rel_y <= (r.y + r.height + pad)
                    })
                };

                let inside_escape_rects = |pad: f64| -> bool {
                    if !in_window || config.escape_rects.is_empty() {
                        return false;
                    }
                    config.escape_rects.iter().any(|r| {
                        rel_x >= (r.x - pad)
                            && rel_x <= (r.x + r.width + pad)
                            && rel_y >= (r.y - pad)
                            && rel_y <= (r.y + r.height + pad)
                    })
                };

                let at_dock_edge_strip = || -> bool {
                    if !in_window_edge {
                        return false;
                    }
                    let strip = 14.0;
                    match config.dock_edge.as_str() {
                        "right" => rel_x >= (win_w - strip),
                        "left" => rel_x <= strip,
                        "top" => rel_y <= strip,
                        "bottom" => rel_y >= (win_h - strip),
                        _ => false,
                    }
                };

                let inside_pill_exact = || -> bool {
                    if !in_window_edge || config.rects.is_empty() {
                        return false;
                    }
                    // Allow 3px bleed ONLY on the screen-border side of the docked edge so DPI rounding never misses the pill,
                    // while keeping strict 0px bounds on all other sides so nearby cursor movement does not trigger.
                    let (pad_left, pad_right, pad_top, pad_bottom) = match config.dock_edge.as_str()
                    {
                        "right" => (0.0, 3.0, 0.0, 0.0),
                        "left" => (3.0, 0.0, 0.0, 0.0),
                        "top" => (0.0, 0.0, 3.0, 0.0),
                        "bottom" => (0.0, 0.0, 0.0, 3.0),
                        _ => (0.0, 0.0, 0.0, 0.0),
                    };
                    config.rects.iter().any(|r| {
                        rel_x >= (r.x - pad_left)
                            && rel_x <= (r.x + r.width + pad_right)
                            && rel_y >= (r.y - pad_top)
                            && rel_y <= (r.y + r.height + pad_bottom)
                    })
                };

                let should_ignore = match config.mode.as_str() {
                    "passthrough" => {
                        collapsed_drag_active = false;
                        !((alt_override && in_window) || inside_escape_rects(3.0))
                    }
                    "stealth" => {
                        collapsed_drag_active = false;
                        let hit_stealth_target = if !config.rects.is_empty() {
                            inside_pill_exact()
                        } else {
                            at_dock_edge_strip()
                        };
                        if alt_override && in_window {
                            if last_wake_emit.elapsed() > Duration::from_millis(450) {
                                last_wake_emit = Instant::now();
                                let _ = app.emit("ghost://wake-edge", "alt");
                            }
                            false
                        } else if hit_stealth_target {
                            if last_wake_emit.elapsed() > Duration::from_millis(600) {
                                last_wake_emit = Instant::now();
                                let _ = app.emit("ghost://wake-edge", "edge");
                            }
                            false
                        } else {
                            true
                        }
                    }
                    "collapsed" => {
                        let left_down = win32::is_left_button_down();
                        let on_pill = inside_pill_exact();
                        if on_pill && left_down {
                            collapsed_drag_active = true;
                        } else if !left_down {
                            collapsed_drag_active = false;
                        }
                        !((alt_override && in_window) || on_pill || collapsed_drag_active)
                    }
                    _ => {
                        collapsed_drag_active = false;
                        // "expanded": track cursor exit reliably via OS coordinates for edge-dock auto-collapse
                        if config.dock_edge != "floating" {
                            if inside_rects(14.0) || win32::is_left_button_down() || alt_override {
                                last_inside_expanded_at = Instant::now();
                            } else if last_inside_expanded_at.elapsed() > Duration::from_millis(520)
                                && last_left_emit.elapsed() > Duration::from_millis(650)
                            {
                                last_left_emit = Instant::now();
                                let _ = app.emit("ghost://cursor-left", true);
                            }
                        } else {
                            last_inside_expanded_at = Instant::now();
                        }
                        false
                    }
                };

                let _ = apply_click_through_flag(&window, &runtime, should_ignore);

                // Adaptive idle backoff when drawer is not expanded and cursor is far from the window
                if config.mode != "expanded" {
                    let near_window = rel_x >= -80.0
                        && rel_x <= (win_w + 80.0)
                        && rel_y >= -80.0
                        && rel_y <= (win_h + 80.0);
                    next_sleep_ms = if near_window { 60 } else { 140 };
                }
            }
        })
        .expect("failed to spawn cursor watcher thread");
}

#[cfg(test)]
mod tests {
    use super::compute_snap_decision;

    #[test]
    fn snaps_near_right_and_left_edges() {
        // 1920x1030 work area, 525x800 panel, scale 1.25 -> snap_px = 43
        let (edge, nx, ny, ratio) = compute_snap_decision(
            (1375, 115, 525, 800),
            (0, 0, 1920, 1030),
            1.25,
            "floating",
            0.5,
        );
        assert_eq!(edge, "right");
        assert_eq!(nx, 1395);
        assert_eq!(ny, 115);
        assert!((ratio - 0.5).abs() < 0.01);

        let (edge_l, nxl, _, _) =
            compute_snap_decision((18, 100, 525, 800), (0, 0, 1920, 1030), 1.25, "right", 0.5);
        assert_eq!(edge_l, "left");
        assert_eq!(nxl, 0);
    }

    #[test]
    fn detaches_to_floating_when_far_from_edges() {
        let (edge, nx, ny, ratio) =
            compute_snap_decision((500, 120, 525, 800), (0, 0, 1920, 1030), 1.25, "right", 0.4);
        assert_eq!(edge, "floating");
        assert_eq!((nx, ny), (500, 120));
        assert!((ratio - 0.4).abs() < 0.001);
    }
}
