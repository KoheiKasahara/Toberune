//! Platform-independent launcher entities and input rules.

mod target;
pub use target::classify_target;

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
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub position: i64,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    #[default]
    All,
    Folder,
    Favorites,
    Pinned,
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
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ListQuery {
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

/// The query and the stored fields use the same Unicode width and case rules.
pub fn fold(text: &str) -> String {
    text.nfkc().flat_map(char::to_lowercase).collect()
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
        if target.is_empty() || target.chars().any(char::is_control) {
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
        let fields = [&self.name, &self.target, &self.memo];
        let fields: Vec<_> = fields.into_iter().chain(&self.tags).chain(&self.aliases)
            .map(String::as_str).collect();
        fold(&fields.join("\u{1f}"))
    }
}
