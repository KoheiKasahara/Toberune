//! Bookmark import, JSON export and import, and database generations.
//!
//! Files are chosen in a native dialog opened here, in Rust. A webview can
//! ask for an import or export but never names a path itself, so no
//! `dialog:` or `fs:` permission is granted to any window.

use crate::{blocking, failure, locked, AppState, NativeResult};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use toberune_core::parse_bookmarks;
use toberune_storage::{parse_export, read_import_file, utc_text, write_export, BackupEntry, DuplicatePolicy, ImportPlan, ImportReport};

const JSON_FILTER: &str = "Toberune データ (JSON)";
const DEFAULT_EXPORT_NAME: &str = "toberune-export.json";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    #[serde(flatten)]
    report: ImportReport,
    file: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    folders: usize,
    items: usize,
    file: String,
}

fn backup_dir(app: &AppHandle) -> NativeResult<PathBuf> {
    Ok(app.path().app_local_data_dir().map_err(failure)?.join("backups"))
}

fn file_label(path: &Path) -> String {
    path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default()
}

/// The page may suggest a file name for the save dialog, never a folder.
fn suggested_name(name: &str) -> String {
    let name = name.trim();
    let allowed = !name.is_empty() && name.chars().count() <= 100 && name.to_ascii_lowercase().ends_with(".json")
        && !name.starts_with('.') && !name.chars().any(|c| c.is_control() || r#"\/:*?"<>|"#.contains(c));
    if allowed { name.to_owned() } else { DEFAULT_EXPORT_NAME.to_owned() }
}

fn pick_file(window: &WebviewWindow, title: &str, filter: &str, extensions: &[&str]) -> NativeResult<Option<PathBuf>> {
    window.dialog().file().set_parent(window).set_title(title).add_filter(filter, extensions)
        .blocking_pick_file().map(|path| path.into_path().map_err(failure)).transpose()
}

fn import(app: &AppHandle, path: &Path, plan: ImportPlan, container: Option<&str>,
          duplicates: DuplicatePolicy) -> NativeResult<ImportResult> {
    let report = locked(&app.state::<AppState>().store)?.import_plan(&plan, container, duplicates).map_err(failure)?;
    if report.added > 0 || report.folders > 0 {
        let _ = app.emit("data-changed", ());
    }
    Ok(ImportResult { report, file: file_label(path) })
}

/// Reading and checking happen before the database is locked; the import
/// itself is one transaction.
#[tauri::command]
pub async fn import_bookmarks(app: AppHandle, window: WebviewWindow, duplicates: DuplicatePolicy,
                              folder_name: String) -> NativeResult<Option<ImportResult>> {
    blocking(move || {
        let Some(path) = pick_file(&window, "ブックマークを取り込む", "ブックマーク HTML", &["html", "htm"])? else {
            return Ok(None);
        };
        let plan = parse_bookmarks(&read_import_file(&path).map_err(failure)?).map_err(failure)?;
        import(&app, &path, plan, Some(&folder_name), duplicates).map(Some)
    }).await
}

#[tauri::command]
pub async fn import_data(app: AppHandle, window: WebviewWindow, duplicates: DuplicatePolicy) -> NativeResult<Option<ImportResult>> {
    blocking(move || {
        let Some(path) = pick_file(&window, "Toberune のデータを取り込む", JSON_FILTER, &["json"])? else {
            return Ok(None);
        };
        let plan = parse_export(&read_import_file(&path).map_err(failure)?).map_err(failure)?;
        import(&app, &path, plan, None, duplicates).map(Some)
    }).await
}

/// Without IDs, everything. With IDs, those items and the folders above them.
#[tauri::command]
pub async fn export_data(app: AppHandle, window: WebviewWindow, ids: Option<Vec<String>>,
                         file_name: String) -> NativeResult<Option<ExportResult>> {
    blocking(move || {
        // A selection that no longer exists is reported before a file is chosen.
        let mut file = locked(&app.state::<AppState>().store)?.export(ids.as_deref()).map_err(failure)?;
        let chosen = window.dialog().file().set_parent(&window).set_title("Toberune のデータを書き出す")
            .add_filter(JSON_FILTER, &["json"]).set_file_name(suggested_name(&file_name)).blocking_save_file();
        let Some(path) = chosen.map(|path| path.into_path().map_err(failure)).transpose()? else {
            return Ok(None);
        };
        let seconds = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_secs());
        file.exported_at = Some(utc_text(seconds));
        write_export(&path, &file).map_err(failure)?;
        Ok(Some(ExportResult { folders: file.folders.len(), items: file.items.len(), file: file_label(&path) }))
    }).await
}

#[tauri::command]
pub async fn list_backups(app: AppHandle) -> NativeResult<Vec<BackupEntry>> {
    blocking(move || toberune_storage::list_backups(&backup_dir(&app)?).map_err(failure)).await
}

#[tauri::command]
pub async fn create_backup(app: AppHandle) -> NativeResult<BackupEntry> {
    blocking(move || {
        let dir = backup_dir(&app)?;
        locked(&app.state::<AppState>().store)?.create_backup(&dir, SystemTime::now()).map_err(failure)
    }).await
}

/// Links, folders and the launch history return to the chosen generation.
/// Settings keep their current values: the hotkey, autostart and float mode
/// already applied in this process are written back over the restored row.
#[tauri::command]
pub async fn restore_backup(app: AppHandle, name: String) -> NativeResult<BackupEntry> {
    blocking(move || {
        let dir = backup_dir(&app)?;
        let state = app.state::<AppState>();
        let _settings_update = locked(&state.update_gate)?;
        let (settings, history_limit) = {
            let prefs = locked(&state.prefs)?;
            (serde_json::to_value(&*prefs).map_err(failure)?, prefs.history_limit)
        };
        let safety = {
            let mut store = locked(&state.store)?;
            let safety = store.restore_backup(&dir, &name, SystemTime::now()).map_err(failure)?;
            // The restore has already succeeded. If these writes fail, the
            // applied settings remain in memory and are saved with the next
            // change, and the next recorded launch trims the history.
            let _ = store.set_setting("settings", &settings);
            let _ = store.trim_history(history_limit);
            safety
        };
        locked(&state.confirmations)?.clear();
        locked(&state.icons)?.clear();
        let _ = app.emit("data-changed", ());
        Ok(safety)
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_suggested_export_name_cannot_choose_a_folder() {
        assert_eq!(suggested_name("toberune-2026-12-19.json"), "toberune-2026-12-19.json");
        for bad in [r"..\x.json", "a/b.json", "C:x.json", "x.txt", ".json", "", "a\nb.json"] {
            assert_eq!(suggested_name(bad), DEFAULT_EXPORT_NAME, "{bad}");
        }
        assert_eq!(suggested_name(&format!("{}.json", "a".repeat(100))), DEFAULT_EXPORT_NAME);
    }
}
