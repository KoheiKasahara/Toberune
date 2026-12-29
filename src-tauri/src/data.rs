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
pub async fn list_folders(app: AppHandle, workspace_id: Option<String>) -> NativeResult<Vec<Folder>> {
    query(app, false, move |s| s.folders_in_workspace(workspace_id.as_deref())).await
}
#[tauri::command]
pub async fn get_item(app: AppHandle, id: String) -> NativeResult<Item> {
    query(app, false, move |s| s.get_item(&id)).await
}
#[tauri::command]
pub async fn create_item(app: AppHandle, input: ItemInput, workspace_id: Option<String>) -> NativeResult<Item> {
    query(app, true, move |s| s.create_item_in_workspace(&input, workspace_id.as_deref())).await
}
#[tauri::command]
pub async fn create_items(app: AppHandle, inputs: Vec<ItemInput>, workspace_id: Option<String>) -> NativeResult<Vec<Item>> {
    query(app, true, move |s| s.create_items_in_workspace(&inputs, workspace_id.as_deref())).await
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
#[tauri::command]
pub async fn delete_items(app: AppHandle, ids: Vec<String>) -> NativeResult<()> {
    query(app, true, move |s| s.delete_items(&ids)).await
}
#[tauri::command]
pub async fn trash_items(app: AppHandle, ids: Vec<String>) -> NativeResult<()> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |t| t.as_millis() as i64);
    query(app, true, move |s| s.trash_items(&ids, now)).await
}
#[tauri::command]
pub async fn restore_items(app: AppHandle, ids: Vec<String>) -> NativeResult<()> {
    query(app, true, move |s| s.restore_items(&ids)).await
}
#[tauri::command]
pub async fn empty_trash(app: AppHandle, workspace_id: Option<String>) -> NativeResult<usize> {
    query(app, true, move |s| s.empty_trash(workspace_id.as_deref())).await
}
#[tauri::command]
pub async fn trash_count(app: AppHandle, workspace_id: Option<String>) -> NativeResult<u64> {
    query(app, false, move |s| s.trash_count(workspace_id.as_deref())).await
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
pub async fn create_folder(app: AppHandle, name: String, parent_id: Option<String>, workspace_id: Option<String>) -> NativeResult<Folder> {
    query(app, true, move |s| s.create_folder_in_workspace(&name, parent_id.as_deref(), workspace_id.as_deref())).await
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
pub async fn list_workspaces(app: AppHandle) -> NativeResult<Vec<toberune_storage::Workspace>> {
    query(app, false, |s| s.list_workspaces()).await
}
#[tauri::command]
pub async fn create_workspace(app: AppHandle, name: String) -> NativeResult<toberune_storage::Workspace> {
    query(app, true, move |s| s.create_workspace(&name)).await
}
#[tauri::command]
pub async fn rename_workspace(app: AppHandle, id: String, name: String) -> NativeResult<toberune_storage::Workspace> {
    query(app, true, move |s| s.rename_workspace(&id, &name)).await
}
#[tauri::command]
pub async fn delete_workspace(app: AppHandle, id: String) -> NativeResult<()> {
    query(app, true, move |s| s.delete_workspace(&id)).await
}
#[tauri::command]
pub async fn list_smart_folders(app: AppHandle, workspace_id: Option<String>) -> NativeResult<Vec<toberune_storage::SmartFolder>> {
    query(app, false, move |s| s.list_smart_folders(workspace_id.as_deref())).await
}
#[tauri::command]
pub async fn save_smart_folder(
    app: AppHandle, id: Option<String>, workspace_id: Option<String>, name: String,
    criteria: toberune_storage::SmartCriteria,
) -> NativeResult<toberune_storage::SmartFolder> {
    query(app, true, move |s| s.save_smart_folder(id.as_deref(), workspace_id.as_deref(), &name, &criteria)).await
}
#[tauri::command]
pub async fn delete_smart_folder(app: AppHandle, id: String) -> NativeResult<()> {
    query(app, true, move |s| s.delete_smart_folder(&id)).await
}
#[tauri::command]
pub async fn list_smart_folder_items(app: AppHandle, id: String, offset: u32, limit: u32) -> NativeResult<ItemPage> {
    query(app, false, move |s| s.list_smart_folder_items(&id, offset, limit)).await
}
#[tauri::command]
pub async fn list_launch_groups(app: AppHandle, workspace_id: Option<String>) -> NativeResult<Vec<toberune_storage::LaunchGroup>> {
    query(app, false, move |s| s.list_launch_groups(workspace_id.as_deref())).await
}
#[tauri::command]
pub async fn save_launch_group(
    app: AppHandle, id: Option<String>, workspace_id: Option<String>, name: String,
    entries: Vec<toberune_storage::LaunchGroupEntry>,
) -> NativeResult<toberune_storage::LaunchGroup> {
    query(app, true, move |s| s.save_launch_group(id.as_deref(), workspace_id.as_deref(), &name, &entries)).await
}
#[tauri::command]
pub async fn delete_launch_group(app: AppHandle, id: String) -> NativeResult<()> {
    query(app, true, move |s| s.delete_launch_group(&id)).await
}
#[tauri::command]
pub async fn app_running(app: AppHandle, id: String) -> NativeResult<bool> {
    let item = query(app, false, move |s| s.get_item(&id)).await?;
    if item.input.kind != ItemKind::App || !item.input.args.is_empty() || item.deleted_at.is_some() {
        return Ok(false);
    }
    blocking(move || Ok(toberune_platform::app_window_exists(&item.input.target))).await
}

/// Only probe a registered address that the user has just reviewed. Release the DB
/// lock before network I/O and never forward the request to a redirect target.
#[tauri::command]
pub async fn check_web_link(app: AppHandle, id: String, expected: String) -> NativeResult<u16> {
    let item = query(app, false, move |s| s.get_item(&id)).await?;
    if item.deleted_at.is_some() || item.input.kind != ItemKind::Web || item.input.target != expected
        || toberune_core::has_placeholders(&expected) {
        return Err("対象が変更されたか、確認できないリンクです。".into());
    }
    probe_url(&expected).await
}

async fn probe_url(expected: &str) -> NativeResult<u16> {
    let url = reqwest::Url::parse(expected).map_err(|_| "無効なURLです。")?;
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
        return Err("認証情報を含まない HTTP(S) のみ確認できます。".into());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8))
        .build().map_err(|_| "通信を初期化できません。")?;
    let response = client.head(url).send().await.map_err(|_| "接続できず判定できませんでした。")?;
    Ok(response.status().as_u16())
}

#[tauri::command]
pub async fn maintenance_report(app: AppHandle, workspace_id: Option<String>) -> NativeResult<toberune_storage::MaintenanceReport> {
    query(app, false, move |s| s.maintenance_report(workspace_id.as_deref(), |p| std::path::Path::new(p).exists())).await
}
#[tauri::command]
pub async fn replace_path_prefix(
    app: AppHandle, workspace_id: Option<String>, from_prefix: String, to_prefix: String, dry_run: bool,
) -> NativeResult<Vec<toberune_storage::PathReplacePreview>> {
    query(app, !dry_run, move |s| s.replace_path_prefix(workspace_id.as_deref(), &from_prefix, &to_prefix, dry_run)).await
}
#[tauri::command]
pub async fn analytics_summary(app: AppHandle, workspace_id: Option<String>) -> NativeResult<toberune_storage::AnalyticsSummary> {
    query(app, false, move |s| s.analytics_summary(workspace_id.as_deref())).await
}
#[tauri::command]
pub async fn capture_workspace_snapshot() -> NativeResult<Vec<toberune_storage::SnapshotEntry>> {
    blocking(|| Ok(toberune_platform::capture_workspace_snapshot())).await
}
#[tauri::command]
pub async fn record_item_usage(app: AppHandle, id: String) -> NativeResult<()> {
    blocking(move || { record_launch(&app, &id); Ok(()) }).await
}
#[tauri::command]
pub async fn launch_expanded(app: AppHandle, id: String, target: String, kind: ItemKind, args: Vec<String>) -> NativeResult<&'static str> {
    blocking(move || {
        let directory = toberune_platform::is_local_directory(&target);
        let plan = toberune_platform::prepare_launch(&target, kind, &args, directory)?;
        toberune_platform::launch(&plan)?;
        record_launch(&app, &id);
        Ok("opened")
    }).await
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
        let item = locked(&state.store)?.get_item(&id).map_err(failure)?;
        let input = item.input;
        if item.deleted_at.is_some() || expected.as_ref().is_some_and(|shown| !shown.matches(&input)) {
            return Err("起動対象が変更されています。内容を再確認してください。".into());
        }
        let directory = toberune_platform::is_local_directory(&input.target);
        let plan = toberune_platform::prepare_launch(&input.target, input.kind, &input.args, directory)?;
        // The plan passed to the operating system is built from exactly the
        // snapshot compared here; a concurrent edit cannot substitute targets.
        let ask = plan.confirmation_required && locked(&state.prefs)?.confirm_launch;
        if confirmed || ask {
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
    fn web_check_uses_head_and_does_not_follow_redirects() {
        use std::io::{BufRead, BufReader, Write};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/check", server.local_addr().unwrap());
        let responder = std::thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            let mut reader = BufReader::new(&stream);
            let mut request = String::new();
            reader.read_line(&mut request).unwrap();
            assert!(request.starts_with("HEAD /check "));
            for line in reader.lines() {
                if line.unwrap().is_empty() { break; }
            }
            stream.write_all(b"HTTP/1.1 302 Found\r\nLocation: /next\r\nContent-Length: 0\r\n\r\n").unwrap();
        });
        tauri::async_runtime::block_on(async {
            assert!(probe_url("file:///C:/test").await.is_err());
            assert!(probe_url("https://user:pw@example.test/").await.is_err());
            assert_eq!(probe_url(&url).await.unwrap(), 302);
        });
        responder.join().unwrap();
    }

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
