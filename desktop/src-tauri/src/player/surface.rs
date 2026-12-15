//! Platform child surface. Its owner is the Tauri UI thread; mpv is destroyed
//! before the parent window, and never receives frontend-supplied native handles.
use crate::models::AppError;

#[cfg(windows)]
pub fn create(window: &tauri::WebviewWindow) -> Result<u64, AppError> {
    use windows_sys::Win32::{System::LibraryLoader::GetModuleHandleW, UI::WindowsAndMessaging::*};
    let parent = window
        .hwnd()
        .map_err(|_| AppError::player("Unable to create video surface."))?;
    let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
    // SAFETY: called on Tauri's UI thread with a live parent HWND. STATIC is a
    // system class. No pointers to Rust storage are retained by the window.
    let child = unsafe {
        CreateWindowExW(
            0,
            class.as_ptr(),
            std::ptr::null(),
            WS_CHILD | WS_CLIPSIBLINGS,
            0,
            80,
            1280,
            560,
            parent.0.cast(),
            std::ptr::null_mut(),
            GetModuleHandleW(std::ptr::null()),
            std::ptr::null(),
        )
    };
    if child.is_null() {
        return Err(AppError::player("Unable to create video surface."));
    }
    Ok(child as u64)
}

#[cfg(windows)]
pub fn set_visible(surface: u64, visible: bool) {
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    if surface == 0 {
        return;
    }
    unsafe {
        ShowWindow(surface as _, if visible { SW_SHOW } else { SW_HIDE });
    }
}

#[cfg(windows)]
pub fn destroy(surface: u64) {
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    if surface == 0 {
        return;
    }
    unsafe {
        DestroyWindow(surface as _);
    }
}

#[cfg(windows)]
pub fn resize(window: &tauri::WebviewWindow, surface: u64) {
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    if surface == 0 {
        return;
    }
    if let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) {
        // In fullscreen the native surface must fill the whole window; the React
        // header/controls are collapsed, so no bands are reserved.
        let (top, bottom) = if window.is_fullscreen().unwrap_or(false) {
            (0, 0)
        } else {
            (
                (80.0 * scale).round() as i32,
                (180.0 * scale).round() as i32,
            )
        };
        // SAFETY: child HWND was created on this same UI thread and remains live
        // for the parent's lifetime. Position leaves React header/controls visible
        // while windowed and covers the full window while fullscreen.
        unsafe {
            SetWindowPos(
                surface as _,
                HWND_TOP,
                0,
                top,
                size.width as i32,
                (size.height as i32 - top - bottom).max(1),
                SWP_NOACTIVATE,
            );
        }
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn create(_: &tauri::WebviewWindow) -> Result<u64, AppError> {
    Err(AppError::player(
        "Native video surface is not yet validated on this platform.",
    ))
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn set_visible(_: u64, _: bool) {}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn destroy(_: u64) {}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn resize(_: &tauri::WebviewWindow, _: u64) {}

#[cfg(target_os = "linux")]
mod linux {
    use super::AppError;
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use std::{cell::RefCell, ptr};
    use x11_dl::xlib;

    // Only Tauri's UI thread owns this connection and its child.
    struct Surface {
        api: xlib::Xlib,
        display: *mut xlib::Display,
        child: xlib::Window,
        geometry: (i32, u32, u32),
        visible: bool,
    }
    thread_local! {
        static VIDEO:RefCell<Option<Surface>>=const {RefCell::new(None)};
    }
    impl Drop for Surface {
        fn drop(&mut self) {
            // Closing the private connection also destroys any remaining child.
            unsafe {
                (self.api.XCloseDisplay)(self.display);
            }
        }
    }
    pub fn create(window: &tauri::WebviewWindow) -> Result<u64, AppError> {
        let native = window
            .window_handle()
            .map_err(|_| AppError::player("Window unavailable."))?;
        let RawWindowHandle::Xlib(parent) = native.as_raw() else {
            // On native Wayland libmpv owns its output window.
            return Ok(0);
        };
        let api = xlib::Xlib::open().map_err(|_| AppError::player("X11 unavailable."))?;
        // SAFETY: the parent XID is provided by the current live Tauri window.
        let display = unsafe { (api.XOpenDisplay)(ptr::null()) };
        if display.is_null() {
            return Err(AppError::player("Cannot connect to the video display."));
        }
        let child =
            unsafe { (api.XCreateSimpleWindow)(display, parent.window, 0, 80, 1, 1, 0, 0, 0) };
        if child == 0 {
            unsafe {
                (api.XCloseDisplay)(display);
            }
            return Err(AppError::player("Cannot create the video surface."));
        }
        // mpv uses a second connection. Publish the child before passing its XID.
        unsafe {
            (api.XSync)(display, 0);
        }
        VIDEO.with(|v| {
            *v.borrow_mut() = Some(Surface {
                api,
                display,
                child,
                geometry: (80, 1, 1),
                visible: false,
            })
        });
        Ok(child)
    }
    pub fn destroy(id: u64) {
        VIDEO.with(|v| {
            let mut surface = v.borrow_mut();
            if surface.as_ref().is_some_and(|s| s.child == id) {
                surface.take();
            }
        });
    }
    pub fn set_visible(id: u64, visible: bool) {
        VIDEO.with(|v| {
            let mut surface = v.borrow_mut();
            let Some(s) = surface
                .as_mut()
                .filter(|s| s.child == id && s.visible != visible)
            else {
                return;
            };
            // SAFETY: only the owned connection is used for this child.
            unsafe {
                if visible {
                    (s.api.XMapRaised)(s.display, s.child);
                } else {
                    (s.api.XUnmapWindow)(s.display, s.child);
                }
                (s.api.XFlush)(s.display);
            }
            s.visible = visible;
        });
    }
    pub fn resize(window: &tauri::WebviewWindow, id: u64) {
        let Ok(size) = window.inner_size() else {
            return;
        };
        let scale = if window.is_fullscreen().unwrap_or(false) {
            0.0
        } else {
            window.scale_factor().unwrap_or(1.0)
        };
        let top = (80.0 * scale).round() as i32;
        let height = size
            .height
            .saturating_sub((260.0 * scale).round() as u32)
            .max(1);
        let width = size.width.max(1);
        VIDEO.with(|v| {
            let mut surface = v.borrow_mut();
            let Some(s) = surface
                .as_mut()
                .filter(|s| s.child == id && s.geometry != (top, width, height))
            else {
                return;
            };
            // SAFETY: positive dimensions, owned window and matching display.
            unsafe {
                (s.api.XMoveResizeWindow)(s.display, s.child, 0, top, width, height);
                (s.api.XFlush)(s.display);
            }
            s.geometry = (top, width, height);
        });
    }
}
#[cfg(target_os = "linux")]
pub use linux::{create, destroy, resize, set_visible};
