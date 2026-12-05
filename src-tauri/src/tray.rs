use crate::windows;
use tauri::{image::Image, menu::{Menu,MenuItem,PredefinedMenuItem}, tray::{MouseButton,MouseButtonState,TrayIconBuilder,TrayIconEvent}, AppHandle};

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let main = MenuItem::with_id(app,"main","通常画面を開く",true,None::<&str>)?;
    let quick = MenuItem::with_id(app,"quick","高速検索",true,None::<&str>)?;
    let float = MenuItem::with_id(app,"float","フロートを表示",true,None::<&str>)?;
    let settings = MenuItem::with_id(app,"settings","設定",true,None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let exit = MenuItem::with_id(app,"exit","完全終了",true,None::<&str>)?;
    let menu = Menu::with_items(app,&[&main,&quick,&float,&settings,&separator,&exit])?;
    TrayIconBuilder::with_id("launcher").icon(Image::from_bytes(include_bytes!("../icons/icon.png"))?)
        .tooltip("Toberune").menu(&menu).show_menu_on_left_click(false)
        .on_menu_event(|app,event| {
            let id = event.id().as_ref().to_owned();
            windows::dispatch(app,move |app| if id=="exit" { windows::exit(app) } else { windows::show(app,&id) });
        })
        .on_tray_icon_event(|tray,event| {
            match event {
                TrayIconEvent::Enter { .. } => windows::tray_hover(tray.app_handle(), true),
                TrayIconEvent::Leave { .. } => windows::tray_hover(tray.app_handle(), false),
                TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } =>
                    windows::dispatch(tray.app_handle(), |app| windows::show(app, "main")),
                _ => {}
            }
        }).build(app)?;
    Ok(())
}
