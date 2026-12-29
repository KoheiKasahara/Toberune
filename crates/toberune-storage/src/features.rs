//! Workspaces, smart folders, launch groups, trash, maintenance, and analytics.

use crate::items::check_ids;
use crate::query::{read_item, row_str, COLUMNS};
use crate::{Result, Store, StoreError};
use rusqlite::{params, OptionalExtension, Row, TransactionBehavior};
use std::collections::{BTreeMap, HashMap};
use toberune_core::{
    clean_name, fold, AnalyticsSummary, DuplicateGroup, Item, ItemKind, ItemPage,
    KindCount, LaunchGroup, LaunchGroupEntry, MaintenanceReport, PathReplacePreview, RankedItem,
    SmartCriteria, SmartFolder, Workspace,
};

pub const DEFAULT_WORKSPACE_ID: &str = "default";

fn read_workspace(row: &Row<'_>) -> rusqlite::Result<Workspace> {
    Ok(Workspace {
        id: row.get(0)?,
        name: row.get(1)?,
        position: row.get(2)?,
    })
}

fn read_smart_folder(row: &Row<'_>) -> rusqlite::Result<SmartFolder> {
    let raw: String = row.get(2)?;
    let criteria: SmartCriteria = serde_json::from_str(&raw).unwrap_or_default();
    Ok(SmartFolder {
        id: row.get(0)?,
        name: row.get(1)?,
        criteria,
        position: row.get(3)?,
    })
}

fn read_launch_group(row: &Row<'_>) -> rusqlite::Result<LaunchGroup> {
    let raw: String = row.get(2)?;
    let entries: Vec<LaunchGroupEntry> = serde_json::from_str(&raw).unwrap_or_default();
    Ok(LaunchGroup {
        id: row.get(0)?,
        name: row.get(1)?,
        entries,
        position: row.get(3)?,
    })
}

fn is_local_kind(kind: ItemKind) -> bool {
    matches!(
        kind,
        ItemKind::File
            | ItemKind::Folder
            | ItemKind::App
            | ItemKind::Shortcut
            | ItemKind::Script
            | ItemKind::Unc
    )
}

impl Store {
    // --- Trash ---

    pub fn trash_items(&mut self, ids: &[String], deleted_at: i64) -> Result<()> {
        check_ids(ids)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        {
            let mut stmt = tx.prepare_cached("UPDATE items SET deleted_at = ?1 WHERE id = ?2 AND deleted_at IS NULL")?;
            for id in ids {
                if stmt.execute(params![deleted_at, id])? == 0 {
                    return Err(StoreError::ItemNotFound);
                }
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn restore_items(&mut self, ids: &[String]) -> Result<()> {
        check_ids(ids)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        {
            let mut stmt = tx.prepare_cached("UPDATE items SET deleted_at = NULL WHERE id = ?1 AND deleted_at IS NOT NULL")?;
            for id in ids {
                if stmt.execute([id])? == 0 {
                    return Err(StoreError::ItemNotFound);
                }
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn empty_trash(&mut self, workspace_id: Option<&str>) -> Result<usize> {
        let ws = workspace_id.unwrap_or(DEFAULT_WORKSPACE_ID);
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let removed = tx.execute(
            "DELETE FROM items WHERE workspace_id = ?1 AND deleted_at IS NOT NULL",
            [ws],
        )?;
        tx.commit()?;
        Ok(removed)
    }

    pub fn trash_count(&self, workspace_id: Option<&str>) -> Result<u64> {
        let ws = workspace_id.unwrap_or(DEFAULT_WORKSPACE_ID);
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM items WHERE workspace_id = ?1 AND deleted_at IS NOT NULL",
            [ws],
            |r| r.get(0),
        )?)
    }

    // --- Workspaces ---

    pub fn list_workspaces(&self) -> Result<Vec<Workspace>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT id, name, position FROM workspaces ORDER BY position ASC, id ASC",
        )?;
        let rows = stmt.query_map([], read_workspace)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn create_workspace(&mut self, name: &str) -> Result<Workspace> {
        let name = clean_name(name)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let ws = tx.query_row(
            "INSERT INTO workspaces(name, position)
             VALUES (?1, (SELECT COALESCE(MAX(position), -1) + 1 FROM workspaces))
             RETURNING id, name, position",
            [name],
            read_workspace,
        )?;
        tx.commit()?;
        Ok(ws)
    }

    pub fn rename_workspace(&mut self, id: &str, name: &str) -> Result<Workspace> {
        let name = clean_name(name)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let ws = tx
            .query_row(
                "UPDATE workspaces SET name = ?1 WHERE id = ?2 RETURNING id, name, position",
                params![name, id],
                read_workspace,
            )
            .optional()?
            .ok_or(StoreError::Invalid("ワークスペースが見つかりません。"))?;
        tx.commit()?;
        Ok(ws)
    }

    pub fn delete_workspace(&mut self, id: &str) -> Result<()> {
        if id == DEFAULT_WORKSPACE_ID {
            return Err(StoreError::Invalid("既定のワークスペースは削除できません。"));
        }
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("DELETE FROM items WHERE workspace_id = ?1", [id])?;
        tx.execute("UPDATE folders SET parent_id = NULL WHERE workspace_id = ?1", [id])?;
        tx.execute("DELETE FROM folders WHERE workspace_id = ?1", [id])?;
        let deleted = tx.execute("DELETE FROM workspaces WHERE id = ?1", [id])?;
        if deleted == 0 {
            return Err(StoreError::Invalid("ワークスペースが見つかりません。"));
        }
        tx.commit()?;
        Ok(())
    }

    // --- Smart Folders ---

    pub fn list_smart_folders(&self, workspace_id: Option<&str>) -> Result<Vec<SmartFolder>> {
        let ws = workspace_id.unwrap_or(DEFAULT_WORKSPACE_ID);
        let mut stmt = self.conn.prepare_cached(
            "SELECT id, name, criteria, position FROM smart_folders WHERE workspace_id = ?1 ORDER BY position ASC, id ASC",
        )?;
        let rows = stmt.query_map([ws], read_smart_folder)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn save_smart_folder(
        &mut self,
        id: Option<&str>,
        workspace_id: Option<&str>,
        name: &str,
        criteria: &SmartCriteria,
    ) -> Result<SmartFolder> {
        let name = clean_name(name)?;
        let ws = workspace_id.unwrap_or(DEFAULT_WORKSPACE_ID);
        let json = serde_json::to_string(criteria)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let folder = if let Some(existing_id) = id {
            tx.query_row(
                "UPDATE smart_folders SET name = ?1, criteria = ?2 WHERE id = ?3 RETURNING id, name, criteria, position",
                params![name, json, existing_id],
                read_smart_folder,
            )
            .optional()?
            .ok_or(StoreError::FolderNotFound)?
        } else {
            tx.query_row(
                "INSERT INTO smart_folders(workspace_id, name, criteria, position)
                 VALUES (?1, ?2, ?3, (SELECT COALESCE(MAX(position), -1) + 1 FROM smart_folders WHERE workspace_id = ?1))
                 RETURNING id, name, criteria, position",
                params![ws, name, json],
                read_smart_folder,
            )?
        };
        tx.commit()?;
        Ok(folder)
    }

    pub fn delete_smart_folder(&mut self, id: &str) -> Result<()> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if tx.execute("DELETE FROM smart_folders WHERE id = ?1", [id])? == 0 {
            return Err(StoreError::FolderNotFound);
        }
        tx.commit()?;
        Ok(())
    }

    pub fn list_smart_folder_items(&self, id: &str, offset: u32, limit: u32) -> Result<ItemPage> {
        let tx = self.conn.unchecked_transaction()?;
        let (ws, raw_criteria): (String, String) = tx
            .prepare_cached("SELECT workspace_id, criteria FROM smart_folders WHERE id = ?1")?
            .query_row([id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?
            .ok_or(StoreError::FolderNotFound)?;
        let criteria: SmartCriteria = serde_json::from_str(&raw_criteria)?;

        let mut predicates: Vec<&str> = vec!["items.workspace_id = ?", "items.deleted_at IS NULL"];
        let mut values: Vec<rusqlite::types::Value> = vec![ws.into()];

        if let Some(kind) = criteria.kind {
            predicates.push("items.kind = ?");
            values.push(kind.as_str().to_owned().into());
        }
        if criteria.favorite_only {
            predicates.push("items.favorite = 1");
        }
        if criteria.pinned_only {
            predicates.push("items.pinned = 1");
        }
        if criteria.unlaunched_only {
            predicates.push("items.launch_count = 0");
        }
        if let Some(min) = criteria.min_launches {
            predicates.push("items.launch_count >= ?");
            values.push((min.min(i64::MAX as u64) as i64).into());
        }
        if let Some(tag_key) = criteria.tag.as_deref().map(fold).filter(|s| !s.is_empty()) {
            predicates.push("instr(char(31) || items.tags_key || char(31), char(31) || ? || char(31)) > 0");
            values.push(tag_key.into());
        }

        let normalized = fold(&criteria.text);
        let mut indexed_terms = Vec::new();
        for term in normalized.split_whitespace() {
            if term.chars().count() < 3 || term.contains('\0') {
                predicates.push("instr(items.search_text, ?) > 0");
                values.push(term.to_owned().into());
            } else {
                indexed_terms.push(format!("\"{}\"", term.replace('"', "\"\"")));
            }
        }
        let source = if !indexed_terms.is_empty() {
            predicates.push("item_search MATCH ?");
            values.push(indexed_terms.join(" AND ").into());
            "item_search JOIN items ON items.item_rowid = item_search.rowid"
        } else {
            "items"
        };

        let filter = format!(" WHERE {}", predicates.join(" AND "));
        let count_sql = format!("SELECT COUNT(*) FROM {source}{filter}");
        let total: u64 = tx
            .prepare_cached(&count_sql)?
            .query_row(rusqlite::params_from_iter(&values), |r| r.get(0))?;

        let mut items = Vec::new();
        if limit > 0 && u64::from(offset) < total {
            let page_sql = format!(
                "SELECT {COLUMNS} FROM {source}{filter} ORDER BY items.position ASC, items.id ASC LIMIT ? OFFSET ?"
            );
            values.push(i64::from(limit).into());
            values.push(i64::from(offset).into());
            items = tx
                .prepare_cached(&page_sql)?
                .query_map(rusqlite::params_from_iter(&values), read_item)?
                .collect::<rusqlite::Result<_>>()?;
        }
        tx.commit()?;
        Ok(ItemPage { items, total })
    }

    // --- Launch Groups ---

    pub fn list_launch_groups(&self, workspace_id: Option<&str>) -> Result<Vec<LaunchGroup>> {
        let ws = workspace_id.unwrap_or(DEFAULT_WORKSPACE_ID);
        let mut stmt = self.conn.prepare_cached(
            "SELECT id, name, entries, position FROM launch_groups WHERE workspace_id = ?1 ORDER BY position ASC, id ASC",
        )?;
        let rows = stmt.query_map([ws], read_launch_group)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn save_launch_group(
        &mut self,
        id: Option<&str>,
        workspace_id: Option<&str>,
        name: &str,
        entries: &[LaunchGroupEntry],
    ) -> Result<LaunchGroup> {
        let name = clean_name(name)?;
        if entries.is_empty() {
            return Err(StoreError::Invalid("起動グループには1件以上の項目を指定してください。"));
        }
        let ws = workspace_id.unwrap_or(DEFAULT_WORKSPACE_ID);
        let json = serde_json::to_string(entries)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let group = if let Some(existing_id) = id {
            tx.query_row(
                "UPDATE launch_groups SET name = ?1, entries = ?2 WHERE id = ?3 RETURNING id, name, entries, position",
                params![name, json, existing_id],
                read_launch_group,
            )
            .optional()?
            .ok_or(StoreError::ItemNotFound)?
        } else {
            tx.query_row(
                "INSERT INTO launch_groups(workspace_id, name, entries, position)
                 VALUES (?1, ?2, ?3, (SELECT COALESCE(MAX(position), -1) + 1 FROM launch_groups WHERE workspace_id = ?1))
                 RETURNING id, name, entries, position",
                params![ws, name, json],
                read_launch_group,
            )?
        };
        tx.commit()?;
        Ok(group)
    }

    pub fn delete_launch_group(&mut self, id: &str) -> Result<()> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if tx.execute("DELETE FROM launch_groups WHERE id = ?1", [id])? == 0 {
            return Err(StoreError::ItemNotFound);
        }
        tx.commit()?;
        Ok(())
    }

    // --- Maintenance (F13) ---

    pub fn maintenance_report(
        &self,
        workspace_id: Option<&str>,
        path_exists: impl Fn(&str) -> bool,
    ) -> Result<MaintenanceReport> {
        let ws = workspace_id.unwrap_or(DEFAULT_WORKSPACE_ID);
        let sql = format!(
            "SELECT {COLUMNS} FROM items WHERE workspace_id = ?1 AND deleted_at IS NULL ORDER BY position ASC, id ASC"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let items: Vec<Item> = stmt
            .query_map([ws], read_item)?
            .collect::<rusqlite::Result<_>>()?;

        let mut missing_items = Vec::new();
        let mut checked_local_count = 0usize;
        let mut by_target: BTreeMap<String, Vec<Item>> = BTreeMap::new();

        for item in items {
            if is_local_kind(item.input.kind) && !toberune_core::has_placeholders(&item.input.target) {
                checked_local_count += 1;
                if !path_exists(&item.input.target) {
                    missing_items.push(item.clone());
                }
            }
            by_target
                .entry(item.input.target.clone())
                .or_default()
                .push(item);
        }

        let duplicate_groups = by_target
            .into_iter()
            .filter(|(_, group)| group.len() > 1)
            .map(|(target, items)| DuplicateGroup { target, items })
            .collect();

        Ok(MaintenanceReport {
            missing_items,
            duplicate_groups,
            checked_local_count,
        })
    }

    pub fn replace_path_prefix(
        &mut self,
        workspace_id: Option<&str>,
        from_prefix: &str,
        to_prefix: &str,
        dry_run: bool,
    ) -> Result<Vec<PathReplacePreview>> {
        if from_prefix.is_empty() {
            return Err(StoreError::Invalid("置換元のパスを入力してください。"));
        }
        if to_prefix.chars().any(char::is_control) {
            return Err(StoreError::Invalid("置換後のパスに制御文字は使用できません。"));
        }
        let ws = workspace_id.unwrap_or(DEFAULT_WORKSPACE_ID);
        let from_lower = from_prefix.to_ascii_lowercase();
        let behavior = if dry_run {
            TransactionBehavior::Deferred
        } else {
            TransactionBehavior::Immediate
        };
        let tx = self.conn.transaction_with_behavior(behavior)?;
        let matches: Vec<(String, String, String, String, String, String, String)> = {
            let mut stmt = tx.prepare_cached(
                "SELECT id, name, target, name_key, memo, tags_key, aliases_key
                 FROM items WHERE workspace_id = ?1 AND deleted_at IS NULL ORDER BY position ASC, id ASC",
            )?;
            let mut rows = stmt.query([ws])?;
            let mut found = Vec::new();
            while let Some(row) = rows.next()? {
                let target = row_str(row, 2)?;
                if target.len() >= from_prefix.len()
                    && target.is_char_boundary(from_prefix.len())
                    && target[..from_prefix.len()].to_ascii_lowercase() == from_lower
                {
                    found.push((
                        row.get(0)?,
                        row.get(1)?,
                        target.to_owned(),
                        row.get(3)?,
                        row.get(4)?,
                        row.get(5)?,
                        row.get(6)?,
                    ));
                }
            }
            found
        };

        let mut previews = Vec::with_capacity(matches.len());
        if !dry_run && !matches.is_empty() {
            let mut update = tx.prepare_cached(
                "UPDATE items SET target = ?1, target_key = ?2, search_text = ?3 WHERE id = ?4",
            )?;
            for (id, name, target, name_key, memo, tags_key, aliases_key) in matches {
                let after = format!("{to_prefix}{}", &target[from_prefix.len()..]);
                let target_key = fold(&after);
                let memo_key = fold(&memo);
                let st = toberune_core::join_search_keys(
                    &name_key,
                    &target_key,
                    &memo_key,
                    &tags_key,
                    &aliases_key,
                );
                update.execute(params![after, target_key, st, id])?;
                previews.push(PathReplacePreview {
                    item_id: id,
                    name,
                    before: target,
                    after,
                });
            }
        } else {
            for (id, name, target, ..) in matches {
                let after = format!("{to_prefix}{}", &target[from_prefix.len()..]);
                previews.push(PathReplacePreview {
                    item_id: id,
                    name,
                    before: target,
                    after,
                });
            }
        }
        if !dry_run {
            tx.commit()?;
        }
        Ok(previews)
    }

    // --- Analytics ---

    pub fn analytics_summary(&self, workspace_id: Option<&str>) -> Result<AnalyticsSummary> {
        let ws = workspace_id.unwrap_or(DEFAULT_WORKSPACE_ID);
        let tx = self.conn.unchecked_transaction()?;

        let mut total_items: u64 = 0;
        let mut unlaunched_count: u64 = 0;
        let mut by_kind_map: HashMap<String, u64> = HashMap::new();
        {
            let mut stmt = tx.prepare_cached(
                "SELECT kind, COUNT(*), COALESCE(SUM(CASE WHEN launch_count = 0 THEN 1 ELSE 0 END), 0)
                 FROM items WHERE workspace_id = ?1 AND deleted_at IS NULL GROUP BY kind",
            )?;
            let rows = stmt.query_map([ws], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, u64>(1)?, r.get::<_, u64>(2)?))
            })?;
            for row in rows {
                let (k, count, unlaunched) = row?;
                total_items += count;
                unlaunched_count += unlaunched;
                by_kind_map.insert(k, count);
            }
        }
        let all_kinds = [
            ItemKind::Web,
            ItemKind::File,
            ItemKind::Folder,
            ItemKind::App,
            ItemKind::Shortcut,
            ItemKind::Script,
            ItemKind::Unc,
            ItemKind::Uri,
            ItemKind::Snippet,
        ];
        let by_kind = all_kinds
            .into_iter()
            .filter_map(|kind| {
                let count = *by_kind_map.get(kind.as_str()).unwrap_or(&0);
                (count > 0).then_some(KindCount { kind, count })
            })
            .collect();

        let top_items = {
            let mut stmt = tx.prepare_cached(
                "SELECT id, name, kind, launch_count, COALESCE(last_launch, 0)
                 FROM items WHERE workspace_id = ?1 AND deleted_at IS NULL AND launch_count > 0
                 ORDER BY launch_count DESC, last_launch DESC, position ASC LIMIT 10",
            )?;
            let rows = stmt.query_map([ws], |r| {
                let kind = ItemKind::from_str(row_str(r, 2)?).unwrap_or(ItemKind::File);
                Ok(RankedItem {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    kind,
                    count: r.get(3)?,
                    last_launched_at: r.get(4)?,
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };

        let mut by_hour = vec![0u64; 24];
        let mut total_launches: u64 = 0;
        {
            let mut stmt = tx.prepare_cached(
                "SELECT ((h.launched_at / 3600000) % 24 + 24) % 24 AS hour, COUNT(*)
                 FROM launch_history h JOIN items i ON i.item_rowid = h.item_rowid
                 WHERE i.workspace_id = ?1 AND i.deleted_at IS NULL
                 GROUP BY hour",
            )?;
            let rows = stmt.query_map([ws], |r| Ok((r.get::<_, usize>(0)?, r.get::<_, u64>(1)?)))?;
            for row in rows {
                let (hour, count) = row?;
                if hour < 24 {
                    by_hour[hour] += count;
                    total_launches += count;
                }
            }
        }
        tx.commit()?;

        Ok(AnalyticsSummary {
            total_items,
            total_launches,
            unlaunched_count,
            by_kind,
            top_items,
            by_hour,
        })
    }
}
