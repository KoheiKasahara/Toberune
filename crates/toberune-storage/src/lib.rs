//! Local, versioned launcher storage. All writes are atomic, including batches.

mod folders;
mod items;
mod query;

use rusqlite::{Connection, TransactionBehavior};
use std::{path::Path, time::Duration};
use thiserror::Error;
pub use toberune_core::{Folder, Item, ItemInput, ItemKind, ItemPage, ListQuery, Scope, SortKey};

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

    fn initialize(mut conn: Connection) -> Result<Self> {
        conn.busy_timeout(Duration::from_secs(5))?;
        conn.pragma_update(None, "foreign_keys", true)?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let version = tx.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))?;
        if !(0..=2).contains(&version) {
            return Err(StoreError::Version(version));
        }
        if version == 0 {
            tx.execute_batch(include_str!("schema.sql"))?;
        }
        if version < 2 {
            tx.execute_batch(include_str!("dock-pins.sql"))?;
        }
        tx.commit()?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Ok(Self { conn })
    }
}
