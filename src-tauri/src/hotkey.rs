#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HotkeyConfig {
    pub enabled: bool,
    pub toggle_drawer: String,
    pub toggle_passthrough: String,
}

pub fn parse_hotkey(spec: &str) -> Option<(u32, u32)> {
    const MOD_ALT: u32 = 0x0001;
    const MOD_CONTROL: u32 = 0x0002;
    const MOD_SHIFT: u32 = 0x0004;
    const MOD_WIN: u32 = 0x0008;

    let trimmed = spec.trim();
    if trimmed.is_empty() {
        return None;
    }

    let mut mods: u32 = 0;
    let mut vk: Option<u32> = None;

    for raw_part in trimmed.split('+') {
        let part = raw_part.trim().to_ascii_uppercase();
        if part.is_empty() {
            continue;
        }
        match part.as_str() {
            "ALT" => mods |= MOD_ALT,
            "CTRL" | "CONTROL" => mods |= MOD_CONTROL,
            "SHIFT" => mods |= MOD_SHIFT,
            "WIN" | "SUPER" | "META" => mods |= MOD_WIN,
            "SPACE" => vk = Some(0x20),
            "TAB" => vk = Some(0x09),
            "ENTER" | "RETURN" => vk = Some(0x0D),
            "ESC" | "ESCAPE" => vk = Some(0x1B),
            "UP" => vk = Some(0x26),
            "DOWN" => vk = Some(0x28),
            "LEFT" => vk = Some(0x25),
            "RIGHT" => vk = Some(0x27),
            _ if part.len() == 1 => {
                let ch = part.as_bytes()[0];
                if ch.is_ascii_uppercase() || ch.is_ascii_digit() {
                    vk = Some(ch as u32);
                } else {
                    return None;
                }
            }
            _ if part.starts_with('F') => {
                if let Ok(num) = part[1..].parse::<u32>() {
                    if (1..=12).contains(&num) {
                        vk = Some(0x70 + num - 1);
                    } else {
                        return None;
                    }
                } else {
                    return None;
                }
            }
            _ => return None,
        }
    }

    let code = vk?;
    if mods == 0 {
        return None;
    }
    Some((mods, code))
}

#[cfg(target_os = "windows")]
mod platform {
    use super::{HotkeyConfig, parse_hotkey};
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread;
    use tauri::{AppHandle, Emitter, Manager};

    const MOD_NOREPEAT: u32 = 0x4000;
    const WM_HOTKEY: u32 = 0x0312;
    const WM_RELOAD_HOTKEYS: u32 = 0x8001;
    const ID_TOGGLE_DRAWER: i32 = 1;
    const ID_TOGGLE_PASSTHROUGH: i32 = 2;

    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    struct Msg {
        hwnd: *mut c_void,
        message: u32,
        w_param: usize,
        l_param: isize,
        time: u32,
        pt: Point,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn RegisterHotKey(h_wnd: *mut c_void, id: i32, fs_modifiers: u32, vk: u32) -> i32;
        fn UnregisterHotKey(h_wnd: *mut c_void, id: i32) -> i32;
        fn GetMessageW(
            lp_msg: *mut Msg,
            h_wnd: *mut c_void,
            w_msg_filter_min: u32,
            w_msg_filter_max: u32,
        ) -> i32;
        fn PeekMessageW(
            lp_msg: *mut Msg,
            h_wnd: *mut c_void,
            w_msg_filter_min: u32,
            w_msg_filter_max: u32,
            w_remove_msg: u32,
        ) -> i32;
        fn PostThreadMessageW(id_thread: u32, msg: u32, w_param: usize, l_param: isize) -> i32;
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentThreadId() -> u32;
    }

    pub struct HotkeyManager {
        config: Arc<Mutex<HotkeyConfig>>,
        thread_id: Arc<AtomicU32>,
    }

    fn apply_registrations(cfg: &HotkeyConfig) {
        unsafe {
            UnregisterHotKey(std::ptr::null_mut(), ID_TOGGLE_DRAWER);
            UnregisterHotKey(std::ptr::null_mut(), ID_TOGGLE_PASSTHROUGH);
        }
        if !cfg.enabled {
            return;
        }
        if let Some((mods, vk)) = parse_hotkey(&cfg.toggle_drawer) {
            unsafe {
                RegisterHotKey(
                    std::ptr::null_mut(),
                    ID_TOGGLE_DRAWER,
                    mods | MOD_NOREPEAT,
                    vk,
                );
            }
        }
        if let Some((mods, vk)) = parse_hotkey(&cfg.toggle_passthrough) {
            unsafe {
                RegisterHotKey(
                    std::ptr::null_mut(),
                    ID_TOGGLE_PASSTHROUGH,
                    mods | MOD_NOREPEAT,
                    vk,
                );
            }
        }
    }

    impl HotkeyManager {
        pub fn start(app: AppHandle, initial: HotkeyConfig) -> Self {
            let config = Arc::new(Mutex::new(initial));
            let thread_id = Arc::new(AtomicU32::new(0));
            let cfg_clone = Arc::clone(&config);
            let tid_clone = Arc::clone(&thread_id);

            thread::Builder::new()
                .name("ghost-global-hotkeys".to_string())
                .spawn(move || {
                    let tid = unsafe { GetCurrentThreadId() };
                    let mut msg: Msg = unsafe { std::mem::zeroed() };
                    // Ensure thread message queue exists before publishing thread_id
                    unsafe { PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, 0) };
                    tid_clone.store(tid, Ordering::Release);

                    if let Ok(guard) = cfg_clone.lock() {
                        apply_registrations(&guard);
                    }

                    loop {
                        let ret = unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) };
                        if ret <= 0 {
                            break;
                        }
                        match msg.message {
                            WM_RELOAD_HOTKEYS => {
                                if let Ok(guard) = cfg_clone.lock() {
                                    apply_registrations(&guard);
                                }
                            }
                            WM_HOTKEY => {
                                let id = msg.w_param as i32;
                                if id == ID_TOGGLE_DRAWER {
                                    if let Some(win) = app.get_webview_window("main") {
                                        let _ = win.show();
                                        let _ = win.unminimize();
                                        let _ = win.set_ignore_cursor_events(false);
                                    }
                                    let _ = app.emit("ghost://hotkey-toggle-drawer", true);
                                } else if id == ID_TOGGLE_PASSTHROUGH {
                                    let _ = app.emit("ghost://tray-action", "toggle_click_through");
                                }
                            }
                            _ => {}
                        }
                    }

                    unsafe {
                        UnregisterHotKey(std::ptr::null_mut(), ID_TOGGLE_DRAWER);
                        UnregisterHotKey(std::ptr::null_mut(), ID_TOGGLE_PASSTHROUGH);
                    }
                })
                .ok();

            Self { config, thread_id }
        }

        pub fn update(&self, next: HotkeyConfig) {
            if let Ok(mut guard) = self.config.lock() {
                if *guard == next {
                    return;
                }
                *guard = next;
            }
            let tid = self.thread_id.load(Ordering::Acquire);
            if tid != 0 {
                unsafe {
                    PostThreadMessageW(tid, WM_RELOAD_HOTKEYS, 0, 0);
                }
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod platform {
    use super::HotkeyConfig;
    use tauri::AppHandle;

    pub struct HotkeyManager;

    impl HotkeyManager {
        pub fn start(_app: AppHandle, _initial: HotkeyConfig) -> Self {
            Self
        }

        pub fn update(&self, _next: HotkeyConfig) {}
    }
}

pub use platform::HotkeyManager;

#[cfg(test)]
mod tests {
    use super::parse_hotkey;

    #[test]
    fn parses_standard_hotkeys() {
        assert_eq!(parse_hotkey("Alt+G"), Some((0x0001, b'G' as u32)));
        assert_eq!(
            parse_hotkey("Ctrl+Shift+Space"),
            Some((0x0002 | 0x0004, 0x20))
        );
        assert_eq!(
            parse_hotkey("Alt + Shift + P"),
            Some((0x0001 | 0x0004, b'P' as u32))
        );
        assert_eq!(parse_hotkey("Ctrl+F9"), Some((0x0002, 0x78)));
    }

    #[test]
    fn rejects_invalid_or_unmodified_hotkeys() {
        assert_eq!(parse_hotkey(""), None);
        assert_eq!(parse_hotkey("G"), None);
        assert_eq!(parse_hotkey("Alt+UnknownKey"), None);
    }
}
