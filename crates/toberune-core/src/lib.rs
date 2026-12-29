//! Platform-independent launcher entities and input rules.

pub mod bookmarks;
mod target;
pub mod template;
pub mod transfer;
pub use bookmarks::parse_bookmarks;
pub use target::classify_target;
pub use template::{encode_uri_component, expand_template, extract_placeholders, has_placeholders};
pub use transfer::{BackupEntry, BackupKind, DuplicatePolicy, ExportFile, ImportPlan, ImportReport};

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fmt;
use unicode_normalization::UnicodeNormalization;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ItemKind {
    Web,
    File,
    Folder,
    App,
    Shortcut,
    Script,
    Unc,
    Uri,
    Snippet,
}

impl ItemKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Web => "web",
            Self::File => "file",
            Self::Folder => "folder",
            Self::App => "app",
            Self::Shortcut => "shortcut",
            Self::Script => "script",
            Self::Unc => "unc",
            Self::Uri => "uri",
            Self::Snippet => "snippet",
        }
    }

    pub fn from_str(value: &str) -> Option<Self> {
        match value {
            "web" => Some(Self::Web),
            "file" => Some(Self::File),
            "folder" => Some(Self::Folder),
            "app" => Some(Self::App),
            "shortcut" => Some(Self::Shortcut),
            "script" => Some(Self::Script),
            "unc" => Some(Self::Unc),
            "uri" => Some(Self::Uri),
            "snippet" => Some(Self::Snippet),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemInput {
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

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    #[serde(flatten)]
    pub input: ItemInput,
    pub position: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub position: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub position: i64,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SmartCriteria {
    pub text: String,
    pub kind: Option<ItemKind>,
    pub tag: Option<String>,
    pub favorite_only: bool,
    pub pinned_only: bool,
    pub unlaunched_only: bool,
    pub min_launches: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartFolder {
    pub id: String,
    pub name: String,
    pub criteria: SmartCriteria,
    pub position: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchGroupEntry {
    pub item_id: String,
    #[serde(default)]
    pub delay_ms: u32,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchGroup {
    pub id: String,
    pub name: String,
    pub entries: Vec<LaunchGroupEntry>,
    pub position: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub target: String,
    pub items: Vec<Item>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaintenanceReport {
    pub missing_items: Vec<Item>,
    pub duplicate_groups: Vec<DuplicateGroup>,
    pub checked_local_count: usize,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathReplacePreview {
    pub item_id: String,
    pub name: String,
    pub before: String,
    pub after: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KindCount {
    pub kind: ItemKind,
    pub count: u64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RankedItem {
    pub id: String,
    pub name: String,
    pub kind: ItemKind,
    pub count: u64,
    pub last_launched_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyticsSummary {
    pub total_items: u64,
    pub total_launches: u64,
    pub unlaunched_count: u64,
    pub by_kind: Vec<KindCount>,
    pub top_items: Vec<RankedItem>,
    pub by_hour: Vec<u64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotEntry {
    pub name: String,
    pub target: String,
    pub kind: ItemKind,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    #[default]
    All,
    Folder,
    Favorites,
    Pinned,
    /// Items with a retained launch, the most recently launched first.
    Recent,
    /// Items with a retained launch, the most often launched first.
    Frequent,
    /// Soft-deleted items awaiting restoration or permanent deletion.
    Trash,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SortKey {
    #[default]
    Manual,
    Name,
    Kind,
    Target,
    Tags,
    /// Recently launched items first, then the manual order. Always newest first.
    Recent,
    /// Often launched items first, then the manual order. Always most first.
    Frequent,
    /// Quick-search ranking by name and alias matches. Not a saved list order.
    Relevance,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ListQuery {
    pub tag: Option<String>,
    pub exact_target: Option<String>,
    pub workspace_id: Option<String>,
    pub scope: Scope,
    pub folder_id: Option<String>,
    pub text: String,
    pub kind: Option<ItemKind>,
    pub sort: SortKey,
    pub descending: bool,
    pub offset: u32,
    pub limit: u32,
}

impl Default for ListQuery {
    fn default() -> Self {
        Self {
            tag: None,
            exact_target: None,
            workspace_id: None,
            scope: Scope::All,
            folder_id: None,
            text: String::new(),
            kind: None,
            sort: SortKey::Manual,
            descending: false,
            offset: 0,
            limit: 100,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemPage {
    pub items: Vec<Item>,
    pub total: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ValidationError(pub &'static str);

impl fmt::Display for ValidationError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.0)
    }
}

impl std::error::Error for ValidationError {}

/// The query and the stored fields use the same Unicode width, case and kana rules.
/// Hiragana folds to katakana, so either spelling finds the other.
pub fn fold(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    text.nfkc().flat_map(char::to_lowercase).map(katakana).collect()
}

/// Join already-folded field keys into the combined search text without
/// repeating Unicode normalization.
pub fn join_search_keys(
    name_key: &str,
    target_key: &str,
    memo_key: &str,
    tags_key: &str,
    aliases_key: &str,
) -> String {
    let mut len = name_key.len() + 1 + target_key.len() + 1 + memo_key.len();
    if !tags_key.is_empty() {
        len += 1 + tags_key.len();
    }
    if !aliases_key.is_empty() {
        len += 1 + aliases_key.len();
    }
    let mut out = String::with_capacity(len);
    out.push_str(name_key);
    out.push('\u{1f}');
    out.push_str(target_key);
    out.push('\u{1f}');
    out.push_str(memo_key);
    if !tags_key.is_empty() {
        out.push('\u{1f}');
        out.push_str(tags_key);
    }
    if !aliases_key.is_empty() {
        out.push('\u{1f}');
        out.push_str(aliases_key);
    }
    out
}

/// Every searchable field, folded and joined by the unit separator.
pub fn search_text(name: &str, target: &str, memo: &str, tags: &[String], aliases: &[String]) -> String {
    let name_key = fold(name);
    let target_key = fold(target);
    let memo_key = fold(memo);
    let tags_key = if tags.is_empty() { String::new() } else { fold(&tags.join("\u{1f}")) };
    let aliases_key = if aliases.is_empty() { String::new() } else { fold(&aliases.join("\u{1f}")) };
    join_search_keys(&name_key, &target_key, &memo_key, &tags_key, &aliases_key)
}

fn katakana(letter: char) -> char {
    match letter {
        '\u{3041}'..='\u{3096}' | '\u{309d}' | '\u{309e}' => char::from_u32(letter as u32 + 0x60).unwrap_or(letter),
        _ => letter,
    }
}

pub fn clean_name(value: &str) -> Result<String, ValidationError> {
    let name = value.trim();
    if name.is_empty() || name.chars().any(char::is_control) {
        return Err(ValidationError("名前を入力してください。制御文字は使用できません。"));
    }
    Ok(name.to_owned())
}

fn clean_labels(values: &[String]) -> Result<Vec<String>, ValidationError> {
    let mut labels = Vec::new();
    let mut seen = HashSet::new();
    for label in values.iter().map(|label| label.trim()).filter(|s| !s.is_empty()) {
        if label.chars().any(char::is_control) {
            return Err(ValidationError("タグと別名に制御文字は使用できません。"));
        }
        if seen.insert(fold(label)) {
            labels.push(label.to_owned());
        }
    }
    Ok(labels)
}

impl ItemInput {
    pub fn cleaned(&self) -> Result<Self, ValidationError> {
        let target = self.target.trim();
        let invalid_target = if self.kind == ItemKind::Snippet {
            target.is_empty() || target.contains('\0')
        } else {
            target.is_empty() || target.chars().any(char::is_control)
        };
        if invalid_target {
            return Err(ValidationError("対象を入力してください。制御文字は使用できません。"));
        }
        if self.memo.contains('\0') {
            return Err(ValidationError("メモに NUL 文字は使用できません。"));
        }
        if self.args.iter().any(|arg| arg.contains('\0')) {
            return Err(ValidationError("起動引数に NUL 文字は使用できません。"));
        }
        Ok(Self {
            name: clean_name(&self.name)?,
            target: target.to_owned(),
            kind: self.kind,
            folder_id: self.folder_id.clone(),
            memo: self.memo.clone(),
            tags: clean_labels(&self.tags)?,
            aliases: clean_labels(&self.aliases)?,
            favorite: self.favorite,
            pinned: self.pinned,
            args: self.args.clone(),
        })
    }

    pub fn search_text(&self) -> String {
        search_text(&self.name, &self.target, &self.memo, &self.tags, &self.aliases)
    }

    /// Aliases joined by the unit separator, folded for prefix and exact matches.
    pub fn aliases_key(&self) -> String {
        fold(&self.aliases.join("\u{1f}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folding_matches_width_case_and_kana() {
        assert_eq!(fold("ぎじろく"), fold("ギジロク"));
        assert_eq!(fold("ｷﾞｼﾞﾛｸ"), "ギジロク");
        assert_eq!(fold("ＧｉｔＨｕｂ"), "github");
        assert_eq!(fold("GitHub-123"), "github-123");
        assert_eq!(fold("ゝゞー"), "ヽヾー");
        assert_eq!(fold("漢字"), "漢字");
    }

    #[test]
    fn item_kind_round_trips_and_search_keys_match() {
        for kind in [
            ItemKind::Web, ItemKind::File, ItemKind::Folder, ItemKind::App,
            ItemKind::Shortcut, ItemKind::Script, ItemKind::Unc, ItemKind::Uri, ItemKind::Snippet,
        ] {
            assert_eq!(ItemKind::from_str(kind.as_str()), Some(kind));
        }
        assert_eq!(ItemKind::from_str("unknown"), None);
        let tags = vec!["開発".to_owned(), "API".to_owned()];
        let aliases = vec!["ぎじろく".to_owned()];
        let joined = join_search_keys(
            &fold("設計書"),
            &fold("https://Example.COM/Doc"),
            &fold("メモ"),
            &fold(&tags.join("\u{1f}")),
            &fold(&aliases.join("\u{1f}")),
        );
        assert_eq!(joined, search_text("設計書", "https://Example.COM/Doc", "メモ", &tags, &aliases));
        assert_eq!(
            join_search_keys(&fold("A"), &fold("B"), "", "", ""),
            search_text("A", "B", "", &[], &[]),
        );
    }
}
