use crate::folders::ensure_folder;
use crate::query::item_by_id;
use crate::{Item, ItemInput, Result, Store, StoreError};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::collections::HashSet;
use toberune_core::{fold, search_text};

const INSERT: &str = "INSERT INTO items
    (id, folder_id, name, target, kind, memo, tags, aliases, favorite,
     name_key, target_key, tags_key, search_text, position, pinned, args, aliases_key)
    VALUES (COALESCE(?1, lower(hex(randomblob(16)))), ?2, ?3, ?4, ?5, ?6, ?7, ?8,
            ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
    RETURNING id, position";

const UPDATE: &str = "UPDATE items SET
    folder_id = ?2, name = ?3, target = ?4, kind = ?5, memo = ?6, tags = ?7,
    aliases = ?8, favorite = ?9, name_key = ?10, target_key = ?11, tags_key = ?12,
    search_text = ?13, position = CASE WHEN folder_id IS ?2 THEN position ELSE ?14 END,
    pinned = ?15, args = ?16, aliases_key = ?17
    WHERE id = ?1 RETURNING id, position";

fn next_position(conn: &Connection) -> Result<i64> {
    Ok(conn.query_row("SELECT COALESCE(MAX(position), -1) + 1 FROM items", [], |r| r.get(0))?)
}

/// How a row is written: a new ID, a restored ID, or an existing row.
#[derive(Clone, Copy)]
enum Row<'a> {
    New,
    Restore(&'a str),
    Update(&'a str),
}

fn write_item(
    conn: &Connection,
    row: Row<'_>,
    input: &ItemInput,
    position: i64,
) -> Result<Item> {
    let input = input.cleaned()?;
    let (sql, id) = match row {
        Row::New => (INSERT, None),
        Row::Restore(id) => (INSERT, Some(id)),
        Row::Update(id) => (UPDATE, Some(id)),
    };
    let (id, position) = conn.prepare_cached(sql)?.query_row(
        params![
            id, input.folder_id, input.name, input.target, input.kind.as_str(), input.memo,
            serde_json::to_string(&input.tags)?, serde_json::to_string(&input.aliases)?,
            input.favorite, fold(&input.name), fold(&input.target),
            fold(&input.tags.join("\u{1f}")), input.search_text(), position, input.pinned,
            serde_json::to_string(&input.args)?, input.aliases_key(),
        ],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional()?.ok_or(StoreError::ItemNotFound)?;
    Ok(Item { id, input, position })
}

/// Recompute every stored search key after the folding rules change.
/// The FTS index follows through the search_text update trigger.
pub(crate) fn refresh_search_keys(conn: &Connection) -> Result<()> {
    let rows: Vec<(i64, String, String, String, String, String)> = conn
        .prepare("SELECT item_rowid, name, target, memo, tags, aliases FROM items")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut update = conn.prepare(
        "UPDATE items SET name_key = ?2, target_key = ?3, tags_key = ?4, aliases_key = ?5,
         search_text = ?6 WHERE item_rowid = ?1",
    )?;
    for (rowid, name, target, memo, tags, aliases) in rows {
        let tags: Vec<String> = serde_json::from_str(&tags)?;
        let aliases: Vec<String> = serde_json::from_str(&aliases)?;
        update.execute(params![
            rowid, fold(&name), fold(&target), fold(&tags.join("\u{1f}")), fold(&aliases.join("\u{1f}")),
            search_text(&name, &target, &memo, &tags, &aliases),
        ])?;
    }
    Ok(())
}

fn check_ids(ids: &[String]) -> Result<()> {
    let unique: HashSet<_> = ids.iter().collect();
    if unique.len() != ids.len() {
        return Err(StoreError::Invalid("項目が重複しています。"));
    }
    Ok(())
}

enum Destination<'a> {
    KeepFolders,
    Folder(Option<&'a str>),
}

impl Store {
    pub fn create_item(&mut self, input: &ItemInput) -> Result<Item> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure_folder(&tx, input.folder_id.as_deref())?;
        let item = write_item(&tx, Row::New, input, next_position(&tx)?)?;
        tx.commit()?;
        Ok(item)
    }

    pub fn create_items(&mut self, inputs: &[ItemInput]) -> Result<Vec<Item>> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let first = next_position(&tx)?;
        let mut folders = HashSet::new();
        let mut items = Vec::with_capacity(inputs.len());
        for (index, input) in inputs.iter().enumerate() {
            if folders.insert(input.folder_id.as_deref()) {
                ensure_folder(&tx, input.folder_id.as_deref())?;
            }
            items.push(write_item(&tx, Row::New, input, first + index as i64)?);
        }
        tx.commit()?;
        Ok(items)
    }

    pub fn update_item(&mut self, id: &str, input: &ItemInput) -> Result<Item> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure_folder(&tx, input.folder_id.as_deref())?;
        let item = write_item(&tx, Row::Update(id), input, next_position(&tx)?)?;
        tx.commit()?;
        Ok(item)
    }

    pub fn set_pinned(&mut self, id: &str, pinned: bool) -> Result<Item> {
        self.set_flag(id, pinned, "UPDATE items SET pinned = ? WHERE id = ?")
    }

    pub fn set_favorite(&mut self, id: &str, favorite: bool) -> Result<Item> {
        self.set_flag(id, favorite, "UPDATE items SET favorite = ? WHERE id = ?")
    }

    fn set_flag(&mut self, id: &str, value: bool, sql: &str) -> Result<Item> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if tx.execute(sql, params![value, id])? == 0 {
            return Err(StoreError::ItemNotFound);
        }
        let item = item_by_id(&tx, id)?;
        tx.commit()?;
        Ok(item)
    }

    pub fn duplicate_items(&mut self, ids: &[String]) -> Result<Vec<Item>> {
        check_ids(ids)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let first = next_position(&tx)?;
        let mut copies = Vec::with_capacity(ids.len());
        for (index, id) in ids.iter().enumerate() {
            let mut input = item_by_id(&tx, id)?.input;
            input.name.push_str(" のコピー");
            copies.push(write_item(&tx, Row::New, &input, first + index as i64)?);
        }
        tx.commit()?;
        Ok(copies)
    }

    pub fn delete_items(&mut self, ids: &[String]) -> Result<()> {
        self.remove_items(ids).map(drop)
    }

    /// Delete the items and return their rows, so a caller can restore them.
    pub fn remove_items(&mut self, ids: &[String]) -> Result<Vec<Item>> {
        check_ids(ids)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut removed = Vec::with_capacity(ids.len());
        {
            let mut statement = tx.prepare_cached("DELETE FROM items WHERE id = ?")?;
            for id in ids {
                removed.push(item_by_id(&tx, id)?);
                statement.execute([id])?;
            }
        }
        tx.commit()?;
        Ok(removed)
    }

    /// Put removed rows back with their IDs and manual positions. A row whose
    /// folder has been deleted since returns to the top level.
    pub fn restore_items(&mut self, items: &[Item]) -> Result<Vec<Item>> {
        let ids: Vec<String> = items.iter().map(|item| item.id.clone()).collect();
        check_ids(&ids)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut restored = Vec::with_capacity(items.len());
        for item in items {
            let exists: bool = tx.prepare_cached("SELECT EXISTS(SELECT 1 FROM items WHERE id = ?)")?
                .query_row([&item.id], |row| row.get(0))?;
            if exists {
                return Err(StoreError::Invalid("同じ項目がすでにあるため元に戻せません。"));
            }
            let mut input = item.input.clone();
            match ensure_folder(&tx, input.folder_id.as_deref()) {
                Err(StoreError::FolderNotFound) => input.folder_id = None,
                other => other?,
            }
            restored.push(write_item(&tx, Row::Restore(&item.id), &input, item.position)?);
        }
        tx.commit()?;
        Ok(restored)
    }

    /// The destination is expressed by a stable sibling ID, including when the
    /// client sees only one page. IDs retain their supplied order.
    pub fn move_items(
        &mut self,
        ids: &[String],
        folder_id: Option<&str>,
        before_id: Option<&str>,
    ) -> Result<()> {
        self.place_items(ids, Destination::Folder(folder_id), before_id)
    }

    /// Reorder a filtered or global view while keeping every folder assignment.
    pub fn reorder_items(&mut self, ids: &[String], before_id: Option<&str>) -> Result<()> {
        self.place_items(ids, Destination::KeepFolders, before_id)
    }

    fn place_items(
        &mut self,
        ids: &[String],
        destination: Destination<'_>,
        before_id: Option<&str>,
    ) -> Result<()> {
        check_ids(ids)?;
        if ids.is_empty() {
            return Ok(());
        }
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let (folder_id, keep_folders) = match destination {
            Destination::KeepFolders => (None, true),
            Destination::Folder(id) => {
                ensure_folder(&tx, id)?;
                (id, false)
            }
        };
        let first = if let Some(anchor) = before_id {
            if ids.iter().any(|id| id == anchor) {
                return Err(StoreError::Invalid("移動先には選択外の項目を指定してください。"));
            }
            let position: i64 = tx.query_row(
                "SELECT position FROM items WHERE id = ? AND (? OR folder_id IS ?)",
                params![anchor, keep_folders, folder_id], |row| row.get(0),
            ).optional()?.ok_or(StoreError::Invalid("移動先の項目が見つかりません。"))?;
            // Make room across the entire collection so manual order is also
            // deterministic in the All view. Unselected siblings keep their order.
            tx.execute("UPDATE items SET position = position + ? WHERE position >= ?",
                       params![ids.len() as i64, position])?;
            position
        } else {
            next_position(&tx)?
        };
        {
            let mut update = tx.prepare_cached(
                "UPDATE items SET folder_id = CASE WHEN ?1 THEN folder_id ELSE ?2 END,
                 position = ?3 WHERE id = ?4"
            )?;
            for (index, id) in ids.iter().enumerate() {
                if update.execute(params![keep_folders, folder_id, first + index as i64, id])? == 0 {
                    return Err(StoreError::ItemNotFound);
                }
            }
        }
        tx.commit()?;
        Ok(())
    }
}
