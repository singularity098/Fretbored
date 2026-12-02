// Copies the web app (the same files GitHub Pages serves) into src-tauri/web/, which
// tauri.conf.json embeds in the binary. The web version itself is not changed: index.html,
// css/, js/ and assets/ at the repo root stay the single source.
use std::{fs, path::Path};

const WEB: &[&str] = &["index.html", "css", "js", "assets"];

fn copy(src: &Path, dst: &Path) {
    if src.is_dir() {
        fs::create_dir_all(dst).unwrap();
        for entry in fs::read_dir(src).unwrap() {
            let entry = entry.unwrap();
            copy(&entry.path(), &dst.join(entry.file_name()));
        }
    } else {
        fs::copy(src, dst).unwrap();
    }
}

fn main() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let out = Path::new(env!("CARGO_MANIFEST_DIR")).join("web");
    let _ = fs::remove_dir_all(&out);
    fs::create_dir_all(&out).unwrap();
    for item in WEB {
        copy(&root.join(item), &out.join(item));
        println!("cargo:rerun-if-changed=../{item}");
    }
    // framerate.rs replaces libdrm functions for libwebkit (to let WebKit find a 120/144 Hz
    // screen, and to see how far its search gets); the executable must export them for that.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        for sym in ["drmModeGetConnector", "drmModeGetEncoder", "drmWaitVBlank"] {
            println!("cargo:rustc-link-arg-bins=-Wl,--export-dynamic-symbol={sym}");
        }
    }
    tauri_build::build()
}
