use crate::{Result, Store, StoreError};
use rusqlite::{params, Connection, TransactionBehavior};

/// Keep only the newest `limit` entries. Entry IDs follow the launch order.
fn trim(conn: &Connection, limit: u32) -> Result<usize> {
    Ok(conn.prepare_cached(
        "DELETE FROM launch_history WHERE entry_id <=
         (SELECT entry_id FROM launch_history ORDER BY entry_id DESC LIMIT 1 OFFSET ?)",
    )?.execute([limit])?)
}

impl Store {
    /// Record a successful launch of an item at `launched_at` (Unix time in
    /// milliseconds), then remove the oldest entries beyond `limit`.
    pub fn record_launch(&mut self, id: &str, launched_at: i64, limit: u32) -> Result<()> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let added = tx.prepare_cached(
            "INSERT INTO launch_history(item_rowid, launched_at) SELECT item_rowid, ? FROM items WHERE id = ?",
        )?.execute(params![launched_at, id])?;
        if added == 0 {
            return Err(StoreError::ItemNotFound);
        }
        trim(&tx, limit)?;
        tx.commit()?;
        Ok(())
    }

    /// Apply a lower retention limit now instead of at the next launch.
    /// Returns the number of removed entries.
    pub fn trim_history(&mut self, limit: u32) -> Result<usize> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let removed = trim(&tx, limit)?;
        tx.commit()?;
        Ok(removed)
    }

    pub fn clear_history(&mut self) -> Result<()> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("DELETE FROM launch_history", [])?;
        tx.commit()?;
        Ok(())
    }

    /// The number of retained launches.
    pub fn history_len(&self) -> Result<u64> {
        Ok(self.conn.query_row("SELECT COUNT(*) FROM launch_history", [], |row| row.get(0))?)
    }
}
