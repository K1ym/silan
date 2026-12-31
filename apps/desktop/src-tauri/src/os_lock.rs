//! Native OS session-lock and sleep security bridge.
//! Dispatches `POST /api/system/lock` on screen lock or sleep so RAM KEKs are zeroed immediately.

use silan_desktop_core::LockTriggerReason;
use tauri::AppHandle;

use crate::trigger_system_lock;

pub fn start_os_lock_watcher(app: AppHandle) {
    #[cfg(target_os = "macos")]
    macos::start(app);

    #[cfg(target_os = "windows")]
    windows::start(app);

    #[cfg(target_os = "linux")]
    linux::start(app);

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = app;
    }
}

fn dispatch_lock_async(app: &AppHandle, reason: LockTriggerReason) {
    let handle = app.clone();
    std::thread::spawn(move || {
        if let Err(err) = trigger_system_lock(&handle, reason) {
            eprintln!("[silan-desktop] os-lock ({}) notice: {err}", reason.as_str());
        }
    });
}

#[cfg(target_os = "macos")]
mod macos {
    use super::*;
    use block2::RcBlock;
    use objc2_app_kit::{
        NSWorkspace, NSWorkspaceSessionDidResignActiveNotification,
        NSWorkspaceWillSleepNotification,
    };
    use objc2_foundation::{NSDistributedNotificationCenter, NSNotification, NSString};
    use std::ptr::NonNull;

    pub fn start(app: AppHandle) {
        // Observe screen lock & screensaver start via NSDistributedNotificationCenter.
        let dist_center = NSDistributedNotificationCenter::defaultCenter();
        for notif_name in [
            "com.apple.screenIsLocked",
            "com.apple.screensaver.didstart",
        ] {
            let app_clone = app.clone();
            let block = RcBlock::new(move |_notif: NonNull<NSNotification>| {
                dispatch_lock_async(&app_clone, LockTriggerReason::OsScreenLock);
            });
            let name = NSString::from_str(notif_name);
            let observer = unsafe {
                dist_center.addObserverForName_object_queue_usingBlock(
                    Some(&name),
                    None,
                    None,
                    &block,
                )
            };
            // Keep observer alive for the full lifetime of the desktop shell process.
            std::mem::forget(observer);
        }

        // Observe system sleep & fast user switch via NSWorkspace notification center.
        let ws_center = NSWorkspace::sharedWorkspace().notificationCenter();
        unsafe {
            let app_sleep = app.clone();
            let sleep_block = RcBlock::new(move |_notif: NonNull<NSNotification>| {
                dispatch_lock_async(&app_sleep, LockTriggerReason::OsSleep);
            });
            let sleep_obs = ws_center.addObserverForName_object_queue_usingBlock(
                Some(NSWorkspaceWillSleepNotification),
                None,
                None,
                &sleep_block,
            );
            std::mem::forget(sleep_obs);

            let app_resign = app;
            let resign_block = RcBlock::new(move |_notif: NonNull<NSNotification>| {
                dispatch_lock_async(&app_resign, LockTriggerReason::OsScreenLock);
            });
            let resign_obs = ws_center.addObserverForName_object_queue_usingBlock(
                Some(NSWorkspaceSessionDidResignActiveNotification),
                None,
                None,
                &resign_block,
            );
            std::mem::forget(resign_obs);
        }
    }
}

#[cfg(target_os = "windows")]
mod windows {
    use super::*;
    use std::ptr;
    use std::sync::OnceLock;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::RemoteDesktop::{
        WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
        TranslateMessage, HWND_MESSAGE, MSG, PBT_APMSUSPEND, WM_POWERBROADCAST,
        WM_WTSSESSION_CHANGE, WNDCLASSW, WTS_SESSION_LOCK,
    };

    static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if msg == WM_WTSSESSION_CHANGE && wparam as u32 == WTS_SESSION_LOCK {
            if let Some(app) = APP_HANDLE.get() {
                dispatch_lock_async(app, LockTriggerReason::OsScreenLock);
            }
        } else if msg == WM_POWERBROADCAST && wparam as u32 == PBT_APMSUSPEND {
            if let Some(app) = APP_HANDLE.get() {
                dispatch_lock_async(app, LockTriggerReason::OsSleep);
            }
        }
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }

    pub fn start(app: AppHandle) {
        let _ = APP_HANDLE.set(app);
        std::thread::spawn(|| unsafe {
            let hinstance = GetModuleHandleW(ptr::null());
            let class_name: Vec<u16> = "SilanSessionLockWatcher\0".encode_utf16().collect();
            let wc = WNDCLASSW {
                style: 0,
                lpfnWndProc: Some(wnd_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: hinstance,
                hIcon: ptr::null_mut(),
                hCursor: ptr::null_mut(),
                hbrBackground: ptr::null_mut(),
                lpszMenuName: ptr::null(),
                lpszClassName: class_name.as_ptr(),
            };
            RegisterClassW(&wc);
            let hwnd = CreateWindowExW(
                0,
                class_name.as_ptr(),
                class_name.as_ptr(),
                0,
                0,
                0,
                0,
                0,
                HWND_MESSAGE,
                ptr::null_mut(),
                hinstance,
                ptr::null(),
            );
            if hwnd.is_null() {
                eprintln!("[silan-desktop] windows session lock watcher window creation failed");
                return;
            }
            if WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION) == 0 {
                eprintln!("[silan-desktop] WTSRegisterSessionNotification failed");
            }
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, hwnd, 0, 0) > 0 {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        });
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use silan_desktop_core::LinuxDbusLockParser;
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};

    pub fn start(app: AppHandle) {
        spawn_dbus_monitor(
            app.clone(),
            "--system",
            &[
                "type='signal',interface='org.freedesktop.login1.Session',member='Lock'",
                "type='signal',interface='org.freedesktop.login1.Manager',member='PrepareForSleep'",
            ],
        );
        spawn_dbus_monitor(
            app,
            "--session",
            &[
                "type='signal',interface='org.freedesktop.ScreenSaver',member='ActiveChanged'",
                "type='signal',interface='org.gnome.ScreenSaver',member='ActiveChanged'",
                "type='signal',interface='org.cinnamon.ScreenSaver',member='ActiveChanged'",
                "type='signal',interface='org.mate.ScreenSaver',member='ActiveChanged'",
            ],
        );
    }

    fn spawn_dbus_monitor(app: AppHandle, bus_flag: &'static str, rules: &'static [&'static str]) {
        use std::os::unix::process::CommandExt;

        std::thread::spawn(move || {
            let mut cmd = Command::new("dbus-monitor");
            cmd.arg(bus_flag);
            for rule in rules {
                cmd.arg(rule);
            }
            cmd.stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null());
            unsafe {
                cmd.pre_exec(|| {
                    // Ensure dbus-monitor exits immediately when the desktop shell exits (zero orphans).
                    libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
                    Ok(())
                });
            }

            let mut child = match cmd.spawn() {
                Ok(c) => c,
                Err(_) => {
                    // Graceful fallback on minimal/headless Linux desktops without dbus-monitor.
                    return;
                }
            };

            if let Some(stdout) = child.stdout.take() {
                let mut parser = LinuxDbusLockParser::new();
                let reader = BufReader::new(stdout);
                for line in reader.lines().map_while(Result::ok) {
                    if let Some(reason) = parser.feed_line(&line) {
                        dispatch_lock_async(&app, reason);
                    }
                }
            }
            let _ = child.wait();
        });
    }
}
