use crate::{Folder, Result, Store, StoreError};
use rusqlite::{params, Connection, OptionalExtension, Row, TransactionBehavior};
use toberune_core::clean_name;

fn read_folder(row: &Row<'_>) -> rusqlite::Result<Folder> {
    Ok(Folder {
        id: row.get(0)?,
        parent_id: row.get(1)?,
        name: row.get(2)?,
        position: row.get(3)?,
    })
}

pub(super) fn ensure_folder(conn: &Connection, id: Option<&str>) -> Result<()> {
    if let Some(id) = id {
        let exists: bool = conn.prepare_cached("SELECT EXISTS(SELECT 1 FROM folders WHERE id = ?)")?
            .query_row([id], |r| r.get(0))?;
        if !exists {
            return Err(StoreError::FolderNotFound);
        }
    }
    Ok(())
}

impl Store {
    pub fn folders(&self) -> Result<Vec<Folder>> {
        let sql = "SELECT id, parent_id, name, position FROM folders ORDER BY position, id";
        let mut statement = self.conn.prepare_cached(sql)?;
        let rows = statement.query_map([], read_folder)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn create_folder(&mut self, name: &str, parent_id: Option<&str>) -> Result<Folder> {
        let name = clean_name(name)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure_folder(&tx, parent_id)?;
        let folder = tx.query_row(
            "INSERT INTO folders(parent_id, name, position)
             VALUES (?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM folders))
             RETURNING id, parent_id, name, position",
            params![parent_id, name], read_folder,
        )?;
        tx.commit()?;
        Ok(folder)
    }

    pub fn rename_folder(&mut self, id: &str, name: &str) -> Result<Folder> {
        let name = clean_name(name)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let folder = tx.query_row(
            "UPDATE folders SET name = ? WHERE id = ? RETURNING id, parent_id, name, position",
            params![name, id], read_folder,
        ).optional()?.ok_or(StoreError::FolderNotFound)?;
        tx.commit()?;
        Ok(folder)
    }

    pub fn move_folder(&mut self, id: &str, parent_id: Option<&str>) -> Result<()> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure_folder(&tx, Some(id))?;
        ensure_folder(&tx, parent_id)?;
        if let Some(parent) = parent_id {
            // Walk the candidate's ancestors rather than scanning the moved subtree.
            let cycle: bool = tx.query_row(
                "WITH RECURSIVE ancestors(id, parent_id) AS (
                    SELECT id, parent_id FROM folders WHERE id = ?1
                    UNION
                    SELECT f.id, f.parent_id FROM folders f JOIN ancestors a ON f.id = a.parent_id
                 ) SELECT EXISTS(SELECT 1 FROM ancestors WHERE id = ?2)",
                params![parent, id], |r| r.get(0),
            )?;
            if cycle {
                return Err(StoreError::Invalid("自分自身や子孫を親フォルダーにはできません。"));
            }
        }
        tx.execute(
            "UPDATE folders SET parent_id = ?, position = (SELECT MAX(position) + 1 FROM folders)
             WHERE id = ? AND parent_id IS NOT ?",
            params![parent_id, id, parent_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Remove the grouping and keep its items and immediate children in its parent.
    pub fn delete_folder(&mut self, id: &str) -> Result<()> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let parent: Option<String> = tx.query_row(
            "SELECT parent_id FROM folders WHERE id = ?", [id], |r| r.get(0),
        ).optional()?.ok_or(StoreError::FolderNotFound)?;
        tx.execute("UPDATE items SET folder_id = ? WHERE folder_id = ?", params![parent, id])?;
        tx.execute("UPDATE folders SET parent_id = ? WHERE parent_id = ?", params![parent, id])?;
        tx.execute("DELETE FROM folders WHERE id = ?", [id])?;
        tx.commit()?;
        Ok(())
    }
}
