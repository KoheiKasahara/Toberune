#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

#[cfg(windows)] mod data;
#[cfg(windows)] mod desktop;
#[cfg(windows)] mod geometry;
#[cfg(windows)] mod settings;
#[cfg(windows)] mod transfer;
#[cfg(windows)] mod tray;
#[cfg(windows)] mod windows;
#[cfg(windows)] use desktop::{blocking, failure, locked, AppState, NativeResult};

#[cfg(windows)]
fn main() {
    if let Err(error) = desktop::run() {
        toberune_platform::show_error(&format!("Toberune を起動できませんでした。\n{error}"));
        std::process::exit(1);
    }
}
#[cfg(not(windows))]
fn main() {
    eprintln!("The Toberune desktop launcher requires Windows. Use npm run dev for the browser preview.");
}
