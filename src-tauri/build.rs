use std::env;

fn main() {
    for asset in ["icons/icon.ico", "icons/icon.png", "icons/tray.png"] {
        println!("cargo:rerun-if-changed={asset}");
    }
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        tauri_build::build();
    }
}
