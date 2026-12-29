use crate::{data, geometry, settings, transfer, tray, windows};
use std::{collections::HashMap, sync::{atomic::{AtomicBool,Ordering},mpsc,Mutex,MutexGuard}};
use tauri::{AppHandle,Manager,RunEvent,WindowEvent};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{Shortcut,ShortcutState};
use toberune_storage::Store;

pub type NativeResult<T> = Result<T,String>;

pub fn failure(error: impl std::fmt::Display) -> String { error.to_string() }
pub fn locked<T>(mutex: &Mutex<T>) -> NativeResult<MutexGuard<'_,T>> {
    mutex.lock().map_err(|_| "アプリの状態を読み取れませんでした。".into())
}
pub async fn blocking<T: Send+'static>(job: impl FnOnce()->NativeResult<T> + Send+'static) -> NativeResult<T> {
    tauri::async_runtime::spawn_blocking(job).await.map_err(failure)?
}
pub struct AppState {
    pub store: Mutex<Store>,
    pub prefs: Mutex<settings::Settings>,
    pub shortcut: Mutex<Option<Shortcut>>,
    pub update_gate: Mutex<()>,
    pub window_gate: Mutex<()>,
    pub hidden_main_since: Mutex<Option<std::time::Instant>>,
    pub quick_running: AtomicBool,
    pub main_editing: AtomicBool,
    pub main_maximized: AtomicBool,
    pub notice: Mutex<Option<String>>,
    pub confirmations: Mutex<HashMap<String,data::Confirmation>>,
    pub icons: Mutex<data::IconCache>,
    pub icon_worker: tokio::sync::Semaphore,
    geometry_events: mpsc::Sender<String>,
}

static OPEN_MAIN: AtomicBool = AtomicBool::new(false);

fn setup(app: &AppHandle) -> Result<(),Box<dyn std::error::Error>> {
    let dir = app.path().app_local_data_dir()?;
    std::fs::create_dir_all(&dir)?;
    let store = Store::open(dir.join("toberune.sqlite3"))?;
    let mut prefs: settings::Settings = store.get_setting("settings")?.map(serde_json::from_value).transpose()?.unwrap_or_default();
    prefs.validate().map_err(std::io::Error::other)?;
    if let Ok(enabled) = app.autolaunch().is_enabled() { prefs.autostart = enabled; }
    let (tx,rx) = mpsc::channel();
    app.manage(AppState {
        store:Mutex::new(store),prefs:Mutex::new(prefs.clone()),shortcut:Mutex::default(),
        update_gate:Mutex::default(),window_gate:Mutex::default(),quick_running:AtomicBool::new(false),main_editing:AtomicBool::new(false),
        main_maximized:AtomicBool::new(false),notice:Mutex::default(),
        hidden_main_since:Mutex::default(), confirmations:Mutex::default(),icons:Mutex::default(),icon_worker:tokio::sync::Semaphore::new(1),geometry_events:tx,
    });
    tray::create(app)?;
    geometry::watch(app.clone(),rx);
    settings::register_at_startup(app,&prefs);
    let mut initial = prefs.startup_mode;
    if OPEN_MAIN.swap(false,Ordering::SeqCst) { initial = "main".into(); }
    if initial=="tray" && app.state::<AppState>().notice.lock().is_ok_and(|notice| notice.is_some()) {
        initial = "settings".into();
    }
    if initial!="tray" { windows::dispatch(app,move |app| windows::show(app,&initial)); }
    Ok(())
}

pub fn run() -> tauri::Result<()> {
    let app = tauri::Builder::default()
        // This plugin must precede opening the database or registering the tray.
        .plugin(tauri_plugin_single_instance::init(|app,_args,_cwd| {
            OPEN_MAIN.store(true,Ordering::SeqCst);
            if app.try_state::<AppState>().is_some() && OPEN_MAIN.swap(false,Ordering::SeqCst) {
                windows::dispatch(app,|app| windows::show(app,"main"));
            }
        }))
        .plugin(tauri_plugin_autostart::Builder::new().build())
        // Used from Rust only (see transfer.rs). No window is granted dialog permissions.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().with_handler(|app,_,event| {
            if event.state==ShortcutState::Pressed { windows::dispatch(app,windows::toggle_quick); }
        }).build())
        .setup(|app| setup(app.handle()))
        .on_window_event(|window,event| {
            let app = window.app_handle();
            match event {
                WindowEvent::CloseRequested{api,..} => {
                    api.prevent_close();
                    let label = window.label().to_owned();
                    windows::dispatch(app,move |app| windows::hide(app,&label));
                }
                WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged{..} => {
                    if let Some(state) = app.try_state::<AppState>() { let _ = state.geometry_events.send(window.label().to_owned()); }
                    if window.label()=="main" && matches!(event,WindowEvent::Resized(_)) { windows::track_main_maximized(window); }
                }
                WindowEvent::Focused(false) if window.label()=="quick" => {
                    windows::dispatch(app,windows::close_unfocused_quick);
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            data::list_items,data::list_folders,data::get_item,data::create_item,data::create_items,data::update_item,
            data::set_pinned,data::set_favorite,data::duplicate_items,data::delete_items,data::trash_items,data::restore_items,data::empty_trash,data::trash_count,
            data::move_items,data::reorder_items,
            data::detect_kind,data::create_folder,data::rename_folder,data::move_folder,data::delete_folder,data::import_paths,data::launch_item,data::launch_expanded,data::record_item_usage,data::item_icon,
            data::list_workspaces,data::create_workspace,data::rename_workspace,data::delete_workspace,
            data::list_smart_folders,data::save_smart_folder,data::delete_smart_folder,data::list_smart_folder_items,
            data::list_launch_groups,data::save_launch_group,data::delete_launch_group,
            data::app_running,data::check_web_link,data::maintenance_report,data::replace_path_prefix,data::analytics_summary,data::capture_workspace_snapshot,
            data::open_url,data::web_search,data::clear_history,data::history_size,windows::toggle_maximize_main,windows::is_main_maximized,
            transfer::import_bookmarks,transfer::import_data,transfer::export_data,
            transfer::list_backups,transfer::create_backup,transfer::restore_backup,
            settings::get_settings,settings::update_settings,settings::get_startup_notice,windows::show_window,windows::hide_window,
            windows::set_quick_running,windows::set_main_idle,windows::set_float_expanded,windows::start_float_drag,windows::set_main_editing,windows::minimize_main,windows::exit_app,
        ])
        .build(tauri::generate_context!())?;
    app.run(|_,event| {
        if let RunEvent::ExitRequested { code:None,api,.. } = event {
            // Destroying the final WebView leaves the tray alive. Explicit exit
            // includes a code, allowing Tauri to release the native registrations.
            api.prevent_exit();
        }
    });
    Ok(())
}
