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

enum Placement<'a> {
    KeepIfSameParent,
    End,
    Before(&'a str),
}

impl Store {
    pub fn folders(&self) -> Result<Vec<Folder>> {
        self.folders_in_workspace(None)
    }

    pub fn folders_in_workspace(&self, workspace_id: Option<&str>) -> Result<Vec<Folder>> {
        let ws = workspace_id.unwrap_or(crate::DEFAULT_WORKSPACE_ID);
        let sql = "SELECT id, parent_id, name, position FROM folders WHERE workspace_id = ?1 ORDER BY position, id";
        let mut statement = self.conn.prepare_cached(sql)?;
        let rows = statement.query_map([ws], read_folder)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn create_folder(&mut self, name: &str, parent_id: Option<&str>) -> Result<Folder> {
        self.create_folder_in_workspace(name, parent_id, None)
    }

    pub fn create_folder_in_workspace(
        &mut self,
        name: &str,
        parent_id: Option<&str>,
        workspace_id: Option<&str>,
    ) -> Result<Folder> {
        let name = clean_name(name)?;
        let ws = workspace_id.unwrap_or(crate::DEFAULT_WORKSPACE_ID);
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        ensure_folder(&tx, parent_id)?;
        let folder = tx.query_row(
            "INSERT INTO folders(parent_id, name, position, workspace_id)
             VALUES (?1, ?2, (SELECT COALESCE(MAX(position), -1) + 1 FROM folders), ?3)
             RETURNING id, parent_id, name, position",
            params![parent_id, name, ws], read_folder,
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
        self.place_folder(id, parent_id, Placement::KeepIfSameParent)
    }

    /// Insert before a sibling's stable ID, or append when no anchor is given.
    pub fn move_folder_before(
        &mut self,
        id: &str,
        parent_id: Option<&str>,
        before_id: Option<&str>,
    ) -> Result<()> {
        self.place_folder(id, parent_id, before_id.map_or(Placement::End, Placement::Before))
    }

    fn place_folder(&mut self, id: &str, parent_id: Option<&str>, placement: Placement<'_>) -> Result<()> {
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
        match placement {
            Placement::Before(anchor) => {
                if anchor == id {
                    return Err(StoreError::Invalid("移動先には別のフォルダーを指定してください。"));
                }
                let (position, previous): (i64, Option<String>) = tx.query_row(
                    "SELECT a.position, (
                        SELECT f.id FROM folders f
                        WHERE f.parent_id IS ?2 AND (f.position, f.id) < (a.position, a.id)
                        ORDER BY f.position DESC, f.id DESC LIMIT 1
                     ) FROM folders a WHERE a.id = ?1 AND a.parent_id IS ?2",
                    params![anchor, parent_id], |r| Ok((r.get(0)?, r.get(1)?)),
                ).optional()?.ok_or(StoreError::Invalid("指定した位置に移動先のフォルダーがありません。"))?;
                if previous.as_deref() != Some(id) {
                    // Folder ranks are global. Leave the anchor and all later ranks in order.
                    tx.execute("UPDATE folders SET position = position + 1 WHERE position >= ?1 AND id <> ?2",
                               params![position, id])?;
                    tx.execute("UPDATE folders SET parent_id = ?1, position = ?2 WHERE id = ?3",
                               params![parent_id, position, id])?;
                }
            }
            Placement::KeepIfSameParent | Placement::End => {
                let append = matches!(placement, Placement::End);
                tx.execute(
                    "UPDATE folders SET parent_id = ?2, position = (SELECT MAX(position) + 1 FROM folders)
                     WHERE id = ?1 AND (parent_id IS NOT ?2 OR (?3 AND EXISTS (
                        SELECT 1 FROM folders f WHERE f.parent_id IS ?2
                        AND (f.position, f.id) > (folders.position, folders.id)
                     )))",
                    params![id, parent_id, append],
                )?;
            }
        }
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
