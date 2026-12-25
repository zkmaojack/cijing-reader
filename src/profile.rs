//! Where the page keeps drafts, history and settings, and the check that only one window
//! uses them. The folder does not depend on where the program is installed.
use super::models::data_dir;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

const PAGE_STORAGE: &str = "EBWebView/Default/Local Storage";

/// The WebView2 folder. Versions before 2.0 kept it beside the program, so the first start
/// copies what is there. The old folder is left as it was.
pub fn web_folder() -> Option<PathBuf> {
    let root = data_dir()?;
    let folder = root.join("WebView2");
    let migrated = root.join("storage/migrated").try_exists().unwrap_or(true);
    if migrated
        && let Some(store) = super::STORE.get()
        && let Err(error) = store.sweep_profile(&folder)
    {
        eprintln!("Legacy profile cleanup deferred: {error}");
    }
    if !migrated
        && !folder.join(PAGE_STORAGE).is_dir()
        && let Some(old) = std::env::current_exe()
            .ok()
            .and_then(|exe| old_folder(exe.parent()?))
        && let Err(error) = import(&old, &folder)
    {
        eprintln!("Could not copy the drafts of the previous version: {error}");
    }
    Some(folder)
}

/// The most recently used `<program>.exe.WebView2` folder with saved page data.
fn old_folder(beside: &Path) -> Option<PathBuf> {
    fs::read_dir(beside)
        .ok()?
        .flatten()
        .filter(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .ends_with(".exe.WebView2")
        })
        .map(|entry| entry.path())
        .filter_map(|path| {
            let used = fs::read_dir(path.join(PAGE_STORAGE).join("leveldb"))
                .ok()?
                .flatten()
                .filter_map(|file| file.metadata().ok()?.modified().ok())
                .max()?;
            Some((used, path))
        })
        .max()
        .map(|(_, path)| path)
}

fn import(old: &Path, folder: &Path) -> io::Result<()> {
    let target = folder.join(PAGE_STORAGE);
    // Copied aside and renamed, so an interrupted copy is not taken for the drafts.
    let copying = folder.join("importing");
    let _ = fs::remove_dir_all(&copying);
    copy_folder(&old.join(PAGE_STORAGE), &copying)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::rename(copying, target)
}

fn copy_folder(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_folder(&entry.path(), &target)?;
        } else if entry.file_name() != "LOCK" {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

/// Brings the open window forward and returns `true` when this copy should exit. Drafts are
/// stored per local port, so a second window would start on another port and look empty.
#[cfg(windows)]
pub fn already_open(title: &str) -> bool {
    use std::hash::{DefaultHasher, Hash, Hasher};
    use std::time::Duration;
    use windows::Win32::Foundation::{CloseHandle, ERROR_ALREADY_EXISTS, GetLastError};
    use windows::Win32::System::Threading::CreateMutexW;
    use windows::Win32::UI::WindowsAndMessaging::{
        FindWindowW, IsIconic, SW_RESTORE, SetForegroundWindow, ShowWindow,
    };
    use windows::core::{HSTRING, PCWSTR};

    let mut hasher = DefaultHasher::new();
    data_dir().hash(&mut hasher);
    let name = HSTRING::from(format!("YujieReader-{:016x}", hasher.finish()));
    let title = HSTRING::from(title);
    for _ in 0..30 {
        // SAFETY: the strings outlive the calls. The mutex handle is kept until exit.
        unsafe {
            let Ok(mutex) = CreateMutexW(None, false, &name) else {
                return false;
            };
            if GetLastError() != ERROR_ALREADY_EXISTS {
                return false;
            }
            let _ = CloseHandle(mutex);
            if let Ok(window) = FindWindowW(PCWSTR::null(), &title) {
                if IsIconic(window).as_bool() {
                    let _ = ShowWindow(window, SW_RESTORE);
                }
                let _ = SetForegroundWindow(window);
                return true;
            }
        }
        // The other copy is starting or closing.
        std::thread::sleep(Duration::from_millis(100));
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_the_newest_old_drafts_and_keeps_the_original() {
        let root = std::env::temp_dir().join(format!("yujie-profile-{}", std::process::id()));
        let storage = |name: &str| root.join(name).join(PAGE_STORAGE).join("leveldb");
        fs::create_dir_all(storage("empty.exe.WebView2")).unwrap();
        fs::create_dir_all(storage("reader.exe.WebView2")).unwrap();
        fs::write(storage("reader.exe.WebView2").join("000003.log"), "draft").unwrap();
        fs::write(storage("reader.exe.WebView2").join("LOCK"), "").unwrap();
        let old = old_folder(&root).unwrap();
        assert!(old.ends_with("reader.exe.WebView2"));
        import(&old, &root.join("new")).unwrap();
        let copied = storage("new");
        assert_eq!(
            fs::read_to_string(copied.join("000003.log")).unwrap(),
            "draft"
        );
        assert!(!copied.join("LOCK").exists());
        assert!(
            storage("reader.exe.WebView2").join("000003.log").exists(),
            "the old folder stays"
        );
        fs::remove_dir_all(root).unwrap();
    }
}
