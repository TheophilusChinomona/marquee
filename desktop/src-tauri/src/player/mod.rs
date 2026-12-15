mod ffi;
pub mod service;
pub mod session;
pub mod surface;

use crate::models::AppError;
use std::{
    ffi::{CStr, CString, c_void},
    path::{Path, PathBuf},
    ptr::NonNull,
    sync::atomic::{AtomicBool, Ordering},
};

pub struct NativePlayer {
    api: ffi::Api,
    handle: Option<NonNull<c_void>>,
    /// Tracks whether `MPV_EVENT_FILE_LOADED` (8) has fired for the most recent `load()`.
    file_loaded: AtomicBool,
}

// SAFETY: mpv client functions are thread-safe. This adapter is always accessed
// through one owner/mutex; wait_event data is copied before the next call.
unsafe impl Send for NativePlayer {}

fn source_string(value: &str) -> Result<CString, AppError> {
    CString::new(value).map_err(|_| AppError::player("Invalid media source."))
}

/// Resolves the bundled pinned libmpv runtime library independently of the current
/// working directory. On Linux, falls back to bare `"libmpv.so.2"` when not bundled.
pub fn resolve_runtime_path(resource_dir: Option<&Path>) -> PathBuf {
    #[cfg(windows)]
    let lib_name = "libmpv-2.dll";
    #[cfg(target_os = "linux")]
    let lib_name = "libmpv.so.2";
    #[cfg(all(not(windows), not(target_os = "linux")))]
    let lib_name = "libmpv.dylib";

    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(res) = resource_dir {
        candidates.push(res.join("resources").join("mpv").join(lib_name));
        candidates.push(res.join("mpv").join(lib_name));
        candidates.push(res.join(lib_name));
    }
    if let Ok(exe) = std::env::current_exe()
        && let Some(dir) = exe.parent()
    {
        candidates.push(dir.join("resources").join("mpv").join(lib_name));
        candidates.push(dir.join("mpv").join(lib_name));
        candidates.push(dir.join(lib_name));
    }
    candidates.push(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("mpv")
            .join(lib_name),
    );

    for path in &candidates {
        if path.exists() {
            return path.clone();
        }
    }

    #[cfg(target_os = "linux")]
    {
        PathBuf::from(lib_name)
    }
    #[cfg(not(target_os = "linux"))]
    {
        candidates
            .into_iter()
            .next()
            .unwrap_or_else(|| PathBuf::from(lib_name))
    }
}

// Before mpv 0.38 the loadfile options directly followed the mode.
// Newer engines insert a playlist index before the options.
fn legacy_loadfile(version: &str) -> bool {
    version
        .trim_start_matches("mpv ")
        .strip_prefix("0.")
        .and_then(|v| v.split('.').next())
        .and_then(|v| v.parse::<u32>().ok())
        .is_some_and(|minor| minor < 38)
}

impl NativePlayer {
    pub fn open(path: &Path, window_id: u64) -> Result<Self, AppError> {
        // SAFETY: only explicit app runtime paths are accepted, never provider data.
        let api = unsafe { ffi::Api::load(path) }.map_err(|_| {
            AppError::player(
                "Player runtime unavailable. Run the mpv setup script or reinstall Marquee.",
            )
        })?;
        let handle = NonNull::new(unsafe { (api.create)() })
            .ok_or_else(|| AppError::player("Unable to allocate player runtime."))?;
        let player = Self {
            api,
            handle: Some(handle),
            file_loaded: AtomicBool::new(false),
        };
        // No user mpv config, scripts, keyboard handling, or credential-bearing logs.
        for (key, value) in [
            ("config", "no"),
            ("load-scripts", "no"),
            ("terminal", "no"),
            ("msg-level", "all=no"),
            ("osc", "no"),
            ("input-default-bindings", "no"),
            ("input-vo-keyboard", "no"),
            ("idle", "yes"),
            ("cache", "auto"),
            ("cache-secs", "150"),
            ("demuxer-max-bytes", "160MiB"),
            ("demuxer-max-back-bytes", "24MiB"),
            ("keep-open", "no"),
        ] {
            player.option(key, value)?;
        }
        #[cfg(target_os = "linux")]
        if window_id == 0 {
            player.option("osc", "yes")?;
            player.option("input-default-bindings", "yes")?;
            player.option("input-vo-keyboard", "yes")?;
            player.option("title", "Marquee")?;
        }
        if window_id != 0 {
            #[cfg(target_os = "linux")]
            {
                // Only X11 outputs can embed into this XID. Auto can pick
                // Wayland or SDL and silently put video in a second window.
                player.option("vo", "gpu,x11")?;
                player.option("gpu-context", "x11egl")?;
            }
            player.option("wid", &window_id.to_string())?;
        }
        if unsafe { (player.api.initialize)(handle.as_ptr()) } < 0 {
            return Err(AppError::player(
                "Player initialization failed. Check display and audio drivers.",
            ));
        }
        Ok(player)
    }

    fn ptr(&self) -> Result<*mut c_void, AppError> {
        self.handle
            .map(NonNull::as_ptr)
            .ok_or_else(|| AppError::player("Player is stopped."))
    }

    fn option(&self, key: &str, value: &str) -> Result<(), AppError> {
        let key = source_string(key)?;
        let value = source_string(value)?;
        let result =
            unsafe { (self.api.set_option_string)(self.ptr()?, key.as_ptr(), value.as_ptr()) };
        if result < 0 {
            Err(AppError::player(
                "Player runtime does not support the required options.",
            ))
        } else {
            Ok(())
        }
    }

    pub fn command(&self, args: &[&str]) -> Result<(), AppError> {
        let args: Vec<CString> = args
            .iter()
            .map(|s| source_string(s))
            .collect::<Result<_, _>>()?;
        let mut pointers: Vec<_> = args.iter().map(|s| s.as_ptr()).collect();
        pointers.push(std::ptr::null());
        if unsafe { (self.api.command)(self.ptr()?, pointers.as_ptr()) } < 0 {
            Err(AppError::player(
                "The player could not perform that action.",
            ))
        } else {
            Ok(())
        }
    }

    pub fn drain_events(&self) {
        let Ok(handle) = self.ptr() else {
            return;
        };
        loop {
            let Some(event) = (unsafe { (self.api.wait_event)(handle, 0.0).as_ref() }) else {
                return;
            };
            if event.id == 0 {
                return;
            }
        }
    }

    pub fn load(&self, source: &str, start_ms: u64) -> Result<(), AppError> {
        self.drain_events();
        self.file_loaded.store(false, Ordering::SeqCst);
        if start_ms > 0 {
            let start = format!("start={:.3}", start_ms as f64 / 1000.0);
            if self
                .property("mpv-version")
                .as_deref()
                .is_some_and(legacy_loadfile)
            {
                self.command(&["loadfile", source, "replace", &start])
            } else {
                self.command(&["loadfile", source, "replace", "-1", &start])
            }
        } else {
            self.command(&["loadfile", source, "replace"])
        }
    }

    pub fn property(&self, key: &str) -> Option<String> {
        let key = source_string(key).ok()?;
        let handle = self.ptr().ok()?;
        let ptr = unsafe { (self.api.get_property_string)(handle, key.as_ptr()) };
        if ptr.is_null() {
            return None;
        }
        let value = unsafe { CStr::from_ptr(ptr) }
            .to_string_lossy()
            .into_owned();
        unsafe { (self.api.free)(ptr.cast()) };
        Some(value)
    }

    /// Polls queued mpv events. Updates `file_loaded` on `MPV_EVENT_FILE_LOADED` (8)
    /// and returns `EndFile.reason` on `MPV_EVENT_END_FILE` (7):
    /// 0 = natural EOF, 2 = stop, 3 = quit, 4 = error, 5 = redirect.
    pub fn poll_end_reason(&self) -> Option<i32> {
        let handle = self.ptr().ok()?;
        let mut end_reason = None;
        loop {
            let event = unsafe { (self.api.wait_event)(handle, 0.0).as_ref() }?;
            if event.id == 0 {
                return end_reason;
            }
            if event.id == 6 {
                // MPV_EVENT_START_FILE: a new file is starting; discard any prior end_reason.
                self.file_loaded.store(false, Ordering::SeqCst);
                end_reason = None;
            } else if event.id == 8 {
                // MPV_EVENT_FILE_LOADED: new file metadata & properties are now live.
                self.file_loaded.store(true, Ordering::SeqCst);
            } else if event.id == 7 && !event.data.is_null() {
                end_reason = Some(unsafe { (*(event.data.cast::<ffi::EndFile>())).reason });
            }
        }
    }

    pub fn is_file_loaded(&self) -> bool {
        self.file_loaded.load(Ordering::SeqCst)
    }

    pub fn shutdown(&mut self) {
        if let Some(handle) = self.handle.take() {
            unsafe { (self.api.terminate_destroy)(handle.as_ptr()) };
        }
    }
}

impl Drop for NativePlayer {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_runtime_has_actionable_sanitized_error() {
        let result = NativePlayer::open(std::path::Path::new("Z:/missing/mpv.dll"), 0);
        let error = result.err().expect("missing runtime must fail");
        assert_eq!(error.code, "player");
        assert!(error.message.contains("runtime"));
        assert!(!error.message.contains("Z:/"));
    }

    #[test]
    fn resume_layout_matches_bundled_engines() {
        assert!(legacy_loadfile("mpv 0.37.0"));
        assert!(!legacy_loadfile("mpv 0.38.0"));
        assert!(!legacy_loadfile("mpv 0.42.0"));
        assert!(!legacy_loadfile("mpv 1.0.0"));
    }

    #[test]
    fn invalid_source_does_not_enter_native_code() {
        assert!(source_string("file\0secret").is_err());
    }

    #[test]
    #[ignore = "requires pinned native mpv runtime; run explicitly on a native host"]
    fn pinned_runtime_initializes_and_shutdown_is_idempotent() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/mpv/libmpv-2.dll");
        let mut player = NativePlayer::open(&path, 0).unwrap();
        assert!(player.property("mpv-version").unwrap().contains("0.42.0"));
        player.command(&["stop"]).unwrap();
        player.command(&["stop"]).unwrap();
        assert!(player.poll_end_reason().is_none());
        player.shutdown();
        player.shutdown();
        assert!(player.command(&["stop"]).is_err());
    }
}
