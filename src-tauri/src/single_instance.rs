#[cfg(target_os = "windows")]
mod imp {
    use std::ffi::c_void;
    use std::thread;
    use tauri::{AppHandle, Emitter, Manager};

    const ERROR_ALREADY_EXISTS: u32 = 183;
    const EVENT_MODIFY_STATE: u32 = 0x0002;
    const INFINITE: u32 = 0xFFFF_FFFF;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateMutexW(
            lp_mutex_attributes: *const c_void,
            b_initial_owner: i32,
            lp_name: *const u16,
        ) -> *mut c_void;
        fn GetLastError() -> u32;
        fn CreateEventW(
            lp_event_attributes: *const c_void,
            b_manual_reset: i32,
            b_initial_state: i32,
            lp_name: *const u16,
        ) -> *mut c_void;
        fn OpenEventW(
            dw_desired_access: u32,
            b_inherit_handle: i32,
            lp_name: *const u16,
        ) -> *mut c_void;
        fn SetEvent(h_event: *mut c_void) -> i32;
        fn WaitForSingleObject(h_handle: *mut c_void, dw_milliseconds: u32) -> u32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
    }

    fn wide_str(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    struct RawHandle(*mut c_void);
    unsafe impl Send for RawHandle {}

    impl Drop for RawHandle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }

    pub struct SingleInstanceGuard {
        mutex: RawHandle,
        wake_event: RawHandle,
    }

    pub fn acquire_or_signal_existing() -> Option<SingleInstanceGuard> {
        let mutex_name = wide_str("Local\\GhostDisplay.SingleInstance.Mutex");
        let event_name = wide_str("Local\\GhostDisplay.SingleInstance.WakeEvent");

        let mutex = unsafe { CreateMutexW(std::ptr::null(), 0, mutex_name.as_ptr()) };
        if mutex.is_null() {
            // If mutex creation failed unexpectedly, allow app to launch normally
            return Some(SingleInstanceGuard {
                mutex: RawHandle(std::ptr::null_mut()),
                wake_event: RawHandle(std::ptr::null_mut()),
            });
        }

        let err = unsafe { GetLastError() };
        if err == ERROR_ALREADY_EXISTS {
            let existing_ev = unsafe { OpenEventW(EVENT_MODIFY_STATE, 0, event_name.as_ptr()) };
            if !existing_ev.is_null() {
                unsafe {
                    SetEvent(existing_ev);
                    CloseHandle(existing_ev);
                }
            }
            unsafe {
                CloseHandle(mutex);
            }
            return None;
        }

        let wake_event = unsafe { CreateEventW(std::ptr::null(), 0, 0, event_name.as_ptr()) };
        Some(SingleInstanceGuard {
            mutex: RawHandle(mutex),
            wake_event: RawHandle(wake_event),
        })
    }

    pub fn start_wake_listener(app: AppHandle, guard: SingleInstanceGuard) {
        let event_handle = guard.wake_event;
        let mutex = guard.mutex;

        if event_handle.0.is_null() {
            return;
        }

        thread::Builder::new()
            .name("ghost-single-instance".to_string())
            .spawn(move || {
                let _instance_lock = mutex;
                let ev = event_handle;
                loop {
                    let wait = unsafe { WaitForSingleObject(ev.0, INFINITE) };
                    if wait != 0 {
                        break;
                    }
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.show();
                        let _ = win.unminimize();
                        let _ = win.set_ignore_cursor_events(false);
                        let _ = win.set_focus();
                    }
                    let _ = app.emit("ghost://wake-edge", "single-instance");
                }
            })
            .ok();
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    use tauri::AppHandle;

    pub struct SingleInstanceGuard;

    pub fn acquire_or_signal_existing() -> Option<SingleInstanceGuard> {
        Some(SingleInstanceGuard)
    }

    pub fn start_wake_listener(_app: AppHandle, _guard: SingleInstanceGuard) {}
}

pub use imp::{acquire_or_signal_existing, start_wake_listener};
