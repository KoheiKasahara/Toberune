use crate::{disk_path, LaunchTarget};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{mem::{size_of, zeroed}, path::Path, process::Command, ptr::{null, null_mut}};
use toberune_core::{classify_target, ItemKind};
use windows::{
    core::{Interface, PCWSTR},
    Win32::{System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER, STGM_READ},
            UI::Shell::{IShellLinkW, ShellLink, SLGP_RAWPATH}},
};
use windows_sys::Win32::{
    Graphics::Gdi::*,
    Storage::FileSystem::{GetDriveTypeW, GetFileAttributesW, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_OFFLINE, INVALID_FILE_ATTRIBUTES},
    System::{Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED}, Environment::ExpandEnvironmentStringsW},
    UI::{
        Shell::{ExtractIconExW, SHGetFileInfoW, ShellExecuteW, SHFILEINFOW, SHGFI_ICON, SHGFI_SMALLICON, SHGFI_USEFILEATTRIBUTES},
        WindowsAndMessaging::{DestroyIcon, DrawIconEx, MessageBoxW, DI_NORMAL, HICON, MB_ICONERROR, MB_OK, SW_SHOWNORMAL},
    },
};

struct Apartment(bool);
impl Apartment {
    fn enter() -> Self {
        Self(unsafe { CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32) } >= 0)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        if self.0 { unsafe { CoUninitialize() } }
    }
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(Some(0)).collect()
}

pub fn show_error(message: &str) {
    let text = wide(message);
    let title = wide("Toberune");
    unsafe { MessageBoxW(null_mut(), text.as_ptr(), title.as_ptr(), MB_OK | MB_ICONERROR) };
}

pub fn launch(plan: &LaunchTarget) -> Result<(), String> {
    if plan.executable {
        return Command::new(&plan.target).args(&plan.args).spawn().map(|_| ())
            .map_err(|e| format!("プログラムを起動できませんでした ({e})。"));
    }
    let _com = Apartment::enter();
    let file = wide(&plan.target);
    let verb = wide("open");
    let result = unsafe { ShellExecuteW(null_mut(), verb.as_ptr(), file.as_ptr(), null(), null(), SW_SHOWNORMAL) } as isize;
    if result > 32 {
        Ok(())
    } else {
        let reason = match result {
            2 | 3 => "対象が見つかりません", 5 => "アクセスが拒否されました",
            31 => "関連付けられたアプリがありません", _ => "Windows が対象を開けませんでした",
        };
        Err(format!("{reason} (Shell {result})。"))
    }
}

// Never query the actual icons of network drives or remote shortcut targets.
fn local_disk_path(path: &str) -> bool {
    let drive = path.strip_prefix(r"\\?\").unwrap_or(path);
    if !disk_path(drive) { return false; }
    let root = wide(&format!("{}:\\", &drive[..1]));
    if !matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 3 | 5 | 6) { return false; }
    // Check each ancestor before looking below it. A fixed drive may contain
    // links to network shares, mounted volumes or online-only placeholders.
    let mut prefix = std::path::PathBuf::new();
    for part in Path::new(path).components() {
        prefix.push(part.as_os_str());
        if matches!(part, std::path::Component::Normal(_)) {
            let name: Vec<u16> = std::os::windows::ffi::OsStrExt::encode_wide(prefix.as_os_str()).chain(Some(0)).collect();
            let attributes = unsafe { GetFileAttributesW(name.as_ptr()) };
            if attributes == INVALID_FILE_ATTRIBUTES || attributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_OFFLINE) != 0 { return false; }
        }
    }
    true
}

pub fn is_local_directory(path: &str) -> bool {
    local_disk_path(path) && Path::new(path).is_dir()
}

fn from_buffer(buf: &[u16]) -> Option<String> {
    let end = buf.iter().position(|v| *v == 0)?;
    (end > 0).then(|| String::from_utf16_lossy(&buf[..end]))
}

fn expanded_local_source(value: &str) -> Option<String> {
    let raw = wide(value.trim_matches('"'));
    let needed = unsafe { ExpandEnvironmentStringsW(raw.as_ptr(), null_mut(), 0) };
    if needed == 0 || needed > 32768 { return None; }
    let mut buf = vec![0u16; needed as usize];
    let count = unsafe { ExpandEnvironmentStringsW(raw.as_ptr(), buf.as_mut_ptr(), needed) };
    if count == 0 || count > needed { return None; }
    let path = from_buffer(&buf)?;
    local_disk_path(&path).then_some(path)
}

fn associated_icon(path: &str, folder: bool, use_resource: bool) -> Option<HICON> {
    let mut info: SHFILEINFOW = unsafe { zeroed() };
    let file = wide(path);
    let attr = if folder { FILE_ATTRIBUTE_DIRECTORY } else { FILE_ATTRIBUTE_NORMAL };
    let mut flags = SHGFI_ICON | SHGFI_SMALLICON;
    // Association lookups do not consult a folder's desktop.ini or a
    // document's custom remote icon source.
    if !use_resource { flags |= SHGFI_USEFILEATTRIBUTES; }
    let result = unsafe {
        SHGetFileInfoW(file.as_ptr(), attr, &mut info, size_of::<SHFILEINFOW>() as u32, flags)
    };
    (result != 0 && !info.hIcon.is_null()).then_some(info.hIcon)
}

fn link_icon(path: &[u16]) -> Option<HICON> {
    // Read the persisted raw path. Do not invoke Resolve or link tracking.
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let persist: IPersistFile = link.cast().ok()?;
        persist.Load(PCWSTR(path.as_ptr()), STGM_READ).ok()?;
        let mut buf = vec![0u16; 32768];
        let mut index = 0;
        if link.GetIconLocation(&mut buf, &mut index).is_ok() {
            if let Some(path) = from_buffer(&buf).and_then(|s| expanded_local_source(&s)) {
                let mut icon = null_mut();
                let file = wide(&path);
                let count = ExtractIconExW(file.as_ptr(), index, null_mut(), &mut icon, 1);
                if count == 1 && !icon.is_null() { return Some(icon); }
            }
        }
        buf.fill(0);
        link.GetPath(&mut buf, null_mut(), SLGP_RAWPATH.0 as u32).ok()?;
        let path = expanded_local_source(&from_buffer(&buf)?)?;
        let directory = Path::new(&path).is_dir();
        associated_icon(&path, directory, classify_target(&path, directory) == ItemKind::App)
    }
}

fn get_icon(path: &str, declared: ItemKind) -> Option<HICON> {
    if !local_disk_path(path) { return None; }
    let kind = classify_target(path, declared == ItemKind::Folder);
    if Path::new(path).extension().is_some_and(|ext| ext.eq_ignore_ascii_case("lnk")) {
        if let Some(icon) = link_icon(&wide(path)) { return Some(icon); }
    }
    associated_icon(path, kind == ItemKind::Folder, kind == ItemKind::App)
}

const SIDE: usize = 16;

unsafe fn pixels(icon: HICON) -> Option<Vec<u8>> {
    let dc = CreateCompatibleDC(null_mut());
    if dc.is_null() { return None; }
    let mut info: BITMAPINFO = zeroed();
    info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
    info.bmiHeader.biWidth = SIDE as i32;
    info.bmiHeader.biHeight = -(SIDE as i32);
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB;
    let mut bits = null_mut();
    let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
    if bitmap.is_null() { DeleteDC(dc); return None; }
    let previous = SelectObject(dc, bitmap);
    let output = (|| {
        if previous.is_null() || previous as isize == -1 || bits.is_null() { return None; }
        // Recover straight RGBA for both mask-based and premultiplied icons.
        let draw = |background| {
            std::ptr::write_bytes(bits as *mut u8, background, SIDE * SIDE * 4);
            let drawn = DrawIconEx(dc, 0, 0, icon, SIDE as i32, SIDE as i32, 0, null_mut(), DI_NORMAL);
            GdiFlush();
            (drawn != 0).then(|| std::slice::from_raw_parts(bits as *const u8, SIDE * SIDE * 4).to_vec())
        };
        let black = draw(0)?;
        let white = draw(255)?;
        let mut rgba = Vec::with_capacity(black.len());
        for (dark, light) in black.chunks_exact(4).zip(white.chunks_exact(4)) {
            let alpha = 255 - light[0].saturating_sub(dark[0]);
            for ch in [2, 1, 0] {
                rgba.push(if alpha == 0 { 0 } else { (dark[ch] as u32 * 255 / alpha as u32).min(255) as u8 });
            }
            rgba.push(alpha);
        }
        Some(rgba)
    })();
    if !previous.is_null() && previous as isize != -1 { SelectObject(dc, previous); }
    DeleteObject(bitmap);
    DeleteDC(dc);
    output
}

pub fn shell_icon(target: &str, kind: ItemKind) -> Option<String> {
    if target.contains('\0') { return None; }
    let _com = Apartment::enter();
    let icon = get_icon(target, kind)?;
    let image = unsafe { pixels(icon) };
    unsafe { DestroyIcon(icon) };
    let rgba = image?;
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, SIDE as u32, SIDE as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.write_header().ok()?.write_image_data(&rgba).ok()?;
    }
    Some(format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
}

/// Match visible app windows by full executable path, never by basename alone.
pub fn app_window_exists(target: &str) -> bool {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HWND, LPARAM},
        System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION},
        UI::WindowsAndMessaging::{EnumWindows, GetWindowThreadProcessId, IsWindowVisible},
    };
    struct Search {
        target: String,
        found: bool,
    }
    unsafe extern "system" fn visit(window: HWND, data: LPARAM) -> i32 {
        if IsWindowVisible(window) == 0 { return 1; }
        let mut pid = 0;
        GetWindowThreadProcessId(window, &mut pid);
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() { return 1; }
        let mut path = vec![0u16; 32768];
        let mut len = path.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, path.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        // EnumWindows is synchronous and data lives for the entire call.
        let search = &mut *(data as *mut Search);
        if ok != 0 && String::from_utf16_lossy(&path[..len as usize]).eq_ignore_ascii_case(&search.target) {
            search.found = true;
            return 0;
        }
        1
    }
    let mut search = Search { target: target.replace('/', "\\"), found: false };
    unsafe { EnumWindows(Some(visit), &mut search as *mut Search as LPARAM); }
    search.found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_shell_returns_a_real_png_and_skips_remote_icons() {
        let windows = std::env::var("SystemRoot").expect("Windows system directory");
        let explorer = Path::new(&windows).join("explorer.exe");
        let url = shell_icon(explorer.to_str().unwrap(), ItemKind::App).expect("Explorer shell icon");
        let bytes = STANDARD.decode(url.strip_prefix("data:image/png;base64,").unwrap()).unwrap();
        assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
        assert_eq!(u32::from_be_bytes(bytes[16..20].try_into().unwrap()), 16);
        assert!(shell_icon(r"\\unavailable.invalid\share\document.pdf", ItemKind::Unc).is_none());
    }

    #[test]
    fn creates_a_real_process_and_reports_a_missing_executable() {
        // The same signed-in user's Rust test binary is a known benign target.
        // --list enumerates tests and exits, so the child never runs this test.
        let executable = std::env::current_exe().unwrap();
        let args = vec!["--list".to_owned()];
        let plan = crate::prepare_launch(executable.to_str().unwrap(), ItemKind::App, &args, false).unwrap();
        assert!(plan.confirmation_required);
        launch(&plan).expect("Windows should start the test binary with --list");

        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let missing = std::env::temp_dir().join(format!("toberune-absent-{}-{nonce}.exe", std::process::id()));
        assert!(!missing.exists());
        let missing_plan = crate::prepare_launch(missing.to_str().unwrap(), ItemKind::App, &args, false).unwrap();
        assert!(launch(&missing_plan).is_err(), "Windows must report a missing executable");
    }
}
