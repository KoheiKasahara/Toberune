//! Generations of the database file, written with the SQLite backup API.
//!
//! A backup is a single self-contained SQLite file named by its UTC time.
//! A restore checks and migrates the chosen file in memory, saves the data in
//! use as a separate "before restore" generation, and only then copies the
//! checked data over the live database in one step.

use crate::transfer::{days_from_civil, utc_parts};
use crate::{migrate, Result, Store, StoreError};
use rusqlite::backup::{Backup, StepResult};
use rusqlite::{Connection, OpenFlags};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use toberune_core::transfer::{BackupEntry, BackupKind};

/// Generations the user saves. The oldest is removed after each new one.
pub const BACKUP_GENERATIONS: usize = 10;
/// Copies of the data in use, saved automatically before each restore.
pub const RESTORE_GENERATIONS: usize = 3;

const EXTENSION: &str = ".sqlite3";

fn prefix(kind: BackupKind) -> &'static str {
    match kind {
        BackupKind::Backup => "toberune-",
        BackupKind::BeforeRestore => "before-restore-",
    }
}

fn file_name(kind: BackupKind, unix_seconds: u64, sequence: u32) -> String {
    let [year, month, day, hour, minute, second] = utc_parts(unix_seconds);
    let suffix = if sequence == 0 { String::new() } else { format!("-{sequence}") };
    format!("{}{year:04}{month:02}{day:02}-{hour:02}{minute:02}{second:02}{suffix}{EXTENSION}", prefix(kind))
}

fn number(text: &str) -> Option<u64> {
    (!text.is_empty() && text.bytes().all(|b| b.is_ascii_digit())).then(|| text.parse().ok()).flatten()
}

/// The kind, UTC seconds and same-second sequence encoded in a backup name.
/// Anything else, including a path, is refused.
fn parse_name(name: &str) -> Option<(BackupKind, u64, u32)> {
    let stem = name.strip_suffix(EXTENSION)?;
    let (kind, stamp) = [BackupKind::Backup, BackupKind::BeforeRestore].into_iter()
        .find_map(|kind| stem.strip_prefix(prefix(kind)).map(|rest| (kind, rest)))?;
    let mut parts = stamp.split('-');
    let (date, time) = (parts.next()?, parts.next()?);
    let sequence = match parts.next() {
        None => 0,
        Some(text) if text.len() <= 2 && !text.starts_with('0') => number(text)? as u32,
        Some(_) => return None,
    };
    if parts.next().is_some() || date.len() != 8 || time.len() != 6
        || !date.bytes().chain(time.bytes()).all(|b| b.is_ascii_digit()) {
        return None;
    }
    let (year, month, day) = (number(&date[..4])?, number(&date[4..6])?, number(&date[6..])?);
    let (hour, minute, second) = (number(&time[..2])?, number(&time[2..4])?, number(&time[4..])?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let seconds = days_from_civil(year, month, day)? * 86_400 + hour * 3600 + minute * 60 + second;
    // A date such as February 30 does not survive the round trip.
    (file_name(kind, seconds, sequence) == name).then_some((kind, seconds, sequence))
}

fn entry(dir: &Path, name: &str) -> Option<(BackupEntry, u32)> {
    let (kind, seconds, sequence) = parse_name(name)?;
    let metadata = std::fs::metadata(dir.join(name)).ok().filter(|m| m.is_file())?;
    Some((BackupEntry { name: name.to_owned(), kind, created_at: seconds * 1000, size: metadata.len() }, sequence))
}

fn sorted_entries(dir: &Path) -> Result<Vec<(BackupEntry, u32)>> {
    let mut entries = Vec::new();
    let listing = match std::fs::read_dir(dir) {
        Ok(listing) => listing,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(entries),
        Err(error) => return Err(error.into()),
    };
    for file in listing {
        if let Some(name) = file?.file_name().to_str() {
            entries.extend(entry(dir, name));
        }
    }
    entries.sort_by(|(a, a_seq), (b, b_seq)| (b.created_at, b_seq).cmp(&(a.created_at, a_seq)));
    Ok(entries)
}

/// Every generation in the folder, newest first. A missing folder has none.
pub fn list_backups(dir: &Path) -> Result<Vec<BackupEntry>> {
    Ok(sorted_entries(dir)?.into_iter().map(|(entry, _)| entry).collect())
}

/// Remove the oldest generations of one kind beyond the limit. A file that
/// cannot be removed now is left for the next attempt.
fn prune(dir: &Path, kind: BackupKind, keep: usize) -> Result<()> {
    for (entry, _) in sorted_entries(dir)?.into_iter().filter(|(e, _)| e.kind == kind).skip(keep) {
        let _ = std::fs::remove_file(dir.join(entry.name));
    }
    Ok(())
}

/// Copy a whole database in one step: the destination changes completely or not at all.
fn copy_database(from: &Connection, to: &mut Connection) -> Result<()> {
    match Backup::new(from, to)?.step(-1)? {
        StepResult::Done => Ok(()),
        _ => Err(StoreError::Invalid("データベースが使用中のためコピーできませんでした。しばらくしてから再度お試しください。")),
    }
}

/// Load, check and migrate a backup in memory. The live data is not touched.
fn load_backup(path: &Path) -> Result<Connection> {
    let source = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    let mut staging = Connection::open_in_memory()?;
    copy_database(&source, &mut staging)
        .map_err(|_| StoreError::Invalid("バックアップを SQLite データベースとして読み取れません。"))?;
    drop(source);
    let check: String = staging.query_row("PRAGMA quick_check", [], |row| row.get(0))?;
    let version: i64 = staging.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let tables: i64 = staging.query_row(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name IN ('items', 'folders')", [], |row| row.get(0),
    )?;
    if check != "ok" {
        return Err(StoreError::Invalid("バックアップが破損しています。"));
    }
    if version < 1 || tables != 2 {
        return Err(StoreError::Invalid("Toberune のバックアップではありません。"));
    }
    migrate(&mut staging)?;
    Ok(staging)
}

impl Store {
    fn write_backup(&self, dir: &Path, kind: BackupKind, now: SystemTime) -> Result<BackupEntry> {
        std::fs::create_dir_all(dir)?;
        let seconds = now.duration_since(UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_secs());
        let name = (0..100).map(|sequence| file_name(kind, seconds, sequence))
            .find(|name| !dir.join(name).exists())
            .ok_or(StoreError::Invalid("同じ時刻のバックアップが多すぎます。"))?;
        let partial = dir.join(format!("{name}.partial"));
        let _ = std::fs::remove_file(&partial);
        let written = (|| -> Result<()> {
            let mut copy = Connection::open(&partial)?;
            copy_database(&self.conn, &mut copy)?;
            // The copy is one self-contained file, without -wal or -shm beside it.
            copy.pragma_update(None, "journal_mode", "DELETE")?;
            drop(copy);
            std::fs::rename(&partial, dir.join(&name))?;
            Ok(())
        })();
        if let Err(error) = written {
            let _ = std::fs::remove_file(&partial);
            return Err(error);
        }
        entry(dir, &name).map(|(entry, _)| entry)
            .ok_or(StoreError::Invalid("作成したバックアップを確認できません。"))
    }

    /// Save a new generation and remove those beyond [`BACKUP_GENERATIONS`].
    pub fn create_backup(&self, dir: &Path, now: SystemTime) -> Result<BackupEntry> {
        let entry = self.write_backup(dir, BackupKind::Backup, now)?;
        prune(dir, BackupKind::Backup, BACKUP_GENERATIONS)?;
        Ok(entry)
    }

    /// Replace the live data with a generation from the folder. The data in
    /// use is saved first as a "before restore" generation, which is returned
    /// and can itself be restored. Any failure leaves the live data unchanged.
    pub fn restore_backup(&mut self, dir: &Path, name: &str, now: SystemTime) -> Result<BackupEntry> {
        if parse_name(name).is_none() {
            return Err(StoreError::Invalid("バックアップの名前が正しくありません。"));
        }
        let path = dir.join(name);
        if !path.is_file() {
            return Err(StoreError::Invalid("バックアップが見つかりません。"));
        }
        let staging = load_backup(&path)?;
        let safety = self.write_backup(dir, BackupKind::BeforeRestore, now)?;
        copy_database(&staging, &mut self.conn)?;
        prune(dir, BackupKind::BeforeRestore, RESTORE_GENERATIONS)?;
        Ok(safety)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_encode_utc_time_and_refuse_anything_else() {
        let name = file_name(BackupKind::Backup, 1_797_649_445, 0);
        assert_eq!(name, "toberune-20261219-030405.sqlite3");
        assert_eq!(parse_name(&name), Some((BackupKind::Backup, 1_797_649_445, 0)));
        let second = file_name(BackupKind::BeforeRestore, 1_797_649_445, 2);
        assert_eq!(second, "before-restore-20261219-030405-2.sqlite3");
        assert_eq!(parse_name(&second), Some((BackupKind::BeforeRestore, 1_797_649_445, 2)));
        for bad in [
            "toberune-20260230-000000.sqlite3", "toberune-20261219-240000.sqlite3", "toberune-20261219-030405-0.sqlite3",
            "toberune-20261219-030405-100.sqlite3", "../toberune-20261219-030405.sqlite3", "toberune-20261219-030405.sqlite3.partial",
            "toberune-2026121-030405.sqlite3", "other-20261219-030405.sqlite3", "toberune-+0261219-030405.sqlite3",
            "toberune-ああ12-030405.sqlite3",
        ] {
            assert_eq!(parse_name(bad), None, "{bad}");
        }
    }
}
