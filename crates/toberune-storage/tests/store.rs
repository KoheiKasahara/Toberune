use rusqlite::Connection;
use toberune_storage::{ItemInput, ItemKind, ListQuery, Scope, SortKey, Store, StoreError};

fn draft(name: &str, folder: Option<&str>) -> ItemInput {
    ItemInput {
        name: name.into(),
        target: format!(r"C:\資料\{name}.txt"),
        kind: ItemKind::File,
        folder_id: folder.map(str::to_owned),
        memo: String::new(),
        tags: Vec::new(),
        aliases: Vec::new(),
        favorite: false,
        pinned: false,
        args: Vec::new(),
    }
}

fn find(text: &str) -> ListQuery {
    ListQuery { text: text.into(), ..Default::default() }
}

#[test]
fn migrates_on_first_open_and_data_survives_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("データ.sqlite3");
    let (folder, id) = {
        let mut store = Store::open(&path).unwrap();
        assert_eq!(store.list(&ListQuery::default()).unwrap().total, 0);
        let folder = store.create_folder("仕事", None).unwrap();
        let item = store.create_item(&draft("初版", Some(&folder.id))).unwrap();
        (folder, item.id)
    };
    let mut store = Store::open(&path).unwrap();
    assert_eq!(store.folders().unwrap(), [folder.clone()]);
    let mut input = store.get_item(&id).unwrap().input;
    assert_eq!(input.folder_id.as_deref(), Some(folder.id.as_str()));
    input.name = "改訂版".into();
    input.target = "https://example.test/info".into();
    input.kind = ItemKind::Web;
    assert_eq!(store.update_item(&id, &input).unwrap().id, id);
    assert_eq!(store.list(&find("初版")).unwrap().total, 0);
    assert_eq!(store.list(&find("改訂版")).unwrap().total, 1);
    let copy = store.duplicate_items(std::slice::from_ref(&id)).unwrap().remove(0);
    assert_ne!(copy.id, id);
    assert_eq!(copy.input.name, "改訂版 のコピー");
    store.delete_items(&[id, copy.id]).unwrap();
    assert_eq!(store.list(&find("example")).unwrap().total, 0);
    drop(store);
    let conn = Connection::open(path).unwrap();
    assert_eq!(conn.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0)).unwrap(), 5);
    assert_eq!(conn.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0)).unwrap(), "ok");
}

#[test]
fn refuses_unknown_schema_and_rolls_back_failed_first_migration() {
    let dir = tempfile::tempdir().unwrap();
    let future = dir.path().join("future.sqlite");
    let connection = Connection::open(&future).unwrap();
    connection.pragma_update(None, "user_version", 99).unwrap();
    drop(connection);
    assert!(matches!(Store::open(&future), Err(StoreError::Version(99))));
    let old = dir.path().join("unversioned.sqlite");
    let connection = Connection::open(&old).unwrap();
    connection.execute("CREATE TABLE items (legacy TEXT)", []).unwrap();
    connection.execute("INSERT INTO items VALUES ('preserved')", []).unwrap();
    assert!(Store::open(&old).is_err());
    assert_eq!(connection.query_row("SELECT legacy FROM items", [], |r| r.get::<_, String>(0)).unwrap(), "preserved");
    let folders_created: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name = 'folders')", [], |r| r.get(0),
    ).unwrap();
    assert!(!folders_created);
}

#[test]
fn hierarchy_rejects_cycles_and_deleting_a_group_preserves_contents() {
    let mut db = Store::in_memory().unwrap();
    let top = db.create_folder("上", None).unwrap();
    let middle = db.create_folder("中", Some(&top.id)).unwrap();
    let leaf = db.create_folder("下", Some(&middle.id)).unwrap();
    let item = db.create_item(&draft("資料", Some(&middle.id))).unwrap();
    assert!(db.move_folder(&top.id, Some(&leaf.id)).is_err());
    assert!(db.move_folder(&top.id, Some(&top.id)).is_err());
    assert!(db.move_folder(&middle.id, Some("missing")).is_err());
    assert_eq!(db.rename_folder(&middle.id, "  開発  ").unwrap().name, "開発");
    db.move_folder(&leaf.id, None).unwrap();
    db.move_folder(&leaf.id, Some(&middle.id)).unwrap();
    db.delete_folder(&middle.id).unwrap();
    assert_eq!(db.get_item(&item.id).unwrap().input.folder_id, Some(top.id.clone()));
    let folders = db.folders().unwrap();
    assert_eq!(folders.iter().find(|f| f.id == leaf.id).unwrap().parent_id, Some(top.id.clone()));
    db.delete_folder(&top.id).unwrap();
    assert_eq!(db.get_item(&item.id).unwrap().input.folder_id, None);
    assert!(db.folders().unwrap().iter().all(|f| f.parent_id.is_none()));
}

#[test]
fn search_combines_unicode_fields_and_treats_pattern_syntax_literally() {
    let mut db = Store::in_memory().unwrap();
    let mut input = draft("Ａｐｉ資料", None);
    input.target = "https://example.test/a_b%20c".into();
    input.kind = ItemKind::Web;
    input.tags = vec!["制作".into()];
    input.memo = "見積もり \"draft\"".into();
    input.aliases = vec!["ﾄﾍﾞﾙﾈ".into()];
    input.favorite = true;
    let id = db.create_item(&input).unwrap().id;
    db.create_item(&draft("別項目", None)).unwrap();
    for text in ["api 資料", "制作 トベルネ", "見積もり draft", "a_b%20", "\"draft\"", "%", "_"] {
        let result = db.list(&find(text)).unwrap();
        assert_eq!(result.total, 1, "{text}");
        assert_eq!(result.items[0].id, id);
    }
    assert_eq!(db.list(&find("不一致 OR API")).unwrap().total, 0);
    let query = ListQuery { scope: Scope::Favorites, kind: Some(ItemKind::Web), ..Default::default() };
    assert_eq!(db.list(&query).unwrap().total, 1);
    assert_eq!(db.list(&ListQuery { kind: Some(ItemKind::App), ..query }).unwrap().total, 0);
}

#[test]
fn paged_order_sorting_and_relative_moves_use_stable_siblings() {
    let mut db = Store::in_memory().unwrap();
    let folder = db.create_folder("仕事", None).unwrap();
    let inputs: Vec<_> = (0..150).map(|i| draft(&format!("{i:03}"), Some(&folder.id))).collect();
    let data = db.create_items(&inputs).unwrap();
    let extra = db.create_item(&draft("別フォルダーの項目", None)).unwrap();
    let page = ListQuery {
        scope: Scope::Folder, folder_id: Some(folder.id.clone()), limit: 3, offset: 100,
        ..Default::default()
    };
    assert_eq!(db.list(&page).unwrap().items[0].id, data[100].id);
    let ids = [data[130].id.clone(), extra.id.clone()];
    db.move_items(&ids, Some(&folder.id), Some(&data[100].id)).unwrap();
    let result = db.list(&page).unwrap();
    assert_eq!(result.total, 151);
    assert_eq!(result.items.iter().map(|i| &i.id).collect::<Vec<_>>(), [&ids[0], &ids[1], &data[100].id]);
    assert!(db.move_items(&ids, None, Some(&data[100].id)).is_err());
    db.move_items(&ids, None, None).unwrap();
    db.reorder_items(&[ids[0].clone(), data[1].id.clone()], Some(&data[0].id)).unwrap();
    let mixed = db.list(&ListQuery { limit: 3, ..Default::default() }).unwrap().items;
    assert_eq!(mixed.iter().map(|i| &i.id).collect::<Vec<_>>(), [&ids[0], &data[1].id, &data[0].id]);
    assert_eq!(mixed[0].input.folder_id, None);
    assert_eq!(mixed[1].input.folder_id, Some(folder.id));
    let root = ListQuery { scope: Scope::Folder, sort: SortKey::Name, descending: true, ..Default::default() };
    let root_page = db.list(&root).unwrap();
    assert_eq!(root_page.total, 2);
    assert_eq!(root_page.items[0].id, extra.id);
    let beyond = db.list(&ListQuery { offset: 300, ..page }).unwrap();
    assert_eq!(beyond.total, 149);
    assert!(beyond.items.is_empty());
}

#[test]
fn full_text_pages_remain_ordered_when_a_query_stops_matching_every_item() {
    let mut db = Store::in_memory().unwrap();
    let items = db.create_items(&[draft("shared B", None), draft("shared A", None), draft("shared C", None)]).unwrap();
    let page = ListQuery { limit: 1, offset: 1, sort: SortKey::Name, descending: true, ..find("shared") };
    let matches = db.list(&page).unwrap();
    assert_eq!(matches.total, 3);
    assert_eq!(matches.items, [items[0].clone()]);

    // This row would displace B on the same descending page if the filter were dropped.
    db.create_item(&draft("zzzz", None)).unwrap();
    assert_eq!(db.list(&page).unwrap(), matches);
}

#[test]
fn partial_or_stale_batches_roll_back_including_the_order_and_search_index() {
    let mut db = Store::in_memory().unwrap();
    let a = db.create_item(&draft("original", None)).unwrap();
    let b = db.create_item(&draft("second", None)).unwrap();
    let before = db.list(&ListQuery::default()).unwrap();
    let inputs = [draft("would be inserted", None), draft("missing folder", Some("absent"))];
    assert!(db.create_items(&inputs).is_err());
    let stale = [a.id.clone(), "absent".into()];
    assert!(db.delete_items(&stale).is_err());
    assert!(db.duplicate_items(&stale).is_err());
    assert!(db.move_items(&stale, None, Some(&b.id)).is_err());
    assert!(db.delete_items(&[a.id.clone(), a.id.clone()]).is_err());
    assert_eq!(db.list(&ListQuery::default()).unwrap(), before);
    assert_eq!(db.list(&find("would")).unwrap().total, 0);
    assert_eq!(db.list(&find("original")).unwrap().total, 1);
}

#[test]
fn existing_items_migrate_with_independent_dock_pins_and_settings() {
    for old_version in [1, 2] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("legacy.sqlite");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(include_str!("../src/schema.sql")).unwrap();
        conn.execute_batch(
            "INSERT INTO items (id, folder_id, name, target, kind, memo, tags, aliases, favorite,
              position, name_key, target_key, tags_key, search_text)
             VALUES ('first', NULL, '保存済み', 'one.txt', 'file', '', '[]', '[]', 1,
                     0, '保存済み', 'one.txt', '', '保存済み');",
        ).unwrap();
        if old_version == 2 {
            conn.execute_batch(include_str!("../src/dock-pins.sql")).unwrap();
            conn.execute("UPDATE items SET pinned = 1 WHERE id = 'first'", []).unwrap();
        }
        drop(conn);
        let mut db = Store::open(&path).unwrap();
        let old = db.get_item("first").unwrap();
        assert!(old.input.favorite);
        assert_eq!(old.input.pinned, old_version == 2);
        assert!(old.input.args.is_empty());
        assert_eq!(db.list(&find("保存済み")).unwrap().total, 1);
        db.set_pinned("first", true).unwrap();
        let query = ListQuery { scope: Scope::Pinned, ..Default::default() };
        assert_eq!(db.list(&query).unwrap().items[0].id, "first");
        let mut executable = draft("エディター", None);
        executable.kind = ItemKind::App;
        executable.target = r"C:\Program Files\Editor.exe".into();
        executable.args = vec!["".into(), "--file".into(), "日本語 \"引数\" & more".into()];
        executable.pinned = true;
        let saved = db.create_item(&executable).unwrap();
        assert_eq!(db.get_item(&saved.id).unwrap().input.args, executable.args);
        executable.args.push("invalid\0arg".into());
        assert!(db.update_item(&saved.id, &executable).is_err());
        let starred = db.set_favorite(&saved.id, true).unwrap();
        assert_eq!(starred.input.args, saved.input.args);
        assert!(starred.input.pinned && starred.input.favorite);
        db.set_pinned("first", false).unwrap();
        assert!(db.get_item("first").unwrap().input.favorite);
        assert_eq!(db.list(&query).unwrap().total, 1);
        assert_eq!(db.get_setting("window").unwrap(), None);
        let value = serde_json::json!({"x": -100, "display": "二台目"});
        db.set_setting("window", &serde_json::json!({})).unwrap();
        db.set_setting("window", &value).unwrap();
        drop(db);
        assert_eq!(Store::open(path).unwrap().get_setting("window").unwrap(), Some(value));
    }
}

#[test]
fn independent_writers_append_without_colliding_positions() {
    use std::sync::{Arc, Barrier};

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("concurrent.sqlite3");
    let barrier = Arc::new(Barrier::new(2));
    let mut workers = Vec::new();
    for label in ["東", "西"] {
        let mut db = Store::open(&path).unwrap();
        let barrier = Arc::clone(&barrier);
        workers.push(std::thread::spawn(move || {
            let batch: Vec<_> = (0..20).map(|i| draft(&format!("{label}{i}"), None)).collect();
            barrier.wait();
            db.create_items(&batch).unwrap();
        }));
    }
    for worker in workers {
        worker.join().unwrap();
    }
    let rows = Store::open(path).unwrap().list(&ListQuery::default()).unwrap().items;
    assert_eq!(rows.len(), 40);
    assert!(rows.windows(2).all(|pair| pair[0].position < pair[1].position));
}

#[test]
fn folders_reorder_before_siblings_or_append_and_survive_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("order.sqlite");
    let mut db = Store::open(&path).unwrap();
    let a = db.create_folder("A", None).unwrap();
    let b = db.create_folder("B", None).unwrap();
    let group = db.create_folder("Group", None).unwrap();
    let first = db.create_folder("First", Some(&group.id)).unwrap();
    let last = db.create_folder("Last", Some(&group.id)).unwrap();
    let child = db.create_folder("Child", Some(&b.id)).unwrap();

    let siblings = |db: &Store, parent: Option<&str>| {
        db.folders().unwrap().into_iter()
            .filter(|f| f.parent_id.as_deref() == parent)
            .map(|f| f.name).collect::<Vec<_>>()
    };
    db.move_folder_before(&b.id, None, Some(&a.id)).unwrap();
    assert_eq!(siblings(&db, None), ["B", "A", "Group"]);
    let ordered = db.folders().unwrap();
    db.move_folder_before(&b.id, None, Some(&a.id)).unwrap();
    db.move_folder(&b.id, None).unwrap();
    assert_eq!(db.folders().unwrap(), ordered);

    db.move_folder_before(&b.id, None, None).unwrap();
    assert_eq!(siblings(&db, None), ["A", "Group", "B"]);
    let appended = db.folders().unwrap();
    db.move_folder_before(&b.id, None, None).unwrap();
    assert_eq!(db.folders().unwrap(), appended);

    db.move_folder_before(&b.id, Some(&group.id), Some(&last.id)).unwrap();
    assert_eq!(siblings(&db, Some(&group.id)), ["First", "B", "Last"]);
    db.move_folder_before(&first.id, Some(&group.id), None).unwrap();
    drop(db);
    let reopened = Store::open(path).unwrap();
    assert_eq!(siblings(&reopened, None), ["A", "Group"]);
    assert_eq!(siblings(&reopened, Some(&group.id)), ["B", "Last", "First"]);
    assert_eq!(siblings(&reopened, Some(&b.id)), [child.name]);
}

#[test]
fn folder_reorder_rejects_invalid_anchors_and_rolls_back_partial_writes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("stale.sqlite");
    let mut db = Store::open(&path).unwrap();
    let anchor = db.create_folder("Anchor", None).unwrap();
    let other = db.create_folder("Other", None).unwrap();
    let moving = db.create_folder("Moving", None).unwrap();
    let child = db.create_folder("Child", Some(&moving.id)).unwrap();
    let grandchild = db.create_folder("Grandchild", Some(&child.id)).unwrap();
    let stale = db.create_folder("Stale", None).unwrap();
    let mut second = Store::open(&path).unwrap();
    second.move_folder(&stale.id, Some(&other.id)).unwrap();
    let before = db.folders().unwrap();

    assert!(db.move_folder_before(&moving.id, None, Some(&stale.id)).is_err());
    assert!(db.move_folder_before(&moving.id, None, Some(&moving.id)).is_err());
    assert!(db.move_folder_before(&moving.id, None, Some("deleted")).is_err());
    assert!(db.move_folder_before("deleted", None, Some(&anchor.id)).is_err());
    assert!(db.move_folder_before(&moving.id, Some(&child.id), Some(&grandchild.id)).is_err());
    assert_eq!(db.folders().unwrap(), before);

    // Abort the final reparent after the slot-opening UPDATE has succeeded.
    Connection::open(&path).unwrap().execute_batch(
        "CREATE TRIGGER fail_move BEFORE UPDATE OF parent_id ON folders
         WHEN OLD.name = 'Moving' BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END;",
    ).unwrap();
    assert!(db.move_folder_before(&moving.id, None, Some(&anchor.id)).is_err());
    assert_eq!(second.folders().unwrap(), before);
}

fn web(name: &str, position_hint: &str) -> ItemInput {
    ItemInput {
        target: format!("https://example.test/{position_hint}"),
        kind: ItemKind::Web,
        ..draft(name, None)
    }
}

#[test]
fn relevance_ranks_name_and_alias_matches_before_other_fields() {
    let mut db = Store::in_memory().unwrap();
    let mut memo = web("メモ帳", "1");
    memo.memo = "code".into();
    let mut alias = web("設計", "3");
    alias.aliases = vec!["Codex 設計".into()];
    let mut favorite = web("Code review", "6");
    favorite.favorite = true;
    let mut tagged = web("資料", "7");
    tagged.tags = vec!["code".into()];
    let inputs = [memo, web("Visual Studio Code", "2"), alias, web("code", "4"), web("Codeberg", "5"), favorite, tagged];
    let ids: Vec<String> = db.create_items(&inputs).unwrap().into_iter().map(|item| item.id).collect();
    let order = |db: &Store, text: &str, limit: u32| -> Vec<usize> {
        let query = ListQuery { text: text.into(), sort: SortKey::Relevance, limit, ..Default::default() };
        db.list(&query).unwrap().items.iter().map(|item| ids.iter().position(|id| *id == item.id).unwrap() + 1).collect()
    };
    // Exact, then prefix (favorite first, then alias prefix), contains, and other fields.
    assert_eq!(order(&db, "CODE", 100), [4, 6, 3, 5, 2, 1, 7]);
    assert_eq!(order(&db, "co", 3), [6, 3, 4]);
    assert_eq!(order(&db, "code 設計", 100), [3]);
    assert_eq!(order(&db, "", 3), [6, 1, 2]);
    // Every item matches the FTS term: the page still follows the ranking.
    for (index, input) in inputs.iter().enumerate() {
        let mut changed = input.clone();
        changed.target = format!("https://code.example.test/{index}");
        db.update_item(&ids[index], &changed).unwrap();
    }
    assert_eq!(order(&db, "code", 2), [4, 6]);
}

#[test]
fn version_three_databases_refold_kana_and_fill_alias_keys() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v3.sqlite");
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(include_str!("../src/schema.sql")).unwrap();
    conn.execute_batch(include_str!("../src/dock-pins.sql")).unwrap();
    conn.execute_batch(include_str!("../src/args-settings.sql")).unwrap();
    conn.execute_batch(
        "INSERT INTO items (id, folder_id, name, target, kind, memo, tags, aliases, favorite,
          position, name_key, target_key, tags_key, search_text)
         VALUES ('old', NULL, 'ぎじろく', 'C:\\資料\\会議.txt', 'file', 'めも', '[\"かいぎ\"]', '[\"とべるね\"]', 0,
                 0, 'ぎじろく', 'c:\\資料\\会議.txt', 'かいぎ', 'ぎじろく');",
    ).unwrap();
    drop(conn);
    let db = Store::open(&path).unwrap();
    for text in ["ギジロク", "ぎじろく", "ギジ", "トベルネ", "カイギ", "メモ"] {
        assert_eq!(db.list(&find(text)).unwrap().total, 1, "{text}");
    }
    let query = ListQuery { text: "とべ".into(), sort: SortKey::Relevance, ..Default::default() };
    assert_eq!(db.list(&query).unwrap().items[0].id, "old");
    drop(db);
    let conn = Connection::open(&path).unwrap();
    let keys: (String, String, i64) = conn.query_row(
        "SELECT name_key, aliases_key, (SELECT COUNT(*) FROM item_search WHERE item_search MATCH '\"ギジロ\"') FROM items",
        [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    ).unwrap();
    assert_eq!(keys, ("ギジロク".into(), "トベルネ".into(), 1));
    assert_eq!(conn.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0)).unwrap(), 5);
}

fn names(db: &Store, query: ListQuery) -> Vec<String> {
    db.list(&query).unwrap().items.into_iter().map(|item| item.input.name).collect()
}

#[test]
fn launch_history_orders_recent_and_frequent_views_and_follows_deletes() {
    let mut db = Store::in_memory().unwrap();
    let rows = db.create_items(&[draft("A", None), draft("B", None), draft("C", None), draft("D", None)]).unwrap();
    let id = |name: &str| rows.iter().find(|item| item.input.name == name).unwrap().id.clone();
    for (name, at) in [("A", 1_000), ("B", 2_000), ("A", 3_000), ("C", 4_000)] {
        db.record_launch(&id(name), at, 100).unwrap();
    }
    assert!(matches!(db.record_launch("missing", 5_000, 100), Err(StoreError::ItemNotFound)));
    assert_eq!(db.history_len().unwrap(), 4);

    let recent = ListQuery { scope: Scope::Recent, ..Default::default() };
    let frequent = ListQuery { scope: Scope::Frequent, ..Default::default() };
    assert_eq!(names(&db, recent.clone()), ["C", "A", "B"]);
    assert_eq!(db.list(&recent).unwrap().total, 3);
    // Two launches of A rank first; C and B tie on count and the later launch wins.
    assert_eq!(names(&db, frequent.clone()), ["A", "C", "B"]);
    // The views keep their own order whatever list order is saved.
    let by_name = ListQuery { sort: SortKey::Name, descending: true, ..recent.clone() };
    assert_eq!(names(&db, by_name), ["C", "A", "B"]);
    assert_eq!(names(&db, ListQuery { limit: 1, offset: 1, ..recent.clone() }), ["A"]);
    assert_eq!(names(&db, ListQuery { text: "b".into(), ..frequent.clone() }), ["B"]);

    // As a list order, items never launched follow in manual order.
    let sorted = |sort| ListQuery { sort, ..Default::default() };
    assert_eq!(names(&db, sorted(SortKey::Recent)), ["C", "A", "B", "D"]);
    assert_eq!(names(&db, sorted(SortKey::Frequent)), ["A", "C", "B", "D"]);
    assert_eq!(names(&db, ListQuery { descending: true, ..sorted(SortKey::Recent) }), ["C", "A", "B", "D"]);
    // Quick search: favorites first, then the launch count and the latest launch.
    let mut favorite = db.get_item(&id("D")).unwrap().input;
    favorite.favorite = true;
    db.update_item(&id("D"), &favorite).unwrap();
    assert_eq!(names(&db, sorted(SortKey::Relevance)), ["D", "A", "C", "B"]);

    // Editing keeps the history. Deleting an item removes its entries.
    let mut renamed = db.get_item(&id("C")).unwrap().input;
    renamed.name = "C2".into();
    db.update_item(&id("C"), &renamed).unwrap();
    assert_eq!(names(&db, recent.clone()), ["C2", "A", "B"]);
    db.delete_items(&[id("A")]).unwrap();
    assert_eq!(db.history_len().unwrap(), 2);
    assert_eq!(names(&db, frequent), ["C2", "B"]);
    let copy = db.duplicate_items(&[id("B")]).unwrap().remove(0);
    assert!(!names(&db, recent).contains(&copy.input.name));
}

#[test]
fn launch_history_keeps_the_newest_entries_within_the_limit_and_clears() {
    let mut db = Store::in_memory().unwrap();
    let rows = db.create_items(&[draft("A", None), draft("B", None), draft("C", None)]).unwrap();
    for (index, item) in [&rows[0], &rows[0], &rows[0], &rows[1], &rows[2]].into_iter().enumerate() {
        db.record_launch(&item.id, index as i64, 3).unwrap();
    }
    // Two of A's three launches were the oldest entries.
    assert_eq!(db.history_len().unwrap(), 3);
    let frequent = ListQuery { scope: Scope::Frequent, ..Default::default() };
    assert_eq!(names(&db, frequent.clone()), ["C", "B", "A"]);
    assert_eq!(db.trim_history(1).unwrap(), 2);
    assert_eq!(db.trim_history(1).unwrap(), 0);
    assert_eq!(names(&db, frequent.clone()), ["C"]);
    db.clear_history().unwrap();
    assert_eq!(db.history_len().unwrap(), 0);
    assert_eq!(db.list(&frequent).unwrap().total, 0);
    let recent_order = ListQuery { sort: SortKey::Recent, ..Default::default() };
    assert_eq!(names(&db, recent_order), ["A", "B", "C"]);
    // Recording starts again after a clear.
    db.record_launch(&rows[1].id, 10, 3).unwrap();
    assert_eq!(names(&db, ListQuery { scope: Scope::Recent, ..Default::default() }), ["B"]);
}

#[test]
fn version_four_databases_gain_an_empty_history_that_survives_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v4.sqlite");
    let conn = Connection::open(&path).unwrap();
    for sql in [
        include_str!("../src/schema.sql"), include_str!("../src/dock-pins.sql"),
        include_str!("../src/args-settings.sql"), include_str!("../src/aliases-key.sql"),
    ] {
        conn.execute_batch(sql).unwrap();
    }
    conn.execute_batch(
        "INSERT INTO items (id, folder_id, name, target, kind, memo, tags, aliases, favorite,
          position, name_key, target_key, tags_key, search_text, aliases_key)
         VALUES ('kept', NULL, '保存済み', 'one.txt', 'file', '', '[]', '[]', 0,
                 0, '保存済み', 'one.txt', '', '保存済み', '');",
    ).unwrap();
    drop(conn);
    let recent = ListQuery { scope: Scope::Recent, ..Default::default() };
    {
        let mut db = Store::open(&path).unwrap();
        assert_eq!(db.get_item("kept").unwrap().input.name, "保存済み");
        assert_eq!(db.list(&recent).unwrap().total, 0);
        assert_eq!(db.history_len().unwrap(), 0);
        db.record_launch("kept", 1_700_000_000_000, 1000).unwrap();
    }
    let db = Store::open(&path).unwrap();
    assert_eq!(db.list(&recent).unwrap().items[0].id, "kept");
    drop(db);
    let conn = Connection::open(&path).unwrap();
    assert_eq!(conn.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0)).unwrap(), 5);
    assert_eq!(conn.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0)).unwrap(), "ok");
    let stored: (i64, i64, i64) = conn.query_row(
        "SELECT launched_at, launch_count, last_launch FROM launch_history JOIN items USING (item_rowid)",
        [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    ).unwrap();
    assert_eq!(stored, (1_700_000_000_000, 1, 1));
}

#[test]
fn removed_items_restore_with_their_ids_order_and_attributes() {
    let mut store = Store::in_memory().unwrap();
    let folder = store.create_folder("仕事", None).unwrap();
    let mut detailed = draft("詳細", Some(&folder.id));
    detailed.tags = vec!["月次".into()];
    detailed.aliases = vec!["しょうさい".into()];
    detailed.memo = "手順".into();
    detailed.favorite = true;
    detailed.pinned = true;
    let items = store.create_items(&[draft("先頭", None), detailed, draft("末尾", Some(&folder.id))]).unwrap();
    let ids: Vec<String> = items.iter().map(|item| item.id.clone()).collect();

    let removed = store.remove_items(&ids[..2]).unwrap();
    assert_eq!(removed, items[..2]);
    assert_eq!(store.list(&ListQuery::default()).unwrap().total, 1);
    // A deleted folder sends its restored links to the top level.
    store.delete_folder(&folder.id).unwrap();
    let restored = store.restore_items(&removed).unwrap();
    assert_eq!(restored[0], items[0]);
    assert_eq!(restored[1].id, items[1].id);
    assert_eq!(restored[1].position, items[1].position);
    assert_eq!(restored[1].input.folder_id, None);
    assert_eq!(restored[1].input.tags, ["月次"]);
    assert!(restored[1].input.pinned && restored[1].input.favorite);
    let page = store.list(&ListQuery::default()).unwrap();
    assert_eq!(page.items.iter().map(|item| item.id.as_str()).collect::<Vec<_>>(), ids);
    assert_eq!(store.list(&find("しょうさい")).unwrap().total, 1);
    assert_eq!(store.list(&ListQuery { scope: Scope::Pinned, ..Default::default() }).unwrap().total, 1);

    // Restoring twice, or a missing ID, changes nothing.
    assert!(matches!(store.restore_items(&removed), Err(StoreError::Invalid(_))));
    assert!(matches!(store.remove_items(&[ids[0].clone(), "missing".into()]), Err(StoreError::ItemNotFound)));
    assert_eq!(store.list(&ListQuery::default()).unwrap().total, 3);
}
