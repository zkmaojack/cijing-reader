//! The installer and uninstaller of Yujie Reader, drawn with CPUI. With the `payload` feature
//! this is the installer. Without it, the uninstaller that the installer places beside the
//! program. Everything is installed for the current user, so no administrator is needed.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[path = "../../src/models.rs"]
#[allow(dead_code)] // The installer and the uninstaller each use a part.
mod models;
#[allow(dead_code)] // The installer and the uninstaller each use a part.
mod system;
#[cfg(not(feature = "payload"))]
mod uninstall;
#[cfg(feature = "payload")]
mod wizard;

use cpui::{Appearance, Bitmap, Color, Options, Theme, Ui};

const LOGO: &[u8] = include_bytes!("../../assets/brand/yujie-logo-64.png");
const PROGRAM: &str = "yujie-reader.exe";
/// Files the installer writes into the chosen folder.
#[cfg(not(feature = "payload"))]
const FILES: [&str; 3] = [PROGRAM, "uninstall.exe", "THIRD_PARTY_NOTICES.md"];

fn options(title: &str, width: i32, height: i32) -> Options {
    let mut options = Options::new(title)
        .size(width, height)
        .min_size(480, 360)
        .centered();
    if let Ok(icon) = Bitmap::from_png(LOGO) {
        options = options.icon(icon);
    }
    options
}

fn set_theme(ui: &mut Ui<'_>) {
    ui.set_themes(
        Theme::light().with_accent(Color::hex(0x0f766e)),
        Theme::dark().with_accent(Color::hex(0x2dd4bf)),
    );
    ui.set_appearance(Appearance::System);
}

fn prefers_english() -> bool {
    !cpui::preferred_languages()
        .first()
        .is_some_and(|tag| tag.starts_with("zh"))
}

fn main() {
    #[cfg(feature = "payload")]
    let result = wizard::run();
    #[cfg(not(feature = "payload"))]
    let result = uninstall::run();
    if let Err(error) = result {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
