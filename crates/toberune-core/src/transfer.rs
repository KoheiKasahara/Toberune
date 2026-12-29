//! Import plans and the versioned export format. Reading a file into a plan
//! never touches the network, the file system or a shell: callers pass the
//! bytes in, and only a validated plan reaches the database.

use crate::{clean_name, ItemInput, ItemKind, ValidationError};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const EXPORT_FORMAT: &str = "toberune-export";
pub const EXPORT_VERSION: u32 = 1;
/// The largest import file read into memory.
pub const MAX_IMPORT_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_IMPORT_ITEMS: usize = 100_000;
pub const MAX_IMPORT_FOLDERS: usize = 10_000;
/// The deepest folder nesting an import may create, counting its top level as 1.
pub const MAX_FOLDER_DEPTH: usize = 32;

/// What an import does with a link whose target is already registered.
#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DuplicatePolicy {
    /// Leave out a target that is registered, or that appeared earlier in the same file.
    #[default]
    Skip,
    /// Register every entry, including repeated targets.
    Add,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlannedFolder {
    pub parent: Option<usize>,
    pub name: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PlannedItem {
    pub folder: Option<usize>,
    /// Cleaned. Its folder_id is ignored; `folder` places the item.
    pub input: ItemInput,
}

/// Folders precede their children and keep the source order among siblings.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ImportPlan {
    pub folders: Vec<PlannedFolder>,
    pub items: Vec<PlannedItem>,
    /// Entries left out while reading, such as javascript: or file: links.
    pub skipped: usize,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub folders: usize,
    pub added: usize,
    pub duplicates: usize,
    pub skipped: usize,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BackupKind {
    /// A generation saved by the user.
    Backup,
    /// The data in use, saved automatically just before a restore replaced it.
    BeforeRestore,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    /// The file name inside the backup folder. A restore accepts only this name.
    pub name: String,
    pub kind: BackupKind,
    /// UTC milliseconds since the Unix epoch, read from the file name.
    pub created_at: u64,
    pub size: u64,
}

/// The two fields read before the strict parse, so that a newer file reports
/// its version instead of an unknown field.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct ExportHeader {
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub version: Option<u64>,
}

impl ExportHeader {
    pub fn check(&self) -> Result<(), ValidationError> {
        if self.format.as_deref() != Some(EXPORT_FORMAT) {
            return Err(ValidationError("Toberune の書き出しファイルではありません。"));
        }
        if self.version != Some(u64::from(EXPORT_VERSION)) {
            return Err(ValidationError("このファイルの形式バージョンには対応していません。新しい Toberune で書き出されたファイルの可能性があります。"));
        }
        Ok(())
    }
}

/// The JSON written by an export. IDs are references inside the file only:
/// an import creates new folders and items.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportFile {
    pub format: String,
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exported_at: Option<String>,
    pub folders: Vec<ExportFolder>,
    pub items: Vec<ExportItem>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportFolder {
    pub id: String,
    #[serde(default)]
    pub parent_id: Option<String>,
    pub name: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportItem {
    pub name: String,
    pub target: String,
    pub kind: ItemKind,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub memo: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub favorite: bool,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub args: Vec<String>,
}

impl ExportItem {
    pub fn from_input(input: &ItemInput) -> Self {
        Self {
            name: input.name.clone(),
            target: input.target.clone(),
            kind: input.kind,
            folder_id: input.folder_id.clone(),
            memo: input.memo.clone(),
            tags: input.tags.clone(),
            aliases: input.aliases.clone(),
            favorite: input.favorite,
            pinned: input.pinned,
            args: input.args.clone(),
        }
    }

    fn into_input(self) -> ItemInput {
        ItemInput {
            name: self.name,
            target: self.target,
            kind: self.kind,
            folder_id: None,
            memo: self.memo,
            tags: self.tags,
            aliases: self.aliases,
            favorite: self.favorite,
            pinned: self.pinned,
            args: self.args,
        }
    }
}

const TOO_MANY: ValidationError = ValidationError("取り込める件数の上限（フォルダー 10,000、リンク 100,000）を超えています。");
const TOO_DEEP: ValidationError = ValidationError("フォルダーの階層が深すぎるか、親子関係が循環しています（上限 32 階層）。");

/// The depth of every folder (a top-level folder is 1), or an error for a
/// cycle or a chain deeper than the limit. Each walk is bounded by the limit.
pub(crate) fn folder_depths(parents: &[Option<usize>]) -> Result<Vec<usize>, ValidationError> {
    let mut depth = vec![0usize; parents.len()];
    let mut path = Vec::new();
    for start in 0..parents.len() {
        path.clear();
        let mut cursor = Some(start);
        let base = loop {
            match cursor {
                None => break 0,
                Some(index) if depth[index] > 0 => break depth[index],
                Some(index) => {
                    if path.len() >= MAX_FOLDER_DEPTH {
                        return Err(TOO_DEEP);
                    }
                    path.push(index);
                    cursor = parents[index];
                }
            }
        };
        for (offset, &index) in path.iter().rev().enumerate() {
            depth[index] = base + offset + 1;
            if depth[index] > MAX_FOLDER_DEPTH {
                return Err(TOO_DEEP);
            }
        }
    }
    Ok(depth)
}

impl ExportFile {
    /// Check the version, the counts, every reference and every item before any write.
    pub fn into_plan(self) -> Result<ImportPlan, ValidationError> {
        if self.format != EXPORT_FORMAT {
            return Err(ValidationError("Toberune の書き出しファイルではありません。"));
        }
        if self.version != EXPORT_VERSION {
            return Err(ValidationError("このファイルの形式バージョンには対応していません。"));
        }
        if self.folders.len() > MAX_IMPORT_FOLDERS || self.items.len() > MAX_IMPORT_ITEMS {
            return Err(TOO_MANY);
        }
        let mut by_id = HashMap::with_capacity(self.folders.len());
        for (index, folder) in self.folders.iter().enumerate() {
            if folder.id.is_empty() || by_id.insert(folder.id.as_str(), index).is_some() {
                return Err(ValidationError("フォルダーの ID が空か重複しています。"));
            }
        }
        let lookup = |id: &Option<String>| -> Result<Option<usize>, ValidationError> {
            id.as_deref().map(|id| by_id.get(id).copied()
                .ok_or(ValidationError("存在しないフォルダーを参照しています。"))).transpose()
        };
        let parents = self.folders.iter().map(|folder| lookup(&folder.parent_id)).collect::<Result<Vec<_>, _>>()?;
        let depth = folder_depths(&parents)?;
        // A stable sort by depth puts parents first and keeps sibling order.
        let mut order: Vec<usize> = (0..self.folders.len()).collect();
        order.sort_by_key(|&index| depth[index]);
        let mut placed = vec![0usize; order.len()];
        for (new, &old) in order.iter().enumerate() {
            placed[old] = new;
        }
        let mut folders = Vec::with_capacity(order.len());
        for &old in &order {
            folders.push(PlannedFolder {
                parent: parents[old].map(|parent| placed[parent]),
                name: clean_name(&self.folders[old].name)?,
            });
        }
        let mut items = Vec::with_capacity(self.items.len());
        for item in self.items {
            let folder = lookup(&item.folder_id)?.map(|old| placed[old]);
            items.push(PlannedItem { folder, input: item.into_input().cleaned()? });
        }
        Ok(ImportPlan { folders, items, skipped: 0 })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(id: &str, parent: Option<&str>) -> ExportFolder {
        ExportFolder { id: id.into(), parent_id: parent.map(str::to_owned), name: format!("名前{id}") }
    }

    fn item(folder: Option<&str>) -> ExportItem {
        ExportItem::from_input(&ItemInput {
            name: " 資料 ".into(),
            target: "https://example.test/".into(),
            kind: ItemKind::Web,
            folder_id: folder.map(str::to_owned),
            memo: String::new(),
            tags: vec!["a".into(), "A".into()],
            aliases: Vec::new(),
            favorite: true,
            pinned: false,
            args: Vec::new(),
        })
    }

    fn file(folders: Vec<ExportFolder>, items: Vec<ExportItem>) -> ExportFile {
        ExportFile { format: EXPORT_FORMAT.into(), version: EXPORT_VERSION, exported_at: None, folders, items }
    }

    #[test]
    fn plans_put_parents_first_and_keep_sibling_order() {
        // The child is listed before its parent, and two roots keep their order.
        let plan = file(
            vec![folder("c", Some("p")), folder("p", None), folder("q", None)],
            vec![item(Some("c")), item(None)],
        ).into_plan().unwrap();
        let names: Vec<_> = plan.folders.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["名前p", "名前q", "名前c"]);
        assert_eq!(plan.folders[2].parent, Some(0));
        assert_eq!(plan.items[0].folder, Some(2));
        assert_eq!(plan.items[0].input.name, "資料");
        assert_eq!(plan.items[0].input.tags, ["a"]);
        assert!(plan.items[0].input.favorite);
        assert_eq!(plan.items[1].folder, None);
    }

    #[test]
    fn invalid_references_versions_cycles_and_depth_are_rejected() {
        let mut wrong = file(Vec::new(), Vec::new());
        wrong.version = 2;
        assert!(wrong.into_plan().is_err());
        let mut wrong = file(Vec::new(), Vec::new());
        wrong.format = "other".into();
        assert!(wrong.into_plan().is_err());
        assert!(file(vec![folder("a", None), folder("a", None)], Vec::new()).into_plan().is_err());
        assert!(file(vec![folder("a", Some("missing"))], Vec::new()).into_plan().is_err());
        assert!(file(Vec::new(), vec![item(Some("missing"))]).into_plan().is_err());
        assert!(file(vec![folder("a", Some("b")), folder("b", Some("a"))], Vec::new()).into_plan().is_err());
        assert!(file(vec![folder("a", Some("a"))], Vec::new()).into_plan().is_err());
        let mut bad = item(None);
        bad.target = "bad\ntarget".into();
        assert!(file(Vec::new(), vec![bad]).into_plan().is_err());
        let chain = |length: usize| (0..length)
            .map(|i| folder(&i.to_string(), i.checked_sub(1).map(|p| p.to_string()).as_deref())).collect::<Vec<_>>();
        assert_eq!(file(chain(MAX_FOLDER_DEPTH), Vec::new()).into_plan().unwrap().folders.len(), MAX_FOLDER_DEPTH);
        assert!(file(chain(MAX_FOLDER_DEPTH + 1), Vec::new()).into_plan().is_err());
        let many = (0..=MAX_IMPORT_FOLDERS).map(|i| folder(&i.to_string(), None)).collect();
        assert!(file(many, Vec::new()).into_plan().is_err());
    }
}
