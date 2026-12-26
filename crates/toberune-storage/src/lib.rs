//! Local, versioned launcher storage. All writes are atomic, including batches.

mod backup;
mod features;
mod folders;
mod history;
mod items;
mod query;
mod transfer;

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::{path::Path, time::Duration};
use thiserror::Error;
pub use backup::{list_backups, BACKUP_GENERATIONS, RESTORE_GENERATIONS};
pub use features::DEFAULT_WORKSPACE_ID;
pub use toberune_core::transfer::{BackupEntry, BackupKind, DuplicatePolicy, ExportFile, ImportPlan, ImportReport};
pub use toberune_core::{
    AnalyticsSummary, DuplicateGroup, Folder, Item, ItemInput, ItemKind, ItemPage, KindCount,
    LaunchGroup, LaunchGroupEntry, ListQuery, MaintenanceReport, PathReplacePreview, RankedItem,
    Scope, SmartCriteria, SmartFolder, SnapshotEntry, SortKey, Workspace,
};
pub use transfer::{parse_export, read_import_file, utc_text, write_export};

#[derive(Debug, Error)]
pub enum StoreError {
    #[error(transparent)]
    Validation(#[from] toberune_core::ValidationError),
    #[error("{0}")]
    Invalid(&'static str),
    #[error("項目が見つかりません。")]
    ItemNotFound,
    #[error("フォルダーが見つかりません。")]
    FolderNotFound,
    #[error("このデータベースのバージョン ({0}) には対応していません。")]
    Version(i64),
    #[error("データベースの操作に失敗しました: {0}")]
    Sql(#[from] rusqlite::Error),
    #[error("属性の変換に失敗しました: {0}")]
    Json(#[from] serde_json::Error),
    #[error("ファイルを読み書きできません: {0}")]
    Io(#[from] std::io::Error),
}

pub type Result<T> = std::result::Result<T, StoreError>;

pub struct Store {
    conn: Connection,
}

impl Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        Self::initialize(Connection::open(path)?)
    }

    pub fn in_memory() -> Result<Self> {
        Self::initialize(Connection::open_in_memory()?)
    }

    pub fn get_setting(&self, key: &str) -> Result<Option<serde_json::Value>> {
        let data: Option<String> = self.conn.query_row(
            "SELECT value FROM settings WHERE key = ?", [key], |row| row.get(0),
        ).optional()?;
        Ok(data.map(|text| serde_json::from_str(&text)).transpose()?)
    }

    pub fn set_setting(&mut self, key: &str, value: &serde_json::Value) -> Result<()> {
        let data = serde_json::to_string(value)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "INSERT INTO settings(key, value) VALUES (?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value", params![key, data],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn initialize(mut conn: Connection) -> Result<Self> {
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.pragma_update(None, "foreign_keys", true)?;
        migrate(&mut conn)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "temp_store", "MEMORY")?;
        conn.pragma_update(None, "cache_size", -16_000)?;
        conn.pragma_update(None, "mmap_size", 134_217_728i64)?;
        Ok(Self { conn })
    }
}

pub(crate) const SCHEMA_VERSION: i64 = 7;

/// Bring a database to the current schema in one transaction. Also used for a
/// backup that is about to be restored, before it replaces the live data.
pub(crate) fn migrate(conn: &mut Connection) -> Result<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version = tx.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))?;
    if !(0..=SCHEMA_VERSION).contains(&version) {
        return Err(StoreError::Version(version));
    }
    if version == 0 {
        tx.execute_batch(include_str!("schema.sql"))?;
    }
    if version < 2 {
        tx.execute_batch(include_str!("dock-pins.sql"))?;
    }
    if version < 3 {
        tx.execute_batch(include_str!("args-settings.sql"))?;
    }
    if version < 4 {
        tx.execute_batch(include_str!("aliases-key.sql"))?;
        items::refresh_search_keys(&tx)?;
    }
    if version < 5 {
        tx.execute_batch(include_str!("launch-history.sql"))?;
    }
    if version < 6 {
        tx.execute_batch(include_str!("features-v6.sql"))?;
    }
    if version < 7 {
        tx.execute_batch(include_str!("indexes-v7.sql"))?;
    }
    tx.commit()?;
    Ok(())
}
