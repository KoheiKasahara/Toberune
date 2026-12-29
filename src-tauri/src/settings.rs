use crate::{blocking, failure, locked, windows, AppState, NativeResult};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};
use toberune_core::SortKey;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub struct Settings {
    pub theme: String,
    view: String,
    sort: SortKey,
    descending: bool,
    column_widths: BTreeMap<String, u32>,
    pub hotkey: String,
    pub close_action: String,
    pub autostart: bool,
    pub startup_mode: String,
    pub float_mode: String,
    pub always_on_top: bool,
    pub search_engine: String,
    /// Successful launches are added to the history only while this is on.
    pub record_history: bool,
    /// The number of launches the history retains.
    pub history_limit: u32,
    /// Targets such as applications, scripts, shortcuts and custom URIs ask
    /// before launching only while this is on.
    pub confirm_launch: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "light".into(), view: "list".into(), sort: SortKey::Manual,
            descending: false, column_widths: BTreeMap::new(), hotkey: "Alt+K".into(),
            close_action: "tray".into(), autostart: false, startup_mode: "main".into(),
            float_mode: "dock".into(), always_on_top: true, search_engine: "google".into(),
            record_history: true, history_limit: 1000, confirm_launch: true,
        }
    }
}

impl Settings {
    /// The address of the configured search engine for a quick-search query.
    pub fn search_url(&self, text: &str) -> NativeResult<tauri::Url> {
        let base = match self.search_engine.as_str() {
            "google" => "https://www.google.com/search",
            "bing" => "https://www.bing.com/search",
            "duckduckgo" => "https://duckduckgo.com/",
            _ => return Err("設定で Web 検索に使うサイトを選んでください。".into()),
        };
        let text = text.trim();
        if text.is_empty() || text.chars().count() > 2048 || text.chars().any(char::is_control) {
            return Err("検索する語を確認してください。".into());
        }
        tauri::Url::parse_with_params(base, [("q", text)]).map_err(failure)
    }

    pub fn validate(&self) -> NativeResult<()> {
        if !matches!(self.theme.as_str(), "light" | "dark" | "system") || !matches!(self.view.as_str(), "list" | "cards")
            || !matches!(self.close_action.as_str(), "tray" | "float" | "exit")
            || !matches!(self.startup_mode.as_str(), "main" | "tray" | "float")
            || !matches!(self.float_mode.as_str(), "dock" | "button" | "edge")
            || !matches!(self.search_engine.as_str(), "google" | "bing" | "duckduckgo" | "none")
            || self.sort == SortKey::Relevance {
            return Err("表示設定の値が正しくありません。".into());
        }
        if !(10..=10_000).contains(&self.history_limit) {
            return Err("起動履歴の保持件数は 10～10000 で指定してください。".into());
        }
        if self.column_widths.iter().any(|(key, width)|
            !matches!(key.as_str(), "name" | "kind" | "target" | "tags") || !(40..=4096).contains(width)) {
            return Err("列幅は 40～4096 の整数で指定してください。".into());
        }
        if self.hotkey.is_empty() || self.hotkey.len() > 80 || self.hotkey.parse::<Shortcut>().is_err() {
            return Err("ホットキーの組み合わせを確認してください。".into());
        }
        Ok(())
    }

    fn with_patch(&self, patch: Map<String, Value>) -> NativeResult<Self> {
        let mut merged = serde_json::to_value(self).map_err(failure)?;
        for (key, value) in patch {
            if key == "columnWidths" {
                let widths = value.as_object().ok_or("列幅の形式が正しくありません。")?;
                merged["columnWidths"].as_object_mut().expect("serialized map").extend(widths.clone());
            } else { merged[key] = value; }
        }
        let next: Self = serde_json::from_value(merged).map_err(|_| "設定の形式が正しくありません。")?;
        next.validate()?;
        Ok(next)
    }
}

fn set_autostart(app: &AppHandle, enabled: bool) -> NativeResult<()> {
    let manager = app.autolaunch();
    (if enabled { manager.enable() } else { manager.disable() })
        .map_err(|e| format!("ログオン時の起動設定を変更できません ({e})。"))
}

fn register(app: &AppHandle, shortcut: Shortcut) -> NativeResult<()> {
    app.global_shortcut().register(shortcut)
        .map_err(|_| "ホットキーを登録できません。他のアプリとの競合を確認してください。".into())
}

pub fn record_notice(app: &AppHandle, message: String) {
    let state = app.state::<AppState>();
    if let Ok(mut notice) = state.notice.lock() { *notice = Some(message.clone()); }
    let _ = app.emit("hotkey-error", message);
}

pub fn register_at_startup(app: &AppHandle, settings: &Settings) {
    let result = settings.hotkey.parse::<Shortcut>().map_err(failure).and_then(|key| {
        register(app, key)?;
        *locked(&app.state::<AppState>().shortcut)? = Some(key);
        Ok(())
    });
    if let Err(message) = result { record_notice(app, message); }
}

#[tauri::command]
pub fn get_startup_notice(app: AppHandle) -> NativeResult<Option<String>> {
    Ok(locked(&app.state::<AppState>().notice)?.clone())
}
#[tauri::command]
pub fn get_settings(app: AppHandle) -> NativeResult<Settings> {
    Ok(locked(&app.state::<AppState>().prefs)?.clone())
}
#[tauri::command]
pub async fn update_settings(app: AppHandle, window: tauri::WebviewWindow, patch: Map<String, Value>) -> NativeResult<Settings> {
    let explicit_save = window.label() == "settings";
    blocking(move || apply(&app, patch, explicit_save)).await
}

fn apply(app: &AppHandle, patch: Map<String, Value>, explicit_save: bool) -> NativeResult<Settings> {
    let state = app.state::<AppState>();
    // Serialize concurrent updates without holding the database while a plugin
    // dispatches to the window thread.
    let _update = locked(&state.update_gate)?;
    let old = locked(&state.prefs)?.clone();
    let old_key = *locked(&state.shortcut)?;
    let hotkey_requested = patch.contains_key("hotkey") || explicit_save && old_key.is_none();
    let auto_requested = patch.contains_key("autostart");
    let next = old.with_patch(patch)?;
    let next_key = next.hotkey.parse::<Shortcut>().map_err(failure)?;
    let switch_key = hotkey_requested && old_key != Some(next_key);
    let old_auto = if auto_requested { app.autolaunch().is_enabled().map_err(failure)? } else { next.autostart };
    let change_auto = old_auto != next.autostart;
    if switch_key { register(app, next_key)?; }
    let mut auto_changed = false;
    let mut old_unregistered = false;
    let mut history_trimmed = false;
    let _windows = locked(&state.window_gate)?;
    let install = (|| {
        if change_auto { set_autostart(app, next.autostart)?; auto_changed = true; }
        if switch_key {
            if let Some(key) = old_key {
                app.global_shortcut().unregister(key).map_err(failure)?;
                old_unregistered = true;
            }
        }
        if old.always_on_top != next.always_on_top {
            if let Some(float) = app.get_webview_window("float") {
                float.set_always_on_top(next.always_on_top).map_err(failure)?;
            }
        }
        if old.float_mode != next.float_mode { windows::update_float_mode(app, &next)?; }
        let value = serde_json::to_value(&next).map_err(failure)?;
        let mut store = locked(&state.store)?;
        store.set_setting("settings", &value).map_err(failure)?;
        // A lower limit applies now. Should this fail, the next recorded
        // launch trims the history to the saved limit.
        if next.history_limit < old.history_limit {
            history_trimmed = store.trim_history(next.history_limit).is_ok_and(|removed| removed > 0);
        }
        Ok(())
    })();
    if let Err(error) = install {
        if let Some(float) = app.get_webview_window("float") { let _ = float.set_always_on_top(old.always_on_top); }
        if old.float_mode != next.float_mode { let _ = windows::update_float_mode(app, &old); }
        if auto_changed { let _ = set_autostart(app, old_auto); }
        if switch_key {
            let _ = app.global_shortcut().unregister(next_key);
            if let Some(key) = old_key.filter(|_| old_unregistered) {
                if let Err(message) = register(app, key) {
                    *locked(&state.shortcut)? = None;
                    record_notice(app, message);
                }
            }
        }
        return Err(error);
    }
    if hotkey_requested {
        *locked(&state.shortcut)? = Some(next_key);
        *locked(&state.notice)? = None;
    }
    *locked(&state.prefs)? = next.clone();
    let _ = app.emit("settings-changed", ());
    if history_trimmed { let _ = app.emit("data-changed", ()); }
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_urls_encode_the_query_and_respect_the_engine() {
        let mut settings = Settings::default();
        let url = settings.search_url(" 議事録 & a+b ").unwrap();
        assert_eq!(url.host_str(), Some("www.google.com"));
        assert_eq!(url.query_pairs().next().unwrap().1, "議事録 & a+b");
        settings.search_engine = "duckduckgo".into();
        assert_eq!(settings.search_url("x").unwrap().as_str(), "https://duckduckgo.com/?q=x");
        settings.search_engine = "none".into();
        assert!(settings.search_url("x").is_err());
        assert!(Settings::default().search_url("  ").is_err());
    }

    #[test]
    fn relevance_and_unknown_engines_are_not_saved_settings() {
        let mut settings = Settings::default();
        settings.sort = SortKey::Relevance;
        assert!(settings.validate().is_err());
        let mut settings = Settings::default();
        settings.search_engine = "example".into();
        assert!(settings.validate().is_err());
        assert!(Settings::default().validate().is_ok());
    }

    #[test]
    fn history_settings_default_on_and_bound_the_limit() {
        // Settings saved before the history existed load with recording on.
        let saved: Settings = serde_json::from_value(serde_json::json!({ "theme": "dark" })).unwrap();
        assert!(saved.record_history);
        assert_eq!(saved.history_limit, 1000);
        for sort in [SortKey::Recent, SortKey::Frequent] {
            assert!(Settings { sort, ..Settings::default() }.validate().is_ok());
        }
        for (limit, valid) in [(9, false), (10, true), (10_000, true), (10_001, false)] {
            assert_eq!(Settings { history_limit: limit, ..Settings::default() }.validate().is_ok(), valid);
        }
        let patch = serde_json::json!({ "recordHistory": false, "historyLimit": 100 });
        let next = Settings::default().with_patch(patch.as_object().unwrap().clone()).unwrap();
        assert!(!next.record_history);
        assert_eq!(next.history_limit, 100);
    }

    #[test]
    fn launch_confirmation_defaults_on_and_can_be_turned_off() {
        // Settings saved before the option existed keep asking.
        let saved: Settings = serde_json::from_value(serde_json::json!({ "theme": "dark" })).unwrap();
        assert!(saved.confirm_launch);
        let patch = serde_json::json!({ "confirmLaunch": false });
        assert!(!Settings::default().with_patch(patch.as_object().unwrap().clone()).unwrap().confirm_launch);
    }
}
