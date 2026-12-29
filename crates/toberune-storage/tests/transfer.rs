use rusqlite::Connection;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use toberune_core::parse_bookmarks;
use toberune_core::transfer::{ImportPlan, PlannedFolder, PlannedItem};
use toberune_storage::{
    list_backups, parse_export, read_import_file, write_export, BackupKind, DuplicatePolicy, ItemInput, ItemKind,
    ListQuery, Store, BACKUP_GENERATIONS, RESTORE_GENERATIONS,
};

fn web(name: &str, target: &str, folder: Option<&str>) -> ItemInput {
    ItemInput {
        name: name.into(),
        target: target.into(),
        kind: ItemKind::Web,
        folder_id: folder.map(str::to_owned),
        memo: String::new(),
        tags: Vec::new(),
        aliases: Vec::new(),
        favorite: false,
        pinned: false,
        args: Vec::new(),
    }
}

fn names(store: &Store) -> Vec<String> {
    store.list(&ListQuery { limit: 1000, ..Default::default() }).unwrap().items.into_iter().map(|i| i.input.name).collect()
}

fn total(store: &Store) -> u64 {
    store.list(&ListQuery { limit: 0, ..Default::default() }).unwrap().total
}

fn folder_name(store: &Store, id: Option<&str>) -> Option<String> {
    id.map(|id| store.folders().unwrap().into_iter().find(|f| f.id == id).unwrap().name)
}

/// (name, parent name) for every folder. Positions are global, but only the
/// order among siblings is shown, so siblings keep their order within a parent.
fn tree(store: &Store) -> Vec<(String, Option<String>)> {
    let mut tree: Vec<_> = store.folders().unwrap().iter()
        .map(|f| (f.name.clone(), folder_name(store, f.parent_id.as_deref()))).collect();
    tree.sort_by(|a, b| a.1.cmp(&b.1));
    tree
}

fn at(seconds: u64) -> SystemTime {
    UNIX_EPOCH + Duration::from_secs(seconds)
}

#[test]
fn an_export_file_round_trips_folders_order_and_every_field() {
    let dir = tempfile::tempdir().unwrap();
    let mut source = Store::open(dir.path().join("source.sqlite3")).unwrap();
    let work = source.create_folder("仕事", None).unwrap();
    let docs = source.create_folder("資料", Some(&work.id)).unwrap();
    source.create_folder("空のフォルダー", None).unwrap();
    let mut tool = ItemInput::from_target(r"C:\Tools\app.exe", false, Some(docs.id.clone())).unwrap();
    tool.args = vec!["--profile".into(), "日本 語".into()];
    tool.memo = "1行目\n2行目".into();
    tool.tags = vec!["道具".into()];
    tool.aliases = vec!["アプリ".into()];
    tool.favorite = true;
    tool.pinned = true;
    source.create_item(&web("トップ", "https://example.test/", None)).unwrap();
    source.create_item(&tool).unwrap();
    source.create_item(&web("仕事のサイト", "https://work.example/", Some(&work.id))).unwrap();

    let path = dir.path().join("書き出し.json");
    let mut file = source.export(None).unwrap();
    file.exported_at = Some("2026-12-19T03:04:05Z".into());
    write_export(&path, &file).unwrap();
    assert!(!dir.path().join("書き出し.json.partial").exists());
    let plan = parse_export(&read_import_file(&path).unwrap()).unwrap();

    let mut copy = Store::in_memory().unwrap();
    let report = copy.import_plan(&plan, None, DuplicatePolicy::Skip).unwrap();
    assert_eq!((report.folders, report.added, report.duplicates, report.skipped), (3, 3, 0, 0));
    assert_eq!(tree(&copy), tree(&source));
    assert_eq!(names(&copy), ["トップ", "app.exe", "仕事のサイト"]);
    let original = source.list(&ListQuery::default()).unwrap().items;
    let imported = copy.list(&ListQuery::default()).unwrap().items;
    assert_eq!(original.len(), imported.len());
    for (a, b) in original.iter().zip(&imported) {
        assert_eq!(folder_name(&source, a.input.folder_id.as_deref()), folder_name(&copy, b.input.folder_id.as_deref()));
        let (mut a, mut b) = (a.input.clone(), b.input.clone());
        a.folder_id = None;
        b.folder_id = None;
        assert_eq!(a, b);
    }

    // Skipping duplicates adds nothing again and creates no folder that would only hold skipped links.
    let again = copy.import_plan(&plan, None, DuplicatePolicy::Skip).unwrap();
    assert_eq!((again.folders, again.added, again.duplicates), (1, 0, 3));
    assert_eq!(copy.folders().unwrap().len(), 4, "only the folder that was empty in the source is repeated");
    let added = copy.import_plan(&plan, None, DuplicatePolicy::Add).unwrap();
    assert_eq!((added.folders, added.added, added.duplicates), (3, 3, 0));
    assert_eq!(total(&copy), 6);
}

#[test]
fn a_selection_exports_only_the_folders_above_its_items() {
    let mut store = Store::in_memory().unwrap();
    let top = store.create_folder("上", None).unwrap();
    let middle = store.create_folder("中", Some(&top.id)).unwrap();
    store.create_folder("無関係", None).unwrap();
    let deep = store.create_item(&web("深い", "https://deep.example/", Some(&middle.id))).unwrap();
    let root = store.create_item(&web("直下", "https://root.example/", None)).unwrap();
    store.create_item(&web("対象外", "https://other.example/", Some(&top.id))).unwrap();
    // The supplied order does not matter: the export keeps the manual order.
    let file = store.export(Some(&[root.id.clone(), deep.id.clone()])).unwrap();
    assert_eq!(file.folders.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), ["上", "中"]);
    assert_eq!(file.items.iter().map(|i| i.name.as_str()).collect::<Vec<_>>(), ["深い", "直下"]);
    assert!(store.export(Some(&[])).is_err());
    assert!(store.export(Some(&["missing".into()])).is_err());
    assert!(store.export(Some(&[root.id.clone(), root.id])).is_err());
}

#[test]
fn a_failed_import_leaves_the_database_unchanged() {
    let mut store = Store::in_memory().unwrap();
    store.create_item(&web("既存", "https://existing.example/", None)).unwrap();
    let mut bad = web("不正", "https://bad.example/", None);
    bad.target = "bad\u{7}target".into();
    let plan = ImportPlan {
        folders: vec![PlannedFolder { parent: None, name: "新規".into() }],
        items: vec![
            PlannedItem { folder: Some(0), input: web("正常", "https://ok.example/", None) },
            PlannedItem { folder: Some(0), input: bad },
        ],
        skipped: 0,
    };
    assert!(store.import_plan(&plan, Some("取り込み"), DuplicatePolicy::Add).is_err());
    assert_eq!(names(&store), ["既存"]);
    assert!(store.folders().unwrap().is_empty());
    let disordered = ImportPlan {
        folders: vec![PlannedFolder { parent: Some(0), name: "自己参照".into() }],
        items: Vec::new(),
        skipped: 0,
    };
    assert!(store.import_plan(&disordered, None, DuplicatePolicy::Add).is_err());
    let outside = ImportPlan {
        folders: Vec::new(),
        items: vec![PlannedItem { folder: Some(3), input: web("外", "https://out.example/", None) }],
        skipped: 0,
    };
    assert!(store.import_plan(&outside, None, DuplicatePolicy::Add).is_err());
    assert!(store.import_plan(&ImportPlan::default(), Some(" \n"), DuplicatePolicy::Add).is_err());
    assert_eq!(total(&store), 1);
}

#[test]
fn bookmarks_go_into_one_new_folder_and_known_urls_are_skipped() {
    let html = r#"<!DOCTYPE NETSCAPE-Bookmark-file-1>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 PERSONAL_TOOLBAR_FOLDER="true">ブックマーク バー</H3>
    <DL><p>
        <DT><A HREF="https://known.example/">既知</A>
        <DT><H3>重複だけ</H3>
        <DL><p><DT><A HREF="https://known.example/">既知の別名</A></DL><p>
        <DT><A HREF="https://new.example/">新規</A>
        <DT><A HREF="https://new.example/">同じファイル内の重複</A>
        <DT><A HREF="javascript:void(0)">ブックマークレット</A>
    </DL><p>
    <DT><A HREF="https://root.example/">ルート</A>
</DL><p>"#;
    let plan = parse_bookmarks(html.as_bytes()).unwrap();
    let mut store = Store::in_memory().unwrap();
    store.create_item(&web("登録済み", "https://known.example/", None)).unwrap();
    let report = store.import_plan(&plan, Some("ブックマーク (2026-12-19)"), DuplicatePolicy::Skip).unwrap();
    assert_eq!((report.folders, report.added, report.duplicates, report.skipped), (2, 2, 3, 1));
    assert_eq!(tree(&store), [
        ("ブックマーク (2026-12-19)".to_owned(), None),
        ("ブックマーク バー".to_owned(), Some("ブックマーク (2026-12-19)".to_owned())),
    ]);
    assert_eq!(names(&store), ["登録済み", "新規", "ルート"]);
    let items = store.list(&ListQuery::default()).unwrap().items;
    assert!(items[1..].iter().all(|item| item.input.kind == ItemKind::Web && item.input.folder_id.is_some()));
    // Nothing new: no empty container folder is left behind.
    let repeat = store.import_plan(&plan, Some("ブックマーク (2026-12-19)"), DuplicatePolicy::Skip).unwrap();
    assert_eq!((repeat.folders, repeat.added), (0, 0));
    assert_eq!(store.folders().unwrap().len(), 2);
}

#[test]
fn export_files_are_checked_before_any_write() {
    let valid = r#"{"format":"toberune-export","version":1,"folders":[],"items":[{"name":"a","target":"https://a.example/","kind":"web"}]}"#;
    assert_eq!(parse_export(valid.as_bytes()).unwrap().items.len(), 1);
    assert_eq!(parse_export(format!("\u{feff}{valid}").as_bytes()).unwrap().items.len(), 1);
    let error = |text: &str| parse_export(text.as_bytes()).unwrap_err().to_string();
    assert!(error(r#"{"format":"toberune-export","version":2,"folders":[],"items":[],"newField":true}"#).contains("バージョン"));
    assert!(error(r#"{"format":"other","version":1,"folders":[],"items":[]}"#).contains("Toberune"));
    assert!(error(r#"{"format":"toberune-export","version":1,"folders":[],"items":[],"extra":1}"#).contains("不明"));
    assert!(error(r#"{"format":"toberune-export","version":1,"folders":[],"items":[{"name":"a","target":"x","kind":"exe"}]}"#).contains("不明"));
    assert!(error("<html>").contains("JSON"));
    let deep = format!("{}{}", "[".repeat(200), "]".repeat(200));
    assert!(parse_export(deep.as_bytes()).is_err());
    let dir = tempfile::tempdir().unwrap();
    let large = dir.path().join("large.json");
    std::fs::write(&large, vec![b' '; toberune_core::transfer::MAX_IMPORT_BYTES + 1]).unwrap();
    assert!(read_import_file(&large).is_err());
}

#[test]
fn backups_restore_the_chosen_generation_and_keep_the_data_they_replace() {
    let dir = tempfile::tempdir().unwrap();
    let backups = dir.path().join("backups");
    let mut store = Store::open(dir.path().join("live.sqlite3")).unwrap();
    assert!(list_backups(&backups).unwrap().is_empty());
    let folder = store.create_folder("保存時", None).unwrap();
    let kept = store.create_item(&web("保存時の項目", "https://saved.example/", Some(&folder.id))).unwrap();
    store.record_launch(&kept.id, 1_797_649_000_000, 100).unwrap();
    store.set_setting("settings", &serde_json::json!({ "theme": "dark" })).unwrap();
    let saved = store.create_backup(&backups, at(1_797_649_445)).unwrap();
    assert_eq!(saved.name, "toberune-20261219-030405.sqlite3");
    assert_eq!((saved.kind, saved.created_at), (BackupKind::Backup, 1_797_649_445_000));
    assert!(saved.size > 0);
    // Each backup is one file with no write-ahead log beside it.
    let leftovers: Vec<_> = std::fs::read_dir(&backups).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(leftovers, [std::ffi::OsString::from(&saved.name)]);
    let copy = Connection::open(backups.join(&saved.name)).unwrap();
    assert_eq!(copy.pragma_query_value(None, "journal_mode", |r| r.get::<_, String>(0)).unwrap(), "delete");
    drop(copy);

    store.delete_items(&[store.list(&ListQuery::default()).unwrap().items[0].id.clone()]).unwrap();
    store.create_item(&web("後から追加", "https://later.example/", None)).unwrap();
    assert_eq!(store.history_len().unwrap(), 0, "deleting the item removed its launches");
    let safety = store.restore_backup(&backups, &saved.name, at(1_797_649_500)).unwrap();
    assert_eq!(safety.kind, BackupKind::BeforeRestore);
    assert_eq!(names(&store), ["保存時の項目"]);
    // The launch history is part of the generation and still drives the recent order.
    assert_eq!(store.history_len().unwrap(), 1);
    let recent = store.list(&ListQuery { sort: toberune_storage::SortKey::Recent, ..Default::default() }).unwrap();
    assert_eq!(recent.items[0].id, kept.id);
    assert_eq!(store.list(&ListQuery { text: "保存時".into(), ..Default::default() }).unwrap().total, 1);
    assert_eq!(store.get_setting("settings").unwrap(), Some(serde_json::json!({ "theme": "dark" })));
    store.create_item(&web("復元後", "https://after.example/", Some(&folder.id))).unwrap();

    // The replaced data is itself a generation, so a restore can be undone.
    assert_eq!(list_backups(&backups).unwrap().iter().map(|b| b.kind).collect::<Vec<_>>(),
               [BackupKind::BeforeRestore, BackupKind::Backup]);
    store.restore_backup(&backups, &safety.name, at(1_797_649_600)).unwrap();
    assert_eq!(names(&store), ["後から追加"]);
    assert_eq!(store.history_len().unwrap(), 0);
    drop(store);
    let reopened = Store::open(dir.path().join("live.sqlite3")).unwrap();
    assert_eq!(names(&reopened), ["後から追加"]);
    let conn = Connection::open(dir.path().join("live.sqlite3")).unwrap();
    assert_eq!(conn.pragma_query_value(None, "journal_mode", |r| r.get::<_, String>(0)).unwrap(), "wal");
    assert_eq!(conn.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0)).unwrap(), "ok");
}

#[test]
fn generations_are_limited_and_invalid_backups_are_refused_without_changes() {
    let dir = tempfile::tempdir().unwrap();
    let backups = dir.path().join("backups");
    let mut store = Store::in_memory().unwrap();
    store.create_item(&web("現在", "https://now.example/", None)).unwrap();
    for offset in 0..(BACKUP_GENERATIONS as u64 + 2) {
        store.create_backup(&backups, at(1_797_649_445 + offset)).unwrap();
    }
    // Two backups in the same second get distinct names.
    let same = store.create_backup(&backups, at(1_797_649_445 + 20)).unwrap();
    let again = store.create_backup(&backups, at(1_797_649_445 + 20)).unwrap();
    assert_eq!(again.name, same.name.replace(".sqlite3", "-1.sqlite3"));
    let listed = list_backups(&backups).unwrap();
    assert_eq!(listed.len(), BACKUP_GENERATIONS);
    assert_eq!(listed[0].name, again.name, "newest first, including the same-second sequence");
    assert!(listed.iter().all(|b| b.created_at >= (1_797_649_445 + 4) * 1000));

    for name in ["../live.sqlite3", "toberune-20261219-030405.sqlite3", "notes.txt"] {
        assert!(store.restore_backup(&backups, name, at(1_797_650_000)).is_err(), "{name}");
    }
    let corrupt = "toberune-20200101-000000.sqlite3";
    std::fs::write(backups.join(corrupt), b"not a database").unwrap();
    assert!(store.restore_backup(&backups, corrupt, at(1_797_650_000)).is_err());
    let foreign = "toberune-20200101-000001.sqlite3";
    Connection::open(backups.join(foreign)).unwrap().execute_batch("CREATE TABLE notes(text TEXT)").unwrap();
    assert!(store.restore_backup(&backups, foreign, at(1_797_650_000)).is_err());
    let future = "toberune-20200101-000002.sqlite3";
    let conn = Connection::open(backups.join(future)).unwrap();
    conn.execute_batch("CREATE TABLE items(x); CREATE TABLE folders(x); PRAGMA user_version = 99;").unwrap();
    drop(conn);
    assert!(store.restore_backup(&backups, future, at(1_797_650_000)).is_err());
    assert_eq!(names(&store), ["現在"]);
    assert!(list_backups(&backups).unwrap().iter().all(|b| b.kind == BackupKind::Backup), "no safety copy for a refused restore");

    let keep = list_backups(&backups).unwrap()[0].name.clone();
    for offset in 0..(RESTORE_GENERATIONS as u64 + 2) {
        store.restore_backup(&backups, &keep, at(1_797_660_000 + offset)).unwrap();
    }
    let safety = list_backups(&backups).unwrap().into_iter().filter(|b| b.kind == BackupKind::BeforeRestore).count();
    assert_eq!(safety, RESTORE_GENERATIONS);
}

#[test]
fn an_older_schema_backup_is_migrated_before_it_replaces_the_data() {
    let dir = tempfile::tempdir().unwrap();
    let backups = dir.path().join("backups");
    std::fs::create_dir_all(&backups).unwrap();
    let name = "toberune-20250101-000000.sqlite3";
    {
        // A version 3 database: no launch history, aliases_key does not exist
        // and kana keys are unfolded.
        let mut current = Store::open(backups.join(name)).unwrap();
        current.create_item(&ItemInput { aliases: vec!["ぎじろく".into()], ..web("議事録", "https://minutes.example/", None) }).unwrap();
        drop(current);
        let conn = Connection::open(backups.join(name)).unwrap();
        conn.execute_batch("PRAGMA journal_mode = DELETE; DROP TABLE launch_history;
            DROP TABLE launch_groups; DROP TABLE smart_folders; DROP TABLE workspaces;
            DROP INDEX items_recent; DROP INDEX items_frequent;
            DROP INDEX folders_workspace; DROP INDEX items_workspace_active; DROP INDEX items_trash;
            DROP INDEX items_active_manual; DROP INDEX items_active_relevance;
            DROP INDEX items_active_favorites; DROP INDEX items_active_pinned;
            DROP INDEX items_active_recent; DROP INDEX items_active_frequent;
            ALTER TABLE items DROP COLUMN launch_count; ALTER TABLE items DROP COLUMN last_launch;
            ALTER TABLE items DROP COLUMN aliases_key;
            ALTER TABLE items DROP COLUMN workspace_id; ALTER TABLE items DROP COLUMN deleted_at;
            ALTER TABLE folders DROP COLUMN workspace_id; PRAGMA user_version = 3;").unwrap();
    }
    let mut store = Store::in_memory().unwrap();
    store.restore_backup(&backups, name, at(1_797_649_445)).unwrap();
    let result = store.list(&ListQuery { text: "ギジロク".into(), sort: toberune_storage::SortKey::Relevance, ..Default::default() }).unwrap();
    assert_eq!(result.items.iter().map(|i| i.input.name.as_str()).collect::<Vec<_>>(), ["議事録"]);
    store.record_launch(&result.items[0].id, 1_797_649_446_000, 100).unwrap();
    assert_eq!(store.history_len().unwrap(), 1);
}
