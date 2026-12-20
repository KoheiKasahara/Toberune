use crate::{blocking, failure, locked, AppState, NativeResult};
use serde::Deserialize;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use toberune_core::{classify_target, ItemKind};
use toberune_storage::{Folder, Item, ItemInput, ItemPage, ListQuery, Store};

async fn query<T: Send + 'static>(
    app: AppHandle, changed: bool,
    work: impl FnOnce(&mut Store) -> toberune_storage::Result<T> + Send + 'static,
) -> NativeResult<T> {
    blocking(move || {
        let state = app.state::<AppState>();
        let value = work(&mut *locked(&state.store)?).map_err(failure)?;
        if changed { let _ = app.emit("data-changed", ()); }
        Ok(value)
    }).await
}

#[tauri::command]
pub async fn list_items(app: AppHandle, query: ListQuery) -> NativeResult<ItemPage> {
    self::query(app, false, move |s| s.list(&query)).await
}
#[tauri::command]
pub async fn list_folders(app: AppHandle) -> NativeResult<Vec<Folder>> {
    query(app, false, |s| s.folders()).await
}
#[tauri::command]
pub async fn get_item(app: AppHandle, id: String) -> NativeResult<Item> {
    query(app, false, move |s| s.get_item(&id)).await
}
#[tauri::command]
pub async fn create_item(app: AppHandle, input: ItemInput) -> NativeResult<Item> {
    query(app, true, move |s| s.create_item(&input)).await
}
#[tauri::command]
pub async fn create_items(app: AppHandle, inputs: Vec<ItemInput>) -> NativeResult<Vec<Item>> {
    query(app, true, move |s| s.create_items(&inputs)).await
}
#[tauri::command]
pub async fn update_item(app: AppHandle, id: String, input: ItemInput) -> NativeResult<Item> {
    query(app, true, move |s| s.update_item(&id, &input)).await
}
#[tauri::command]
pub async fn set_pinned(app: AppHandle, id: String, pinned: bool) -> NativeResult<Item> {
    query(app, true, move |s| s.set_pinned(&id, pinned)).await
}
#[tauri::command]
pub async fn set_favorite(app: AppHandle, id: String, favorite: bool) -> NativeResult<Item> {
    query(app, true, move |s| s.set_favorite(&id, favorite)).await
}
#[tauri::command]
pub async fn duplicate_items(app: AppHandle, ids: Vec<String>) -> NativeResult<Vec<Item>> {
    query(app, true, move |s| s.duplicate_items(&ids)).await
}
/// A deletion up to this size can be undone once. Larger batches are not kept
/// in memory while the app stays resident.
const UNDO_LIMIT: usize = 1000;

/// Returns whether `undo_delete` can restore this batch.
#[tauri::command]
pub async fn delete_items(app: AppHandle, ids: Vec<String>) -> NativeResult<bool> {
    blocking(move || {
        let state = app.state::<AppState>();
        let removed = locked(&state.store)?.remove_items(&ids).map_err(failure)?;
        let undoable = removed.len() <= UNDO_LIMIT;
        *locked(&state.deleted)? = if undoable { removed } else { Vec::new() };
        let _ = app.emit("data-changed", ());
        Ok(undoable)
    }).await
}
/// Restores the most recent deletion with its IDs and order.
#[tauri::command]
pub async fn undo_delete(app: AppHandle) -> NativeResult<usize> {
    blocking(move || {
        let state = app.state::<AppState>();
        let items = std::mem::take(&mut *locked(&state.deleted)?);
        if items.is_empty() {
            return Err("元に戻せる削除はありません。".into());
        }
        let restored = locked(&state.store)?.restore_items(&items);
        match restored {
            Ok(rows) => {
                let _ = app.emit("data-changed", ());
                Ok(rows.len())
            }
            Err(error) => {
                *locked(&state.deleted)? = items;
                Err(failure(error))
            }
        }
    }).await
}
#[tauri::command]
pub async fn move_items(app: AppHandle, ids: Vec<String>, folder_id: Option<String>, before_id: Option<String>) -> NativeResult<()> {
    query(app, true, move |s| s.move_items(&ids, folder_id.as_deref(), before_id.as_deref())).await
}
#[tauri::command]
pub async fn reorder_items(app: AppHandle, ids: Vec<String>, before_id: Option<String>) -> NativeResult<()> {
    query(app, true, move |s| s.reorder_items(&ids, before_id.as_deref())).await
}
#[tauri::command]
pub async fn create_folder(app: AppHandle, name: String, parent_id: Option<String>) -> NativeResult<Folder> {
    query(app, true, move |s| s.create_folder(&name, parent_id.as_deref())).await
}
#[tauri::command]
pub async fn rename_folder(app: AppHandle, id: String, name: String) -> NativeResult<Folder> {
    query(app, true, move |s| s.rename_folder(&id, &name)).await
}
#[tauri::command]
pub async fn move_folder(
    app: AppHandle,
    id: String,
    parent_id: Option<String>,
    before_id: Option<String>,
    append: Option<bool>,
) -> NativeResult<()> {
    query(app, true, move |store| {
        if before_id.is_some() || append.unwrap_or(false) {
            store.move_folder_before(&id, parent_id.as_deref(), before_id.as_deref())
        } else {
            store.move_folder(&id, parent_id.as_deref())
        }
    }).await
}
#[tauri::command]
pub async fn delete_folder(app: AppHandle, id: String) -> NativeResult<()> {
    query(app, true, move |s| s.delete_folder(&id)).await
}

#[tauri::command]
pub async fn clear_history(app: AppHandle) -> NativeResult<()> {
    query(app, true, |s| s.clear_history()).await
}
#[tauri::command]
pub async fn history_size(app: AppHandle) -> NativeResult<u64> {
    query(app, false, |s| s.history_len()).await
}

#[tauri::command]
pub async fn detect_kind(target: String) -> NativeResult<ItemKind> {
    blocking(move || Ok(classify_target(&target, toberune_platform::is_local_directory(&target)))).await
}

#[tauri::command]
pub async fn import_paths(app: AppHandle, paths: Vec<String>, folder_id: Option<String>) -> NativeResult<Vec<Item>> {
    blocking(move || {
        toberune_platform::validate_drop_batch(&paths)?;
        let mut inputs = Vec::with_capacity(paths.len());
        for target in &paths {
            let directory = toberune_platform::is_local_directory(target);
            inputs.push(ItemInput::from_target(target, directory, folder_id.clone()).map_err(failure)?);
        }
        let state = app.state::<AppState>();
        let items = locked(&state.store)?.create_items(&inputs).map_err(failure)?;
        let _ = app.emit("data-changed", ());
        Ok(items)
    }).await
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
pub struct ExpectedLaunch {
    target: String,
    kind: ItemKind,
    args: Vec<String>,
}

impl ExpectedLaunch {
    fn matches(&self, input: &ItemInput) -> bool {
        self.target == input.target && self.kind == input.kind && self.args == input.args
    }
}

pub struct Confirmation { id: String, input: ItemInput, since: Instant }

impl Confirmation {
    fn approves(&self, id: &str, input: &ItemInput, expected: Option<&ExpectedLaunch>) -> bool {
        self.id == id && self.input == *input && self.since.elapsed() < Duration::from_secs(120) &&
            expected.is_some_and(|shown| shown.matches(input))
    }
}

#[tauri::command]
pub async fn launch_item(app: AppHandle, window: WebviewWindow, id: String, confirmed: bool,
                         expected: Option<ExpectedLaunch>) -> NativeResult<&'static str> {
    let label = window.label().to_owned();
    blocking(move || {
        let state = app.state::<AppState>();
        let input = locked(&state.store)?.get_item(&id).map_err(failure)?.input;
        let directory = toberune_platform::is_local_directory(&input.target);
        let plan = toberune_platform::prepare_launch(&input.target, input.kind, &input.args, directory)?;
        // The plan passed to the operating system is built from exactly the
        // snapshot compared here; a concurrent edit cannot substitute targets.
        if confirmed || plan.confirmation_required {
            let mut pending = locked(&state.confirmations)?;
            let approved = pending.remove(&label).is_some_and(|old| confirmed && old.approves(&id, &input, expected.as_ref()));
            if !approved {
                pending.insert(label, Confirmation { id, input, since: Instant::now() });
                return Ok("confirmationRequired");
            }
        }
        toberune_platform::launch(&plan)?;
        record_launch(&app, &id);
        Ok("opened")
    }).await
}

/// Only a launch the operating system accepted reaches the history. The item
/// may have been deleted meanwhile; a failed record never fails the launch.
fn record_launch(app: &AppHandle, id: &str) {
    let state = app.state::<AppState>();
    let Ok((true, limit)) = locked(&state.prefs).map(|prefs| (prefs.record_history, prefs.history_limit)) else { return };
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_millis() as i64);
    let recorded = locked(&state.store).is_ok_and(|mut store| store.record_launch(id, now, limit).is_ok());
    if recorded { let _ = app.emit("data-changed", ()); }
}

/// Typed quick-search addresses open only as ordinary web links: the same
/// launch policy as a registered Web item, without any confirmation path.
fn open_web(url: &str) -> NativeResult<&'static str> {
    let plan = toberune_platform::prepare_launch(url, ItemKind::Web, &[], false)?;
    if plan.confirmation_required || classify_target(url, false) != ItemKind::Web {
        return Err("HTTP(S) の URL を入力してください。".into());
    }
    toberune_platform::launch(&plan)?;
    Ok("opened")
}

#[tauri::command]
pub async fn open_url(url: String) -> NativeResult<&'static str> {
    blocking(move || open_web(url.trim())).await
}

#[tauri::command]
pub async fn web_search(app: AppHandle, text: String) -> NativeResult<&'static str> {
    blocking(move || {
        let url = locked(&app.state::<AppState>().prefs)?.search_url(&text)?;
        open_web(url.as_str())
    }).await
}

// Only the active extraction occupies a blocking worker. Requests for the
// same target recheck the LRU after the permit arrives and reuse its result.
type IconKey = (String, ItemKind);

#[derive(Default)]
pub struct IconCache {
    generation: u64,
    entries: std::collections::VecDeque<(IconKey, Option<String>)>,
}

impl IconCache {
    pub fn clear(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.entries.clear();
    }

    fn get(&mut self, key: &IconKey) -> Option<Option<String>> {
        let index = self.entries.iter().position(|(existing, _)| existing == key)?;
        let entry = self.entries.remove(index)?;
        let icon = entry.1.clone();
        self.entries.push_back(entry);
        Some(icon)
    }
}

#[tauri::command]
pub async fn item_icon(app: AppHandle, id: String) -> NativeResult<Option<String>> {
    let input = query(app.clone(), false, move |store| store.get_item(&id)).await?.input;
    // Neither URLs nor paths longer than the native Unicode path limit need
    // an entry in the cache. Cap the resident memory for path keys as well.
    if matches!(classify_target(&input.target, false), ItemKind::Web | ItemKind::Uri | ItemKind::Unc)
        || input.target.encode_utf16().take(32768).count() >= 32768 {
        return Ok(None);
    }
    let key = (input.target, input.kind);
    let state = app.state::<AppState>();
    let generation = {
        let mut cache = locked(&state.icons)?;
        if let Some(hit) = cache.get(&key) { return Ok(hit); }
        cache.generation
    };
    let _worker = state.icon_worker.acquire().await.map_err(failure)?;
    {
        let mut cache = locked(&state.icons)?;
        if cache.generation != generation { return Ok(None); }
        if let Some(hit) = cache.get(&key) { return Ok(hit); }
    }
    let (key, icon) = blocking(move || {
        let icon = toberune_platform::shell_icon(&key.0, key.1);
        Ok((key, icon))
    }).await?;
    let mut cache = locked(&state.icons)?;
    if cache.generation != generation { return Ok(None); }
    if cache.entries.len() == 128 { cache.entries.pop_front(); }
    cache.entries.push_back((key, icon.clone()));
    Ok(icon)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn confirmation_binds_displayed_arguments_and_target() {
        let item = ItemInput::from_target(r"C:\Apps\sample.exe", false, None).unwrap();
        let expected = ExpectedLaunch { target: item.target.clone(), kind: item.kind, args: item.args.clone() };
        let pending = Confirmation { id: "a".into(), input: item.clone(), since: Instant::now() };
        assert!(pending.approves("a", &item, Some(&expected)));
        assert!(!pending.approves("a", &item, None));
        let mut changed = item.clone();
        changed.args.push("other".into());
        assert!(!pending.approves("a", &changed, Some(&expected)));
        changed = item;
        changed.target = r"C:\Apps\other.exe".into();
        assert!(!pending.approves("a", &changed, Some(&expected)));
    }
}
