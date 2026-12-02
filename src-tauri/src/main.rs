#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

#[cfg(windows)]
fn main() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("Toberune could not start");
}

#[cfg(not(windows))]
fn main() {
    eprintln!("The Toberune desktop launcher requires Windows. Use npm run dev for the browser preview.");
}
