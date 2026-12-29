use crate::{blocking, failure, geometry, locked, settings::Settings, AppState, NativeResult};
use tauri::{webview::NewWindowResponse, AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use std::sync::atomic::Ordering;

const LABELS: [&str;4] = ["quick","settings","float","main"];

// Keep a recently used list available for quick returns. A long stay in the tray
// still releases its WebView, unless the user has a live editing draft.
const MAIN_RETENTION: std::time::Duration = std::time::Duration::from_secs(30);

fn expire_hidden_main(app: &AppHandle, hidden: std::time::Instant) -> NativeResult<()> {
    let state = app.state::<AppState>();
    let _transition = locked(&state.window_gate)?;
    let mut stamp = locked(&state.hidden_main_since)?;
    if *stamp == Some(hidden) {
        *stamp = None;
        if let Some(win) = app.get_webview_window("main") {
            if !win.is_visible().map_err(failure)? && !state.main_editing.load(Ordering::Acquire) {
                win.destroy().map_err(failure)?;
            }
        }
    }
    Ok(())
}

fn retain_main(app: &AppHandle) -> NativeResult<()> {
    let state = app.state::<AppState>();
    let mut stamp = locked(&state.hidden_main_since)?;
    if stamp.is_none() {
        let hidden = std::time::Instant::now();
        *stamp = Some(hidden);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(MAIN_RETENTION).await;
            dispatch(&app, move |app| expire_hidden_main(app, hidden));
        });
    }
    Ok(())
}

#[tauri::command]
pub fn set_main_idle(window: WebviewWindow, idle: bool) -> NativeResult<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows_core::Interface;
    if window.label() != "main" { return Ok(()); }
    window.with_webview(move |webview| unsafe {
        // COM objects stay on the WebView thread. Older runtimes keep their default target.
        if let Ok(core) = webview.controller().CoreWebView2().and_then(|core| core.cast::<ICoreWebView2_19>()) {
            let level = if idle { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL };
            let _ = core.SetMemoryUsageTargetLevel(level);
        }
    }).map_err(failure)
}

fn dismiss(app: &AppHandle, label: &str, to_tray: bool) -> NativeResult<()> {
    if let Some(win) = app.get_webview_window(label) {
        if label == "quick" {
            app.state::<AppState>().quick_running.store(false, Ordering::Release);
        }
        let save = geometry::save(app,&win);
        let confirming = locked(&app.state::<AppState>().confirmations)?.remove(label).is_some();
        let state = app.state::<AppState>();
        if label == "main" && (state.main_editing.load(Ordering::Acquire) || to_tray && !confirming) {
            // Keep the live form, selections and caret while its window is hidden.
            win.hide().map_err(failure)?;
            if to_tray { retain_main(app)?; }
        } else {
            win.destroy().map_err(failure)?;
        }
        save?;
    }
    Ok(())
}

fn tray(app: &AppHandle) -> NativeResult<()> {
    let mut first_error = None;
    for label in LABELS {
        if let Err(e) = dismiss(app,label,true) { first_error.get_or_insert(e); }
    }
    locked(&app.state::<AppState>().icons)?.clear();
    first_error.map_or(Ok(()), Err)
}

fn open(app: &AppHandle, kind: &str, prefs: &Settings) -> NativeResult<()> {
    let title = match kind {
        "main"=>"Toberune", "quick"=>"高速検索 — Toberune", "float"=>"フロート — Toberune", "settings"=>"設定 — Toberune",
        "tray"=>return tray(app), _=>return Err("ウィンドウの種類が正しくありません。".into()),
    };
    let existing = app.get_webview_window(kind);
    let notify = existing.is_none() || kind == "quick";
    let window = if let Some(win) = existing {
        if win.is_minimized().map_err(failure)? { win.unminimize().map_err(failure)?; }
        geometry::repair(app,&win)?;
        win
    } else {
        let url = WebviewUrl::App(format!("index.html?window={kind}").into());
        let mut builder = WebviewWindowBuilder::new(app,kind,url)
            .title(title).visible(false).decorations(matches!(kind,"settings"|"quick"))
            .resizable(kind!="float").skip_taskbar(matches!(kind,"float"|"quick"))
            .always_on_top(kind=="quick" || kind=="float" && prefs.always_on_top).shadow(kind!="float")
            .on_navigation(|url| matches!((url.scheme(),url.host_str()),("tauri",Some("localhost"))|("http",Some("tauri.localhost"))) ||
                (!cfg!(feature="custom-protocol") && url.scheme()=="http" && url.host_str()==Some("localhost") && url.port()==Some(1420)))
            .on_new_window(|_,_| NewWindowResponse::Deny);
        // Narrow side-by-side use stays readable: the list switches to its compact layout.
        match kind {
            "main" => builder = builder.min_inner_size(400.,300.),
            "quick" => builder = builder.min_inner_size(360.,200.),
            _ => {}
        }
        let win = builder.build().map_err(failure)?;
        if let Err(e) = geometry::restore(app,&win,&prefs.float_mode) {
            let _ = win.destroy();
            return Err(e);
        }
        win
    };
    // Quick search follows the pointer to its monitor. Its restored position
    // remains when the pointer or monitor cannot be read.
    if kind == "quick" { let _ = geometry::place_quick(app,&window); }
    window.show().map_err(failure)?;
    if kind == "main" { *locked(&app.state::<AppState>().hidden_main_since)? = None; }
    window.set_focus().map_err(failure)?;
    if notify { let _ = app.emit_to(kind,"window-shown",kind); }
    Ok(())
}

pub fn show(app: &AppHandle, kind: &str) -> NativeResult<()> {
    let state = app.state::<AppState>();
    let _transition = locked(&state.window_gate)?;
    let prefs = locked(&state.prefs)?.clone();
    open(app,kind,&prefs)
}

/// The hotkey opens quick search, or closes it when it is already in front.
pub fn toggle_quick(app: &AppHandle) -> NativeResult<()> {
    let state = app.state::<AppState>();
    let _transition = locked(&state.window_gate)?;
    if let Some(win) = app.get_webview_window("quick") {
        if win.is_visible().map_err(failure)? && win.is_focused().map_err(failure)? {
            return dismiss(app,"quick",false);
        }
    }
    let prefs = locked(&state.prefs)?.clone();
    open(app,"quick",&prefs)
}

#[tauri::command]
pub fn set_quick_running(app: AppHandle, window: WebviewWindow, running: bool) -> NativeResult<()> {
    if window.label() != "quick" { return Err("高速検索からのみ変更できます。".into()); }
    app.state::<AppState>().quick_running.store(running, Ordering::Release);
    Ok(())
}

/// Quick search closes when another window takes focus. The check runs after
/// the event is queued, so a window shown again in the meantime stays open.
pub fn close_unfocused_quick(app: &AppHandle) -> NativeResult<()> {
    let state = app.state::<AppState>();
    let _transition = locked(&state.window_gate)?;
    if let Some(win) = app.get_webview_window("quick") {
        // The first launched application can take focus before later steps run.
        if state.quick_running.load(Ordering::Acquire) { return Ok(()); }
        if win.is_visible().map_err(failure)? && !win.is_focused().map_err(failure)? {
            return dismiss(app,"quick",false);
        }
    }
    Ok(())
}

pub fn hide(app: &AppHandle, kind: &str) -> NativeResult<()> {
    let state = app.state::<AppState>();
    let _transition = locked(&state.window_gate)?;
    let prefs = locked(&state.prefs)?.clone();
    match kind {
        "main" => match prefs.close_action.as_str() {
            "exit"=>exit_locked(app),
            "float"=>{ open(app,"float",&prefs)?; dismiss(app,"main",false) }
            _=>tray(app),
        },
        "quick"|"settings"|"float"=>dismiss(app,kind,false), "tray"=>tray(app),
        _=>Err("ウィンドウの種類が正しくありません。".into()),
    }
}

fn exit_locked(app: &AppHandle) -> NativeResult<()> {
    let state = app.state::<AppState>();
    if state.main_editing.load(Ordering::Acquire) {
        if let Some(main) = app.get_webview_window("main") {
            if main.is_minimized().map_err(failure)? { main.unminimize().map_err(failure)?; }
            geometry::repair(app, &main)?;
            main.show().map_err(failure)?;
            main.set_focus().map_err(failure)?;
            app.emit_to("main", "main-close-requested", "exit").map_err(failure)?;
            return Ok(());
        }
    }
    for win in app.webview_windows().values() { let _ = geometry::save(app,win); }
    app.exit(0);
    Ok(())
}

pub fn exit(app: &AppHandle) -> NativeResult<()> {
    let state = app.state::<AppState>();
    let _transition = locked(&state.window_gate)?;
    exit_locked(app)
}

#[tauri::command]
pub fn set_main_editing(app: AppHandle, window: WebviewWindow, editing: bool) -> NativeResult<()> {
    if window.label() != "main" { return Err("通常画面からのみ変更できます。".into()); }
    app.state::<AppState>().main_editing.store(editing, Ordering::Release);
    Ok(())
}

// WebView2 creation from synchronous native callbacks can deadlock.
pub fn dispatch(app: &AppHandle, action: impl FnOnce(&AppHandle)->NativeResult<()> + Send + 'static) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(e) = action(&app) { toberune_platform::show_error(&e); }
    });
}

// Caller holds window_gate for the duration of the setting transaction.
pub fn update_float_mode(app: &AppHandle, settings: &Settings) -> NativeResult<()> {
    if let Some(win) = app.get_webview_window("float") {
        geometry::resize_float(app,&win,&settings.float_mode,settings.float_mode=="dock",false,1)?;
    }
    Ok(())
}
#[tauri::command]
pub async fn show_window(app: AppHandle, kind: String) -> NativeResult<()> {
    blocking(move || show(&app,&kind)).await
}
#[tauri::command]
pub async fn hide_window(app: AppHandle, kind: String) -> NativeResult<()> {
    blocking(move || hide(&app,&kind)).await
}
#[tauri::command]
pub async fn exit_app(app: AppHandle) -> NativeResult<()> { blocking(move || exit(&app)).await }
#[tauri::command]
pub async fn set_float_expanded(app: AppHandle, expanded: bool, detailed: Option<bool>, pin_count: Option<u32>) -> NativeResult<()> {
    blocking(move || {
        let state = app.state::<AppState>();
        let _transition = locked(&state.window_gate)?;
        let mode = locked(&state.prefs)?.float_mode.clone();
        if let Some(win) = app.get_webview_window("float") {
            geometry::resize_float(&app,&win,&mode,expanded,detailed.unwrap_or(false),pin_count.unwrap_or(1))?;
        }
        Ok(())
    }).await
}
#[tauri::command]
pub fn start_float_drag(window: WebviewWindow) -> NativeResult<()> {
    if window.label()=="float" { window.start_dragging().map_err(failure)?; }
    Ok(())
}
#[tauri::command]
pub fn minimize_main(app: AppHandle) -> NativeResult<()> {
    if let Some(win) = app.get_webview_window("main") { win.minimize().map_err(failure)?; }
    Ok(())
}
#[tauri::command]
pub fn toggle_maximize_main(app: AppHandle) -> NativeResult<()> {
    if let Some(win) = app.get_webview_window("main") {
        let result = if win.is_maximized().map_err(failure)? { win.unmaximize() } else { win.maximize() };
        result.map_err(failure)?;
    }
    Ok(())
}
#[tauri::command]
pub fn is_main_maximized(app: AppHandle) -> NativeResult<bool> {
    app.get_webview_window("main").map_or(Ok(false), |win| win.is_maximized().map_err(failure))
}
/// Report maximize changes of the main window to its title bar button.
pub fn track_main_maximized(window: &tauri::Window) {
    let Ok(maximized) = window.is_maximized() else { return };
    if let Some(state) = window.app_handle().try_state::<AppState>() {
        if state.main_maximized.swap(maximized, Ordering::AcqRel) != maximized {
            let _ = window.app_handle().emit_to("main", "main-maximized", maximized);
        }
    }
}
