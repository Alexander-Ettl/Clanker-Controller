//! Windows fullscreen surface. Only the extension's empty viewer page is navigated to.
//! Media and playback state travel over the parent process's pipes, never a listening port.
use std::{io::BufRead, sync::mpsc};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{
    core::{w, Interface, HSTRING, PCWSTR, PWSTR},
    Win32::{
        Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM},
        Graphics::Gdi::*,
        System::{Com::*, LibraryLoader::GetModuleHandleW},
        UI::{HiDpi::*, WindowsAndMessaging::*},
    },
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const INPUT: u32 = WM_APP + 1;
const CLOSE: u32 = WM_APP + 2;

unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    // Alt+F4 follows the same playback handoff as Escape.
    if msg == WM_CLOSE {
        let _ = PostMessageW(Some(hwnd), CLOSE, WPARAM(0), LPARAM(0));
        return LRESULT(0);
    }
    DefWindowProcW(hwnd, msg, w, l)
}

// Release builds (MSVC) link the SDK loader statically. GNU development builds
// must still run every other clankerd command when the optional DLL is absent.
#[cfg(not(target_env = "msvc"))]
unsafe fn start_environment(
    profile: &HSTRING,
    options: &ICoreWebView2EnvironmentOptions,
    handler: &ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler,
) -> windows::core::Result<()> {
    use std::ffi::c_void;
    use windows::core::{s, HRESULT};
    use windows::Win32::System::LibraryLoader::{
        GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32,
    };
    let exe = std::env::current_exe().map_err(|_| windows::core::Error::from_win32())?;
    let dll = exe.with_file_name("WebView2Loader.dll");
    let handle = LoadLibraryExW(
        &HSTRING::from(dll.as_os_str()),
        None,
        LOAD_LIBRARY_SEARCH_SYSTEM32,
    )?;
    let symbol = GetProcAddress(handle, s!("CreateCoreWebView2EnvironmentWithOptions"))
        .ok_or_else(windows::core::Error::from_win32)?;
    // The SDK export matches this C ABI. Keep the module loaded for the life of this process.
    let start: unsafe extern "system" fn(PCWSTR, PCWSTR, *mut c_void, *mut c_void) -> HRESULT =
        std::mem::transmute(symbol);
    start(
        PCWSTR::null(),
        PCWSTR(profile.as_ptr()),
        options.as_raw(),
        handler.as_raw(),
    )
    .ok()
}

fn create_controller(hwnd: HWND) -> Result<ICoreWebView2Controller> {
    let profile =
        std::path::PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("Missing LocalAppData")?)
            .join("Clanker Controller")
            .join("Media WebView");
    let (tx, rx) = mpsc::channel();
    CreateCoreWebView2EnvironmentCompletedHandler::wait_for_async_operation(
        Box::new(move |handler| unsafe {
            let profile = HSTRING::from(profile.as_os_str());
            // The user's play gesture happened in VS Code, outside this webview.
            let options: ICoreWebView2EnvironmentOptions =
                CoreWebView2EnvironmentOptions::default().into();
            options
                .SetAdditionalBrowserArguments(w!("--autoplay-policy=no-user-gesture-required"))?;
            #[cfg(target_env = "msvc")]
            let result = CreateCoreWebView2EnvironmentWithOptions(
                PCWSTR::null(),
                &profile,
                &options,
                &handler,
            );
            #[cfg(not(target_env = "msvc"))]
            let result = start_environment(&profile, &options, &handler);
            result.map_err(webview2_com::Error::WindowsError)
        }),
        Box::new(move |status, env| {
            let _ = tx.send(status.map(|_| env));
            Ok(())
        }),
    )?;
    let env = rx.recv()??.ok_or("Missing WebView2 runtime")?;
    let (tx, rx) = mpsc::channel();
    CreateCoreWebView2ControllerCompletedHandler::wait_for_async_operation(
        Box::new(move |handler| unsafe {
            env.CreateCoreWebView2Controller(hwnd, &handler)
                .map_err(webview2_com::Error::WindowsError)
        }),
        Box::new(move |status, controller| {
            let _ = tx.send(status.map(|_| controller));
            Ok(())
        }),
    )?;
    rx.recv()??.ok_or_else(|| "No WebView2 controller".into())
}

unsafe fn position(hwnd: HWND, controller: &ICoreWebView2Controller) -> Result<()> {
    // Query at open, since the editor may have moved since warmup. Use the entire
    // display including the taskbar, without changing its resolution or any editor state.
    let monitor = MonitorFromWindow(GetForegroundWindow(), MONITOR_DEFAULTTOPRIMARY);
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    GetMonitorInfoW(monitor, &mut info).ok()?;
    let r = info.rcMonitor;
    SetWindowPos(
        hwnd,
        None,
        r.left,
        r.top,
        r.right - r.left,
        r.bottom - r.top,
        SWP_NOACTIVATE | SWP_NOZORDER,
    )?;
    let mut bounds = RECT::default();
    GetClientRect(hwnd, &mut bounds)?;
    controller.SetBounds(bounds)?;
    Ok(())
}

pub fn run(page: &str) -> Result<()> {
    if !page.starts_with("file:///") {
        return Err("Expected local viewer page".into());
    }
    // SAFETY: this is a dedicated single-threaded apartment. All window and COM
    // operations stay on the creating thread until the controller is closed.
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let class = WNDCLASSW {
            hInstance: HINSTANCE(GetModuleHandleW(None)?.0),
            lpfnWndProc: Some(window_proc),
            lpszClassName: w!("ClankerMediaViewer"),
            hbrBackground: HBRUSH(GetStockObject(BLACK_BRUSH).0),
            ..Default::default()
        };
        RegisterClassW(&class);
        let hwnd = CreateWindowExW(
            WS_EX_TOOLWINDOW,
            class.lpszClassName,
            w!("Clanker Media"),
            WS_POPUP,
            0,
            0,
            1,
            1,
            None,
            None,
            Some(class.hInstance),
            None,
        )?;
        let controller = create_controller(hwnd)?;
        position(hwnd, &controller)?;
        controller.SetIsVisible(true)?;
        let view = controller.CoreWebView2()?;
        let settings = view.Settings()?;
        settings.SetAreDefaultContextMenusEnabled(false)?;
        settings.SetAreDevToolsEnabled(false)?;
        settings.SetIsZoomControlEnabled(false)?;
        settings.SetIsStatusBarEnabled(false)?;
        settings
            .cast::<ICoreWebView2Settings3>()?
            .SetAreBrowserAcceleratorKeysEnabled(false)?;
        let mut token = 0;
        let mut navigated = false;
        view.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    args.SetCancel(navigated)?;
                }
                navigated = true;
                Ok(())
            })),
            &mut token,
        )?;
        view.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetHandled(true)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        view.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(|_, _| {
                PostQuitMessage(1);
                Ok(())
            })),
            &mut token,
        )?;
        let focus = controller.clone();
        let mut previous = HWND::default();
        view.add_WebMessageReceived(
            &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut raw = PWSTR::null();
                args.WebMessageAsJson(&mut raw)?;
                let json = take_pwstr(raw);
                if let Ok(msg) = serde_json::from_str::<serde_json::Value>(&json) {
                    match msg["type"].as_str() {
                        Some("present") => {
                            let foreground = GetForegroundWindow();
                            if foreground != hwnd {
                                previous = foreground;
                            }
                            // ShowWindow can inherit SW_HIDE from the console-free launch.
                            SetWindowPos(
                                hwnd,
                                Some(HWND_TOP),
                                0,
                                0,
                                0,
                                0,
                                SWP_SHOWWINDOW | SWP_NOMOVE | SWP_NOSIZE,
                            )?;
                            // Windows may refuse activation. Never leave a video
                            // playing behind the editor without keyboard control.
                            if !SetForegroundWindow(hwnd).as_bool()
                                && !foreground.is_invalid()
                                && GetForegroundWindow() != hwnd
                            {
                                let _ = ShowWindow(hwnd, SW_HIDE);
                                PostQuitMessage(1);
                                return Ok(());
                            }
                            focus.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC)?;
                        }
                        Some("close" | "openFile") => {
                            if GetForegroundWindow() == hwnd && IsWindow(Some(previous)).as_bool() {
                                let _ = SetForegroundWindow(previous);
                            }
                            let _ = ShowWindow(hwnd, SW_HIDE);
                        }
                        _ => {}
                    }
                    println!("{msg}");
                }
                Ok(())
            })),
            &mut token,
        )?;
        view.Navigate(&HSTRING::from(page))?;

        let (tx, rx) = mpsc::channel();
        let handle = hwnd.0 as isize;
        std::thread::spawn(move || {
            // Posting a wakeup avoids polling on the UI thread. EOF also wakes it
            // so the viewer cannot outlive a terminated extension host.
            let wake = || PostMessageW(Some(HWND(handle as _)), INPUT, WPARAM(0), LPARAM(0));
            for line in std::io::stdin()
                .lock()
                .lines()
                .map_while(std::result::Result::ok)
            {
                if tx.send(line).is_err() || wake().is_err() {
                    return;
                }
            }
            drop(tx);
            let _ = wake();
        });
        let mut m = MSG::default();
        while GetMessageW(&mut m, None, 0, 0).0 > 0 {
            match m.message {
                INPUT => {
                    let Ok(line) = rx.try_recv() else {
                        break;
                    };
                    if !IsWindowVisible(hwnd).as_bool() {
                        position(hwnd, &controller)?;
                    }
                    view.PostWebMessageAsJson(&HSTRING::from(line))?;
                }
                CLOSE => view.PostWebMessageAsJson(w!(r#"{"type":"close"}"#))?,
                _ => {
                    let _ = TranslateMessage(&m);
                    DispatchMessageW(&m);
                }
            }
        }
        controller.Close()?;
        DestroyWindow(hwnd)?;
    }
    Ok(())
}
