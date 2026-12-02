use crate::{ItemInput, ItemKind, ValidationError};

/// Classify text without opening a target. Only an OS adapter can positively
/// identify a directory with no trailing separator.
pub fn classify_target(target: &str, is_directory: bool) -> ItemKind {
    let target = target.trim();
    let lower = target.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") {
        return ItemKind::Web;
    }
    if lower.starts_with(r"\\?\unc\") || (lower.starts_with(r"\\") && !lower.starts_with(r"\\?\")) {
        return ItemKind::Unc;
    }
    if let Some((scheme, _)) = target.split_once(':') {
        let mut bytes = scheme.bytes();
        // A single letter followed by ':' is a Windows drive, including a
        // drive-relative path such as D:notes.txt.
        if scheme.len() > 1
            && bytes.next().is_some_and(|ch| ch.is_ascii_alphabetic())
            && bytes.all(|ch| ch.is_ascii_alphanumeric() || b".+-".contains(&ch))
        {
            return ItemKind::Uri;
        }
    }
    if is_directory || target.ends_with(['/', '\\']) {
        return ItemKind::Folder;
    }
    let file = lower.rsplit(['/', '\\']).next().unwrap_or_default();
    match file.rsplit_once('.').map(|(_, ext)| ext) {
        Some("exe" | "com") => ItemKind::App,
        Some("lnk" | "url") => ItemKind::Shortcut,
        Some("bat" | "cmd" | "ps1" | "psm1" | "vbs" | "vbe" | "js" | "jse" | "wsf" | "wsh" | "py" | "sh") => ItemKind::Script,
        _ => ItemKind::File,
    }
}

impl ItemInput {
    pub fn from_target(target: &str, is_directory: bool, folder_id: Option<String>) -> Result<Self, ValidationError> {
        let target = target.trim();
        let kind = classify_target(target, is_directory);
        let name = match kind {
            ItemKind::Web | ItemKind::Uri => target,
            _ => target.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next()
                .filter(|s| !s.is_empty()).unwrap_or(target),
        };
        Self {
            name: name.to_owned(),
            target: target.to_owned(),
            kind,
            folder_id,
            memo: String::new(),
            tags: Vec::new(),
            aliases: Vec::new(),
            favorite: false,
            pinned: false,
            args: Vec::new(),
        }.cleaned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_and_uri_classification_needs_no_host_filesystem() {
        for (target, kind) in [
            ("HTTPS://example.test/資料.ps1", ItemKind::Web),
            (r"C:\資料\報告書.PDF", ItemKind::File),
            (r"C:\資料\", ItemKind::Folder),
            (r"\\?\D:\深い\階層\app.EXE", ItemKind::App),
            (r"\\server\資料", ItemKind::Unc),
            (r"\\?\UNC\server\share", ItemKind::Unc),
            ("guide.URL", ItemKind::Shortcut),
            ("app.LNK", ItemKind::Shortcut),
            ("run.CMD", ItemKind::Script),
            ("D:guide.txt", ItemKind::File),
            ("ms-settings:display", ItemKind::Uri),
        ] {
            assert_eq!(classify_target(target, false), kind, "{target}");
        }
        assert_eq!(classify_target(r"C:\資料.2026", true), ItemKind::Folder);
        let draft = ItemInput::from_target(r"C:\資料\計画書.pdf", false, None).unwrap();
        assert_eq!(draft.name, "計画書.pdf");
        assert!(ItemInput::from_target(" \r\n ", false, None).is_err());
    }

    #[test]
    fn labels_and_search_share_unicode_normalization() {
        let mut draft = ItemInput::from_target("local.txt", false, None).unwrap();
        draft.name = "  開発ＮＯＴＥ  ".into();
        draft.tags = vec![" Ｗｅｂ ".into(), "web".into(), "".into(), "資料".into()];
        draft.aliases = vec!["ﾄﾍﾞﾙﾈ".into()];
        let clean = draft.cleaned().unwrap();
        assert_eq!(clean.name, "開発ＮＯＴＥ");
        assert_eq!(clean.tags, ["Ｗｅｂ", "資料"]);
        assert!(clean.search_text().contains("開発note"));
        assert!(clean.search_text().contains("トベルネ"));
        draft.target = "bad\0target".into();
        assert!(draft.cleaned().is_err());
    }
}
