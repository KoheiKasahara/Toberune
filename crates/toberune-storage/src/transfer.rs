//! Export to the versioned JSON format and import a validated plan in one transaction.

use crate::items::{check_ids, next_position, write_item};
use crate::query::{item_by_id, read_item, COLUMNS};
use crate::{Folder, Item, Result, Store, StoreError};
use rusqlite::{params, TransactionBehavior};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::Path;
use toberune_core::transfer::{
    DuplicatePolicy, ExportFile, ExportFolder, ExportHeader, ExportItem, ImportPlan, ImportReport,
    EXPORT_FORMAT, EXPORT_VERSION, MAX_IMPORT_BYTES,
};
use toberune_core::clean_name;

const TOO_LARGE: StoreError = StoreError::Invalid("ファイルが大きすぎます（上限 32 MiB）。");

/// Read at most the import limit, without trusting the reported file size.
pub fn read_import_file(path: &Path) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    std::fs::File::open(path)?.take(MAX_IMPORT_BYTES as u64 + 1).read_to_end(&mut data)?;
    if data.len() > MAX_IMPORT_BYTES {
        return Err(TOO_LARGE);
    }
    Ok(data)
}

/// A Toberune export, checked completely before anything is written.
pub fn parse_export(bytes: &[u8]) -> Result<ImportPlan> {
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err(TOO_LARGE);
    }
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let header: ExportHeader = serde_json::from_slice(bytes)
        .map_err(|_| StoreError::Invalid("JSON として読み取れないか、Toberune の書き出しファイルではありません。"))?;
    header.check()?;
    let file: ExportFile = serde_json::from_slice(bytes)
        .map_err(|_| StoreError::Invalid("書き出しファイルの項目に不明な値か不正な値があります。"))?;
    Ok(file.into_plan()?)
}

/// Write beside the destination first, so a failure never leaves half a file
/// in place of an earlier export.
pub fn write_export(path: &Path, file: &ExportFile) -> Result<()> {
    let data = serde_json::to_vec_pretty(file)?;
    let mut partial = path.as_os_str().to_owned();
    partial.push(".partial");
    let partial = std::path::PathBuf::from(partial);
    let written = (|| {
        let mut out = std::fs::File::create(&partial)?;
        out.write_all(&data)?;
        out.write_all(b"\n")?;
        out.sync_all()?;
        drop(out);
        std::fs::rename(&partial, path)
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    Ok(written?)
}

fn civil_from_days(days: u64) -> (u64, u64, u64) {
    // Howard Hinnant's algorithm for the proleptic Gregorian calendar.
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + u64::from(month <= 2);
    (year, month, day)
}

pub(crate) fn days_from_civil(year: u64, month: u64, day: u64) -> Option<u64> {
    let year = year.checked_sub(u64::from(month <= 2))?;
    let era = year / 400;
    let yoe = year - era * 400;
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day.checked_sub(1)?;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    (era * 146_097 + doe).checked_sub(719_468)
}

/// (year, month, day, hour, minute, second) in UTC.
pub(crate) fn utc_parts(unix_seconds: u64) -> [u64; 6] {
    let (year, month, day) = civil_from_days(unix_seconds / 86_400);
    let time = unix_seconds % 86_400;
    [year, month, day, time / 3600, time / 60 % 60, time % 60]
}

/// RFC 3339 in UTC, such as 2026-12-19T03:04:05Z.
pub fn utc_text(unix_seconds: u64) -> String {
    let [year, month, day, hour, minute, second] = utc_parts(unix_seconds);
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

impl Store {
    /// Everything, or the listed items with only the folders above them. Both
    /// keep the manual order, so an import reproduces the same sequence.
    pub fn export(&self, ids: Option<&[String]>) -> Result<ExportFile> {
        let tx = self.conn.unchecked_transaction()?;
        let items: Vec<Item> = match ids {
            None => tx.prepare(&format!("SELECT {COLUMNS} FROM items ORDER BY position, id"))?
                .query_map([], read_item)?.collect::<rusqlite::Result<_>>()?,
            Some(ids) => {
                if ids.is_empty() {
                    return Err(StoreError::Invalid("書き出す項目を選んでください。"));
                }
                check_ids(ids)?;
                let mut items = ids.iter().map(|id| item_by_id(&tx, id)).collect::<Result<Vec<_>>>()?;
                items.sort_by(|a, b| (a.position, &a.id).cmp(&(b.position, &b.id)));
                items
            }
        };
        let mut folders: Vec<Folder> = self.folders()?;
        if ids.is_some() {
            let parents: HashMap<&str, Option<&str>> = folders.iter()
                .map(|f| (f.id.as_str(), f.parent_id.as_deref())).collect();
            let mut needed = HashSet::new();
            for item in &items {
                let mut cursor = item.input.folder_id.as_deref();
                while let Some(id) = cursor {
                    if !needed.insert(id.to_owned()) {
                        break;
                    }
                    cursor = parents.get(id).copied().flatten();
                }
            }
            folders.retain(|folder| needed.contains(&folder.id));
        }
        tx.commit()?;
        Ok(ExportFile {
            format: EXPORT_FORMAT.into(),
            version: EXPORT_VERSION,
            exported_at: None,
            folders: folders.into_iter()
                .map(|f| ExportFolder { id: f.id, parent_id: f.parent_id, name: f.name }).collect(),
            items: items.iter().map(|item| ExportItem::from_input(&item.input)).collect(),
        })
    }

    /// Add a plan's folders and items after the existing ones, in one
    /// transaction. With a container name, the plan's top level goes into a new
    /// top-level folder. A failure leaves the database unchanged.
    ///
    /// When duplicates are skipped, a folder is created only if it will hold a
    /// new item somewhere below it, or if it held no items in the source.
    pub fn import_plan(&mut self, plan: &ImportPlan, container: Option<&str>, policy: DuplicatePolicy) -> Result<ImportReport> {
        let container = container.map(clean_name).transpose()?;
        let count = plan.folders.len();
        if plan.folders.iter().enumerate().any(|(index, f)| f.parent.is_some_and(|parent| parent >= index))
            || plan.items.iter().any(|item| item.folder.is_some_and(|folder| folder >= count)) {
            return Err(StoreError::Invalid("取り込むフォルダーの順序が正しくありません。"));
        }
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut duplicates = 0;
        let mut kept = Vec::with_capacity(plan.items.len());
        if policy == DuplicatePolicy::Skip {
            let mut seen: HashSet<String> = tx.prepare("SELECT target FROM items")?
                .query_map([], |row| row.get(0))?.collect::<rusqlite::Result<_>>()?;
            for item in &plan.items {
                if seen.insert(item.input.target.clone()) { kept.push(item) } else { duplicates += 1 }
            }
        } else {
            kept.extend(plan.items.iter());
        }

        let mut create = vec![policy == DuplicatePolicy::Add; count];
        if policy == DuplicatePolicy::Skip {
            let mut source = vec![0usize; count];
            let mut new = vec![0usize; count];
            for item in &plan.items {
                if let Some(folder) = item.folder { source[folder] += 1 }
            }
            for item in &kept {
                if let Some(folder) = item.folder { new[folder] += 1 }
            }
            // Children follow their parents, so a reverse pass sums each subtree.
            for index in (0..count).rev() {
                if let Some(parent) = plan.folders[index].parent {
                    source[parent] += source[index];
                    new[parent] += new[index];
                }
            }
            for index in (0..count).rev() {
                create[index] |= new[index] > 0 || source[index] == 0;
                if let (true, Some(parent)) = (create[index], plan.folders[index].parent) {
                    create[parent] = true;
                }
            }
        }

        let mut position: i64 = tx.query_row("SELECT COALESCE(MAX(position), -1) + 1 FROM folders", [], |r| r.get(0))?;
        let mut folders_added = 0;
        let mut add_folder = |name: &str, parent: Option<&str>| -> Result<String> {
            let id = tx.prepare_cached("INSERT INTO folders(parent_id, name, position) VALUES (?, ?, ?) RETURNING id")?
                .query_row(params![parent, name, position], |row| row.get(0))?;
            position += 1;
            folders_added += 1;
            Ok(id)
        };
        let root = match container {
            Some(name) if !kept.is_empty() || create.contains(&true) => Some(add_folder(&name, None)?),
            _ => None,
        };
        let mut ids: Vec<Option<String>> = vec![None; count];
        for (index, folder) in plan.folders.iter().enumerate() {
            if create[index] {
                let parent = folder.parent.map_or(root.as_deref(), |parent| ids[parent].as_deref());
                let id = add_folder(&folder.name, parent)?;
                ids[index] = Some(id);
            }
        }
        let first = next_position(&tx)?;
        for (offset, item) in kept.iter().enumerate() {
            let mut input = item.input.clone();
            input.folder_id = item.folder.map_or(root.clone(), |folder| ids[folder].clone());
            write_item(&tx, None, &input, first + offset as i64)?;
        }
        tx.commit()?;
        Ok(ImportReport { folders: folders_added, added: kept.len(), duplicates, skipped: plan.skipped })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utc_dates_round_trip_through_civil_days() {
        assert_eq!(utc_text(0), "1970-01-01T00:00:00Z");
        assert_eq!(utc_text(951_868_799), "2000-02-29T23:59:59Z");
        assert_eq!(utc_text(1_797_649_445), "2026-12-19T03:04:05Z");
        for days in [0, 59, 60, 365, 11_016, 20_806, 2_932_896] {
            let (year, month, day) = civil_from_days(days);
            assert_eq!(days_from_civil(year, month, day), Some(days));
        }
    }
}
