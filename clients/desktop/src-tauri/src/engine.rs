//! libmpv as the video engine; the web UI is the player interface.
//! Windows draws inside the (transparent) app window, elsewhere in mpv's own.
//!
//! v47 fixes:
//!   - `mpv_open` no longer holds the global PLAYER mutex across the whole
//!     create+initialize+loadfile sequence — every concurrent `mpv_state`
//!     poll used to block a tokio worker (or error "closed") for the whole
//!     open. The player is built unlocked and swapped in at the end.
//!   - `mpv_stop` destroys mpv inside `spawn_blocking` — mpv_terminate_destroy
//!     is a slow synchronous teardown and must not run on the async runtime.
//!   - NEW `mpv_window_fullscreen`: a real fullscreen toggle for the embedded
//!     (Windows) renderer — the webview's element-fullscreen cannot resize
//!     the OS window, and the native overlay had no fullscreen control at all.

use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::sync::Mutex;

struct Player { lib: libloading::Library, handle: usize }
static PLAYER: Mutex<Option<Player>> = Mutex::new(None);

impl Player {
    unsafe fn f<T>(&self, name: &[u8]) -> Result<libloading::Symbol<'_, T>, String> {
        self.lib.get(name).map_err(|e| e.to_string())
    }
    fn command(&self, args: &[String]) -> Result<(), String> {
        let owned = args.iter().map(|a| CString::new(a.as_str())).collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
        let mut ptrs: Vec<*const c_char> = owned.iter().map(|a| a.as_ptr()).collect();
        ptrs.push(std::ptr::null());
        unsafe {
            let f = self.f::<unsafe extern "C" fn(*mut c_void, *const *const c_char) -> c_int>(b"mpv_command")?;
            if f(self.handle as _, ptrs.as_ptr()) < 0 { return Err("mpv command failed".into()); }
        }
        Ok(())
    }
    fn get(&self, key: &str) -> String {
        let Ok(key) = CString::new(key) else { return String::new() };
        unsafe {
            let (Ok(get), Ok(free)) = (
                self.f::<unsafe extern "C" fn(*mut c_void, *const c_char) -> *mut c_char>(b"mpv_get_property_string"),
                self.f::<unsafe extern "C" fn(*mut c_void)>(b"mpv_free"),
            ) else { return String::new() };
            let p = get(self.handle as _, key.as_ptr());
            if p.is_null() { return String::new(); }
            let value = CStr::from_ptr(p).to_string_lossy().into_owned();
            free(p as _);
            value
        }
    }
}

impl Drop for Player {
    fn drop(&mut self) {
        unsafe {
            if let Ok(destroy) = self.f::<unsafe extern "C" fn(*mut c_void)>(b"mpv_terminate_destroy") { destroy(self.handle as _); }
        }
    }
}

// The commands are async so mpv never blocks the window's own thread.
#[tauri::command]
pub async fn mpv_open(window: tauri::WebviewWindow, url: String, sub: String, start: f64) -> Result<bool, String> {
    // Build EVERYTHING without the global lock held, then swap in.
    let names: &[&str] = if cfg!(windows) { &["libmpv-2.dll"] } else if cfg!(target_os = "macos") { &["libmpv.2.dylib"] } else { &["libmpv.so.2", "libmpv.so.1"] };
    let lib = names.iter().find_map(|n| unsafe { libloading::Library::new(n) }.ok()).ok_or("libmpv not found")?;
    let handle = unsafe {
        let create = lib.get::<unsafe extern "C" fn() -> *mut c_void>(b"mpv_create").map_err(|e| e.to_string())?;
        create() as usize
    };
    if handle == 0 { return Err("mpv_create failed".into()); }
    let player = Player { lib, handle };

    #[allow(unused_mut)]
    let mut options = vec![("force-window", "yes".to_string()), ("hwdec", "auto-safe".into()), ("keep-open", "yes".into()), ("start", start.to_string())];
    if !sub.is_empty() { options.push(("sub-files-append", sub)); }
    #[cfg(windows)]
    let embedded = {
        options.push(("wid", (window.hwnd().map_err(|e| e.to_string())?.0 as isize).to_string()));
        true
    };
    #[cfg(not(windows))]
    let embedded = {
        let _ = window;
        options.push(("osc", "yes".into()));
        false
    };
    unsafe {
        let set = player.f::<unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int>(b"mpv_set_option_string")?;
        for (k, v) in options {
            set(handle as _, CString::new(k).map_err(|e| e.to_string())?.as_ptr(), CString::new(v).map_err(|e| e.to_string())?.as_ptr());
        }
        let init = player.f::<unsafe extern "C" fn(*mut c_void) -> c_int>(b"mpv_initialize")?;
        if init(handle as _) < 0 { return Err("mpv_initialize failed".into()); }
    }
    player.command(&["loadfile".into(), url])?;

    // Swap in atomically: any poll between drop and store simply sees "closed"
    // (the UI polls every 500 ms and ignores one miss) instead of blocking.
    let mut slot = PLAYER.lock().map_err(|e| e.to_string())?;
    *slot = Some(player);
    Ok(embedded)
}

#[tauri::command]
pub async fn mpv_cmd(args: Vec<String>) -> Result<(), String> {
    // Heavy command strings are still cheap, but the lock is short and never
    // spans a blocking mpv wait.
    tauri::async_runtime::spawn_blocking(move || {
        match PLAYER.lock().map_err(|e| e.to_string())?.as_ref() {
            Some(p) => p.command(&args),
            None => Ok(()),
        }
    })
    .await
    .map_err(|e| format!("task join: {e}"))?
}

#[tauri::command]
pub async fn mpv_state() -> Result<(f64, f64, bool), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let slot = PLAYER.lock().map_err(|e| e.to_string())?;
        let p = slot.as_ref().ok_or("closed")?;
        let number = |k: &str| p.get(k).parse::<f64>().unwrap_or(0.0);
        Ok((number("time-pos"), number("duration"), p.get("pause") == "yes"))
    })
    .await
    .map_err(|e| format!("task join: {e}"))?
}

#[tauri::command]
pub async fn mpv_stop() -> Result<(), String> {
    // Drop under the lock, destroy OFF the async runtime (Drop calls
    // mpv_terminate_destroy — a slow synchronous teardown).
    let stale = {
        let mut slot = PLAYER.lock().map_err(|e| e.to_string())?;
        slot.take()
    };
    if stale.is_some() {
        tauri::async_runtime::spawn_blocking(move || drop(stale))
            .await
            .map_err(|e| format!("task join: {e}"))?;
    }
    Ok(())
}

/// Toggle the OS window fullscreen (embedded renderer + native overlay).
/// Element-fullscreen inside the webview cannot resize the actual window, so
/// the fullscreen button in the libmpv overlay calls this instead.
#[tauri::command]
pub async fn mpv_window_fullscreen(window: tauri::WebviewWindow) -> Result<bool, String> {
    let fs = window.is_fullscreen().map_err(|e| e.to_string())?;
    window.set_fullscreen(!fs).map_err(|e| e.to_string())?;
    Ok(!fs)
}
