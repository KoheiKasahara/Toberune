//! Launch policy is testable on every host. Only Windows touches the Shell.
use toberune_core::{classify_target, ItemKind};

#[cfg(windows)]
mod shell;
#[cfg(windows)]
pub use shell::{is_local_directory, launch, shell_icon, show_error};

#[derive(Debug, PartialEq, Eq)]
pub struct LaunchTarget {
    target: String,
    args: Vec<String>,
    executable: bool,
    pub confirmation_required: bool,
}

fn disk_path(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && matches!(bytes[2], b'\\' | b'/')
}

fn file_path(target: &str) -> bool {
    if let Some(tail) = target.strip_prefix(r"\\?\") {
        return disk_path(tail) || tail.get(..4).is_some_and(|s| s.eq_ignore_ascii_case("UNC\\"));
    }
    disk_path(target) || target.starts_with(r"\\") && !target.starts_with(r"\\.\")
}

/// Recompute the disposition from the target. Editable metadata can increase
/// the confirmation level but cannot turn an executable into an ordinary URL.
pub fn prepare_launch(target: &str, declared: ItemKind, args: &[String], directory: bool) -> Result<LaunchTarget, String> {
    let target = target.trim();
    if target.is_empty() || target.chars().any(char::is_control) || args.iter().any(|s| s.contains('\0')) {
        return Err("対象または引数が正しくありません。".into());
    }
    let kind = classify_target(target, directory);
    let extension = target.rsplit(['/', '\\']).next().unwrap_or_default().trim_end_matches(['.', ' '])
        .rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase()).unwrap_or_default();
    let executable = file_path(target) && !directory && matches!(extension.as_str(), "exe" | "com");
    if !args.is_empty() && !executable {
        return Err("起動引数は実行ファイル (.exe / .com) にのみ指定できます。".into());
    }
    let mut resolved = target.to_owned();
    let confirm = match kind {
        ItemKind::Web | ItemKind::Uri => {
            let uri = url::Url::parse(target).map_err(|_| "URL または URI の形式が正しくありません。")?;
            match uri.scheme() {
                "http" | "https" => {
                    if !uri.has_host() { return Err("URL のホスト名を確認してください。".into()); }
                    resolved = uri.to_string();
                    false
                }
                "javascript" | "vbscript" | "data" | "about" => return Err("この URI は起動できません。".into()),
                _ => true,
            }
        }
        _ => {
            if !file_path(target) { return Err("ファイルまたはフォルダーには絶対パスを指定してください。".into()); }
            let ordinary = matches!(extension.as_str(), "txt" | "pdf" | "csv" | "md" | "rtf" | "docx" | "xlsx" |
                "pptx" | "png" | "jpg" | "jpeg" | "gif" | "bmp" | "webp" | "mp3" | "wav" | "mp4");
            kind == ItemKind::Unc || !directory && !ordinary
        }
    };
    Ok(LaunchTarget { target: resolved, args: args.to_vec(), executable, confirmation_required: confirm ||
        matches!(declared, ItemKind::App | ItemKind::Script | ItemKind::Shortcut | ItemKind::Uri | ItemKind::Unc) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn disposition_uses_the_real_target_and_argument_vector() {
        let args = vec!["日本 語".to_owned(), r#"a"b & c"#.to_owned()];
        let app = prepare_launch(r"C:\Tools\a.exe", ItemKind::Web, &args, false).unwrap();
        assert!(app.executable && app.confirmation_required);
        assert_eq!(app.args, args);
        for target in [r"C:\Tools\setup.CMD", r"C:\Tools\run.lnk", r"\\server\share\file.txt", "ms-settings:display"] {
            assert!(prepare_launch(target, ItemKind::File, &[], false).unwrap().confirmation_required);
        }
        assert!(!prepare_launch("https://example.com/report.exe", ItemKind::Web, &[], false).unwrap().confirmation_required);
        assert!(prepare_launch(r"C:\a.cmd", ItemKind::Script, &args, false).is_err());
        assert!(prepare_launch("a.exe", ItemKind::App, &[], false).is_err());
        assert!(prepare_launch("data:text/plain,hello", ItemKind::Uri, &[], false).is_err());
        assert!(!prepare_launch(r"C:\資料\計画.pdf", ItemKind::File, &[], false).unwrap().confirmation_required);
    }
}
