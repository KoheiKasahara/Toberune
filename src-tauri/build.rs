use std::{env, fs, path::Path};

// The same purple T mark is used by the taskbar, tray and installer. Generate
// both formats before Tauri embeds the resources into the executable.
fn create_icons() {
    let dir = Path::new("icons");
    fs::create_dir_all(dir).expect("create icon directory");
    let side = 64u32;
    let mut pixels = Vec::with_capacity((side * side * 4) as usize);
    for y in 0i32..64 {
        for x in 0i32..64 {
            let dx = x - x.clamp(12, 51);
            let dy = y - y.clamp(12, 51);
            let color = if dx * dx + dy * dy > 144 {
                [0, 0, 0, 0]
            } else if (16..48).contains(&x) && (15..22).contains(&y)
                || (28..36).contains(&x) && (21..49).contains(&y)
            {
                [255, 255, 255, 255]
            } else {
                [113, 102, 183, 255]
            };
            pixels.extend_from_slice(&color);
        }
    }
    let mut png = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut png, side, side);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut writer = enc.write_header().expect("encode icon header");
        writer.write_image_data(&pixels).expect("encode icon");
    }
    let mut ico = vec![0, 0, 1, 0, 1, 0, 64, 64, 0, 0, 1, 0, 32, 0];
    ico.extend_from_slice(&(png.len() as u32).to_le_bytes());
    ico.extend_from_slice(&22u32.to_le_bytes());
    ico.extend_from_slice(&png);
    for (name, data) in [("icon.png", png), ("icon.ico", ico)] {
        let path = dir.join(name);
        if fs::read(&path).ok().as_ref() != Some(&data) {
            fs::write(path, data).expect("write icon");
        }
    }
}

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        create_icons();
        tauri_build::build();
    }
}
