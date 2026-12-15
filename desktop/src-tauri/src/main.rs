// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "linux")]
    {
        // GTK's GL visual can differ from mpv's embedded X11 visual. This
        // changes GTK's selection only. mpv still uses its own EGL context.
        let x11 = match std::env::var("GDK_BACKEND") {
            Ok(backend) => backend == "x11",
            Err(_) => {
                std::env::var_os("WAYLAND_DISPLAY").is_none()
                    && std::env::var_os("DISPLAY").is_some()
            }
        };
        if x11 && std::env::var_os("GDK_GL").is_none() {
            // SAFETY: main is still single-threaded, before GTK, Tauri or mpv startup.
            unsafe { std::env::set_var("GDK_GL", "disable") };
        }
    }
    desktop_lib::run()
}
