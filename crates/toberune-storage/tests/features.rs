use toberune_storage::{
    ItemInput, ItemKind, LaunchGroupEntry, ListQuery, Scope, SmartCriteria, Store,
};

fn item(name: &str, target: &str, kind: ItemKind) -> ItemInput {
    ItemInput {
        name: name.into(),
        target: target.into(),
        kind,
        folder_id: None,
        memo: String::new(),
        tags: Vec::new(),
        aliases: Vec::new(),
        favorite: false,
        pinned: false,
        args: Vec::new(),
    }
}

#[test]
fn trash_restore_and_empty_workflow() {
    let mut store = Store::in_memory().unwrap();
    let a = store.create_item(&item("A", "https://a.example", ItemKind::Web)).unwrap();
    let b = store.create_item(&item("B", "https://b.example", ItemKind::Web)).unwrap();

    store.trash_items(&[a.id.clone()], 1_700_000_000_000).unwrap();
    assert_eq!(store.list(&ListQuery::default()).unwrap().total, 1);
    assert_eq!(store.trash_count(None).unwrap(), 1);
    let trashed = store.list(&ListQuery { scope: Scope::Trash, ..Default::default() }).unwrap();
    assert_eq!(trashed.total, 1);
    assert_eq!(trashed.items[0].id, a.id);

    store.restore_items(&[a.id.clone()]).unwrap();
    assert_eq!(store.list(&ListQuery::default()).unwrap().total, 2);
    assert_eq!(store.trash_count(None).unwrap(), 0);

    store.trash_items(&[b.id.clone()], 1_700_000_001_000).unwrap();
    assert_eq!(store.empty_trash(None).unwrap(), 1);
    assert_eq!(store.trash_count(None).unwrap(), 0);
}

#[test]
fn workspaces_isolate_items_folders_and_groups() {
    let mut store = Store::in_memory().unwrap();
    let work = store.create_workspace("仕事").unwrap();
    assert_eq!(store.list_workspaces().unwrap().len(), 2);

    store.create_item(&item("Personal", "https://personal.example", ItemKind::Web)).unwrap();
    let work_folder = store.create_folder_in_workspace("案件", None, Some(&work.id)).unwrap();
    let mut wi = item("WorkDoc", "https://work.example", ItemKind::Web);
    wi.folder_id = Some(work_folder.id.clone());
    let work_item = store.create_item_in_workspace(&wi, Some(&work.id)).unwrap();

    let default_items = store.list(&ListQuery { workspace_id: Some("default".into()), ..Default::default() }).unwrap();
    let work_items = store.list(&ListQuery { workspace_id: Some(work.id.clone()), ..Default::default() }).unwrap();
    assert_eq!(default_items.total, 1);
    assert_eq!(work_items.total, 1);
    assert_eq!(work_items.items[0].id, work_item.id);
    assert_eq!(store.folders_in_workspace(Some(&work.id)).unwrap().len(), 1);

    let group = store
        .save_launch_group(None, Some(&work.id), "朝イチ", &[LaunchGroupEntry { item_id: work_item.id.clone(), delay_ms: 200 }])
        .unwrap();
    assert_eq!(store.list_launch_groups(Some(&work.id)).unwrap().len(), 1);
    assert_eq!(group.entries[0].delay_ms, 200);

    store.delete_workspace(&work.id).unwrap();
    assert_eq!(store.list_workspaces().unwrap().len(), 1);
}

#[test]
fn smart_folders_maintenance_and_analytics() {
    let mut store = Store::in_memory().unwrap();
    let mut s1 = item("Git コミット", "git commit -m \"{msg}\"", ItemKind::Snippet);
    s1.tags = vec!["開発".into()];
    let i1 = store.create_item(&s1).unwrap();
    let i2 = store.create_item(&item("資料1", r"D:\work\doc1.txt", ItemKind::File)).unwrap();
    let _i3 = store.create_item(&item("資料1重複", r"D:\work\doc1.txt", ItemKind::File)).unwrap();
    store.record_launch(&i1.id, 1_700_000_000_000, 1000).unwrap();
    store.record_launch(&i1.id, 1_700_003_600_000, 1000).unwrap();

    let sf = store
        .save_smart_folder(
            None,
            None,
            "開発スニペット",
            &SmartCriteria {
                kind: Some(ItemKind::Snippet),
                tag: Some("開発".into()),
                ..Default::default()
            },
        )
        .unwrap();
    let page = store.list_smart_folder_items(&sf.id, 0, 50).unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.items[0].id, i1.id);

    let report = store.maintenance_report(None, |_| false).unwrap();
    assert_eq!(report.missing_items.len(), 2);
    assert_eq!(report.duplicate_groups.len(), 1);

    let preview = store.replace_path_prefix(None, r"D:\work\", r"E:\projects\", true).unwrap();
    assert_eq!(preview.len(), 2);
    assert_eq!(store.get_item(&i2.id).unwrap().input.target, r"D:\work\doc1.txt");

    let applied = store.replace_path_prefix(None, r"D:\work\", r"E:\projects\", false).unwrap();
    assert_eq!(applied.len(), 2);
    assert_eq!(store.get_item(&i2.id).unwrap().input.target, r"E:\projects\doc1.txt");

    let stats = store.analytics_summary(None).unwrap();
    assert_eq!(stats.total_items, 3);
    assert_eq!(stats.total_launches, 2);
    assert_eq!(stats.unlaunched_count, 2);
    assert_eq!(stats.top_items.len(), 1);
    assert_eq!(stats.top_items[0].count, 2);
}
