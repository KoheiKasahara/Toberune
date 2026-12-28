//! Launch policy is testable on every host. Only Windows touches the Shell.
use toberune_core::{classify_target, ItemKind};

#[cfg(windows)]
mod shell;
#[cfg(windows)]
pub use shell::{app_window_exists, is_local_directory, launch, shell_icon, show_error};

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

fn valid_unc(tail: &str) -> bool {
    let mut segments = tail.split(['\\', '/']);
    let server = segments.next().unwrap_or_default();
    let share = segments.next().unwrap_or_default();
    !server.is_empty() && !share.is_empty() && !matches!(server, "." | ".." | "?") && !matches!(share, "." | "..")
}

fn dropped_path(path: &str) -> bool {
    let check = |tail: &str| !tail.contains(['<', '>', '"', '|', '?', '*', ':']);
    let plain = path.strip_prefix(r"\\?\").unwrap_or(path);
    if disk_path(plain) {
        return check(&plain[3..]);
    }
    let unc = if path.starts_with(r"\\?\") {
        if !plain.get(..4).is_some_and(|p| p.eq_ignore_ascii_case("UNC\\")) { return false; }
        &plain[4..]
    } else if let Some(tail) = path.strip_prefix(r"\\") {
        tail
    } else {
        return false;
    };
    valid_unc(unc) && check(unc)
}

/// External drop is a registration boundary separate from manual URI entry.
/// Check the entire text batch before probing local files or writing any rows.
pub fn validate_drop_batch(targets: &[String]) -> Result<(), String> {
    if targets.is_empty() || targets.len() > 256 {
        return Err("一度に登録できる対象は 1～256 件です。".into());
    }
    let mut total = 0usize;
    for text in targets {
        let length = text.encode_utf16().take(32768).count();
        total += length;
        if length == 0 || length > 32767 || total > 1_048_576 || text.chars().any(char::is_control) {
            return Err("ドロップした文字列の長さまたは形式を確認してください。".into());
        }
        let value = text.trim();
        if dropped_path(value) { continue; }
        let web = value.split_once("://").is_some_and(|(scheme, rest)| {
            (scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https")) &&
                !rest.is_empty() && !rest.starts_with(['/', '\\', '?', '#']) && !value.contains('\\') &&
                url::Url::parse(value).is_ok_and(|url| url.has_host())
        });
        if !web { return Err("ドロップには絶対パスまたは HTTP(S) URL を指定してください。".into()); }
    }
    Ok(())
}

/// Recompute the disposition from the target. Editable metadata can increase
/// the confirmation level but cannot turn an executable into an ordinary URL.
pub fn prepare_launch(target: &str, declared: ItemKind, args: &[String], directory: bool) -> Result<LaunchTarget, String> {
    if declared == ItemKind::Snippet {
        return Err("スニペットはクリップボードにコピーして使用します。".into());
    }
    let target = target.trim();
    if target.is_empty() || target.chars().any(char::is_control) || args.iter().any(|s| s.contains('\0')) {
        return Err("対象または引数が正しくありません。".into());
    }
    let kind = classify_target(target, directory);
    let extension = target.rsplit(['/', '\\']).next().unwrap_or_default().trim_end_matches(['.', ' '])
        .rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase()).unwrap_or_default();
    let executable = file_path(target) && !directory && matches!(extension.as_str(), "exe" | "com");
    let raw_exe = target.get(target.len().saturating_sub(4)..).is_some_and(|suffix| suffix.eq_ignore_ascii_case(".exe"));
    if !args.is_empty() && !(executable && raw_exe) {
        return Err("起動引数は実行ファイル (.exe) にのみ指定できます。".into());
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

/// Capture currently open Explorer folders and top-level application executables.
/// Implemented on Windows; returns an empty list on non-Windows hosts.
#[cfg(not(windows))]
pub fn capture_workspace_snapshot() -> Vec<toberune_core::SnapshotEntry> {
    Vec::new()
}

#[cfg(windows)]
pub fn capture_workspace_snapshot() -> Vec<toberune_core::SnapshotEntry> {
    use std::collections::HashSet;
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let script = r#"
try {
  $shell = New-Object -ComObject Shell.Application
  foreach ($w in $shell.Windows()) {
    $path = $w.Document.Folder.Self.Path
    if ($path -and (Test-Path -LiteralPath $path)) {
      $leaf = Split-Path -Leaf $path
      if (-not $leaf) { $leaf = $path }
      Write-Output ("folder`t" + ($leaf -replace "[\r\n\t]", " ") + "`t" + ($path -replace "[\r\n\t]", " "))
    }
  }
} catch {}
Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.Path } | ForEach-Object {
  Write-Output ("app`t" + ($_.ProcessName -replace "[\r\n\t]", " ") + "`t" + ($_.Path -replace "[\r\n\t]", " "))
}
"#;
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let Ok(output) = output else { return Vec::new() };
    if !output.status.success() { return Vec::new(); }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for line in text.lines() {
        let mut parts = line.splitn(3, '\t');
        let (Some(kind_str), Some(name), Some(target)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        let target = target.trim();
        let name = name.trim();
        if target.is_empty() || name.is_empty() || !seen.insert(target.to_ascii_lowercase()) {
            continue;
        }
        let kind = if kind_str == "folder" { ItemKind::Folder } else { ItemKind::App };
        result.push(toberune_core::SnapshotEntry {
            name: name.to_owned(),
            target: target.to_owned(),
            kind,
        });
    }
    result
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

    #[test]
    fn invalid_drops_are_rejected_before_registration() {
        let targets = [r"C:\資料\missing.pdf", r"\\server\share\file.txt", r"\\?\C:\資料", r"\\?\UNC\server\share", "https://example.test/資料"];
        assert!(validate_drop_batch(&targets.map(String::from)).is_ok());
        for invalid in ["relative.txt", "https:///host", "custom:test", "a\nb", r"\\host", r"\\.\pipe\test", r"C:\bad*name"] {
            assert!(validate_drop_batch(&[invalid.into()]).is_err(), "{invalid}");
        }
        assert!(validate_drop_batch(&vec![r"C:\file.txt".into(); 257]).is_err());
        assert!(validate_drop_batch(&[format!("C:\\{}", "字".repeat(32767))]).is_err());
        assert!(validate_drop_batch(&vec![format!("C:\\{}", "a".repeat(32700)); 33]).is_err());
        assert!(prepare_launch(r"C:\sample.com", ItemKind::App, &["arg".into()], false).is_err());
        assert!(prepare_launch(r"C:\sample.exe.", ItemKind::App, &["arg".into()], false).is_err());
    }
}
