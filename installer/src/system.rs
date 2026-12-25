//! Shortcuts, the entry in Windows' list of installed apps, and folders.
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
    CoTaskMemFree, IPersistFile,
};
use windows::Win32::System::Registry::{
    HKEY_CURRENT_USER, REG_DWORD, REG_SZ, RRF_RT_REG_SZ, RegDeleteTreeW, RegGetValueW,
    RegSetKeyValueW,
};
use windows::Win32::UI::Shell::{
    FOLDERID_Desktop, FOLDERID_Programs, IShellLinkW, KF_FLAG_DEFAULT, SHGetKnownFolderPath,
    ShellLink,
};
use windows::core::{GUID, HSTRING, Interface, Result, w};

const SHORTCUT: &str = "语界精读.lnk";

/// Tests set this to a folder that stands in for the desktop, the Start menu and the registry
/// entry's name, so they do not touch a real installation.
fn test_root() -> Option<PathBuf> {
    std::env::var_os("YUJIE_SETUP_TEST").map(PathBuf::from)
}

fn uninstall_key() -> HSTRING {
    let name = match test_root() {
        Some(_) => "YujieReaderTest",
        None => "YujieReader",
    };
    HSTRING::from(format!(
        "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{name}"
    ))
}

fn known_folder(id: &GUID) -> Option<PathBuf> {
    if let Some(root) = test_root() {
        let name = if *id == FOLDERID_Desktop {
            "desktop"
        } else {
            "programs"
        };
        return Some(root.join(name));
    }
    // SAFETY: the returned string is copied before it is freed.
    unsafe {
        let path = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
        let copy = path.to_string().ok();
        CoTaskMemFree(Some(path.as_ptr() as *const c_void));
        copy.map(PathBuf::from)
    }
}

pub fn default_folder() -> PathBuf {
    if let Some(root) = test_root() {
        return root.join("安装 测试");
    }
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    local
        .unwrap_or_else(|| PathBuf::from("C:\\"))
        .join("Programs")
        .join("YujieReader")
}

/// Free bytes on the disk of `folder`, which may not exist yet.
pub fn free_space(folder: &Path) -> Option<u64> {
    let existing = folder.ancestors().find(|path| path.is_dir())?;
    let mut free = 0;
    // SAFETY: `free` is valid for the call.
    unsafe {
        GetDiskFreeSpaceExW(&HSTRING::from(existing), Some(&mut free), None, None).ok()?;
    }
    Some(free)
}

fn create_shortcut(at: &Path, program: &Path) -> Result<()> {
    if let Some(folder) = at.parent() {
        let _ = std::fs::create_dir_all(folder);
    }
    // SAFETY: COM calls on interfaces the crate keeps alive.
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        link.SetPath(&HSTRING::from(program))?;
        if let Some(folder) = program.parent() {
            link.SetWorkingDirectory(&HSTRING::from(folder))?;
        }
        link.cast::<IPersistFile>()?.Save(&HSTRING::from(at), true)
    }
}

pub fn create_shortcuts(program: &Path, desktop: bool) -> Result<()> {
    if let Some(folder) = known_folder(&FOLDERID_Programs) {
        create_shortcut(&folder.join(SHORTCUT), program)?;
    }
    if desktop && let Some(folder) = known_folder(&FOLDERID_Desktop) {
        create_shortcut(&folder.join(SHORTCUT), program)?;
    }
    Ok(())
}

pub fn has_desktop_shortcut() -> bool {
    known_folder(&FOLDERID_Desktop).is_some_and(|folder| folder.join(SHORTCUT).exists())
}

pub fn remove_shortcuts() {
    for id in [&FOLDERID_Programs, &FOLDERID_Desktop] {
        if let Some(folder) = known_folder(id) {
            let _ = std::fs::remove_file(folder.join(SHORTCUT));
        }
    }
}

/// Lists the program under Settings, Apps.
pub fn register(folder: &Path, bytes: u64) -> Result<()> {
    let key = uninstall_key();
    let path = |name: &str| folder.join(name).display().to_string();
    let texts = [
        ("DisplayName", "语界精读 Yujie Reader".to_string()),
        ("DisplayVersion", env!("CARGO_PKG_VERSION").to_string()),
        ("Publisher", "zkmaojack".to_string()),
        ("DisplayIcon", path("yujie-reader.exe")),
        ("InstallLocation", folder.display().to_string()),
        ("UninstallString", format!("\"{}\"", path("uninstall.exe"))),
        (
            "URLInfoAbout",
            "https://github.com/zkmaojack/cijing-reader".to_string(),
        ),
    ];
    let kilobytes = (bytes / 1024).min(u32::MAX as u64) as u32;
    let numbers = [
        ("EstimatedSize", kilobytes),
        ("NoModify", 1),
        ("NoRepair", 1),
    ];
    // SAFETY: each value's length matches its buffer, which outlives the call.
    unsafe {
        for (name, text) in texts {
            let wide: Vec<u16> = text.encode_utf16().chain([0]).collect();
            let data = Some(wide.as_ptr().cast());
            let length = (wide.len() * 2) as u32;
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                &key,
                &HSTRING::from(name),
                REG_SZ.0,
                data,
                length,
            )
            .ok()?;
        }
        for (name, number) in numbers {
            let data = Some((&raw const number).cast());
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                &key,
                &HSTRING::from(name),
                REG_DWORD.0,
                data,
                4,
            )
            .ok()?;
        }
    }
    Ok(())
}

/// Where a previous run installed the program.
pub fn registered_folder() -> Option<PathBuf> {
    let mut buffer = [0u16; 1024];
    let mut length = size_of_val(&buffer) as u32;
    // SAFETY: `length` is the size of `buffer` in bytes.
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            &uninstall_key(),
            w!("InstallLocation"),
            RRF_RT_REG_SZ,
            None,
            Some(buffer.as_mut_ptr().cast()),
            Some(&mut length),
        )
        .ok()
        .ok()?;
    }
    let end = buffer.iter().position(|unit| *unit == 0)?;
    (end > 0).then(|| String::from_utf16_lossy(&buffer[..end]).into())
}

pub fn unregister() {
    // SAFETY: the key belongs to this program.
    let _ = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, &uninstall_key()) };
}

pub fn has_webview() -> bool {
    const CLIENT: &str = "EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    use windows::Win32::System::Registry::HKEY_LOCAL_MACHINE;
    [
        (HKEY_LOCAL_MACHINE, "SOFTWARE\\WOW6432Node\\Microsoft\\"),
        (HKEY_LOCAL_MACHINE, "SOFTWARE\\Microsoft\\"),
        (HKEY_CURRENT_USER, "Software\\Microsoft\\"),
    ]
    .into_iter()
    .any(|(root, prefix)| {
        let key = HSTRING::from(format!("{prefix}{CLIENT}"));
        let mut buffer = [0u16; 64];
        let mut length = size_of_val(&buffer) as u32;
        // SAFETY: `length` is the size of `buffer` in bytes.
        let found = unsafe {
            RegGetValueW(
                root,
                &key,
                w!("pv"),
                RRF_RT_REG_SZ,
                None,
                Some(buffer.as_mut_ptr().cast()),
                Some(&mut length),
            )
        };
        found.is_ok() && buffer[0] != 0 && !String::from_utf16_lossy(&buffer).starts_with("0.0.0.0")
    })
}
