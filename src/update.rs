//! Finds a newer release on GitHub, downloads its installer, checks it and starts it. Nothing
//! is asked of GitHub until the user presses the button.
use super::{json_number, json_string, models};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;

const LATEST: &str = "https://api.github.com/repos/zkmaojack/cijing-reader/releases/latest";
const DOWNLOADS: &str = "https://github.com/zkmaojack/cijing-reader/releases/download";
pub const RELEASES_PAGE: &str = "https://github.com/zkmaojack/cijing-reader/releases/latest";
const NOTES_LENGTH: usize = 400;

#[derive(Clone, Debug, PartialEq)]
pub struct Release {
    pub version: String,
    pub notes: String,
    pub bytes: u64,
    sha256: String,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Problem {
    /// The list of releases could not be read.
    Check,
    /// The download stopped, or the file does not match the published checksum.
    Download,
    /// The article could not be saved, so the program stays open.
    NotSaved,
    Start,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub enum State {
    #[default]
    Idle,
    Checking,
    Latest,
    Available(Release),
    Downloading(Release),
    Ready(PathBuf),
    Failed(Problem),
}

#[derive(Clone, Default)]
pub struct Updater(Arc<Mutex<State>>);

impl Updater {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn state(&self) -> State {
        self.lock().clone()
    }

    pub fn fail(&self, problem: Problem) {
        *self.lock() = State::Failed(problem);
    }

    pub fn check(&self) {
        *self.lock() = State::Checking;
        let updater = self.clone();
        thread::spawn(move || {
            let found = latest();
            *updater.lock() = match found {
                Some(release) if is_newer(&release.version, env!("CARGO_PKG_VERSION")) => {
                    State::Available(release)
                }
                Some(_) => State::Latest,
                None => State::Failed(Problem::Check),
            };
        });
    }

    pub fn download(&self, release: Release) {
        *self.lock() = State::Downloading(release.clone());
        let updater = self.clone();
        thread::spawn(move || {
            *updater.lock() = match fetch(&release) {
                Ok(setup) => State::Ready(setup),
                Err(error) => {
                    eprintln!("Update download failed: {error}");
                    State::Failed(Problem::Download)
                }
            };
        });
    }
}

/// Tests set this to a local server that stands in for GitHub.
fn test_server() -> Option<String> {
    std::env::var("YUJIE_UPDATE_TEST")
        .ok()
        .filter(|url| url.starts_with("http://127.0.0.1:"))
}

fn folder() -> Option<PathBuf> {
    Some(models::data_dir()?.join("update"))
}

fn file_name(version: &str) -> String {
    format!("yujie-reader-v{version}-setup.exe")
}

/// `2.0.10` as numbers. Anything else, such as a pre-release, is not an update.
fn parse(version: &str) -> Option<[u32; 3]> {
    let mut parts = version.split('.').map(|part| part.parse().ok());
    let numbers = [parts.next()??, parts.next()??, parts.next()??];
    parts.next().is_none().then_some(numbers)
}

fn is_newer(version: &str, than: &str) -> bool {
    parse(version) > parse(than)
}

fn latest() -> Option<Release> {
    let folder = folder()?;
    fs::create_dir_all(&folder).ok()?;
    let answer = folder.join("latest.json");
    let url = test_server().map_or(LATEST.to_string(), |server| format!("{server}/latest"));
    let result = models::run(
        models::background_command(models::system_tool("curl.exe"))
            .args(["-L", "--fail", "--silent", "--connect-timeout", "15"])
            .args(["--max-time", "30", "-o"])
            .arg(&answer)
            .arg(url),
        &AtomicBool::new(false),
    );
    let body = fs::read_to_string(&answer);
    let _ = fs::remove_file(answer);
    result.ok()?;
    read_release(&body.ok()?)
}

/// Reads GitHub's answer. A quote inside a text is escaped there, so a quoted key cannot be
/// part of the release notes.
fn read_release(body: &str) -> Option<Release> {
    let version = json_string(body, "tag_name")?
        .trim_start_matches('v')
        .to_string();
    parse(&version)?;
    let wanted = file_name(&version);
    let asset = body
        .match_indices("\"name\"")
        .map(|(at, _)| &body[at..])
        .find(|rest| json_string(rest, "name").as_ref() == Some(&wanted))?;
    let asset = &asset[..asset.find("\"browser_download_url\"")?];
    let sha256 = json_string(asset, "digest")?
        .strip_prefix("sha256:")?
        .to_string();
    let valid = sha256.len() == 64 && sha256.bytes().all(|byte| byte.is_ascii_hexdigit());
    valid.then(|| Release {
        version,
        notes: plain(&json_string(body, "body").unwrap_or_default()),
        bytes: json_number(asset, "size").unwrap_or(0.) as u64,
        sha256,
    })
}

/// The first lines of the notes without Markdown signs.
fn plain(notes: &str) -> String {
    let lines: Vec<String> = notes
        .lines()
        .map(|line| line.replace(['#', '*', '`'], "").trim().to_string())
        .filter(|line| !line.is_empty())
        .collect();
    let text = lines.join("\n");
    match text.char_indices().nth(NOTES_LENGTH) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text,
    }
}

fn fetch(release: &Release) -> Result<PathBuf, String> {
    let folder = folder().ok_or("没有数据文件夹")?;
    fs::create_dir_all(&folder).map_err(|err| err.to_string())?;
    let file = file_name(&release.version);
    // A complete file from an earlier attempt would not be checked again.
    let _ = fs::remove_file(folder.join(&file));
    let server = test_server().map_or(DOWNLOADS.to_string(), |url| format!("{url}/download"));
    let url = format!("{server}/v{}/{file}", release.version);
    let part = models::Part {
        urls: &[&url],
        file: &file,
        sha256: &release.sha256,
        bytes: release.bytes,
    };
    models::fetch(&folder, &part, &AtomicBool::new(false))
}

/// Share of the installer that has arrived, from 0 to 1.
pub fn progress(release: &Release) -> f64 {
    let partial = folder().map(|dir| dir.join(format!("{}.part", file_name(&release.version))));
    let done = partial
        .and_then(|path| fs::metadata(path).ok())
        .map_or(0, |file| file.len());
    (done as f64 / release.bytes.max(1) as f64).min(1.)
}

/// Starts the installer. It waits for this program to end, replaces it in the same folder and
/// opens it again. A copy that was never installed gets the normal installer instead.
pub fn start(setup: &Path, english: bool) -> std::io::Result<()> {
    let program = std::env::current_exe()?;
    let mut command = std::process::Command::new(setup);
    if let Some(folder) = program.parent()
        && folder.join("uninstall.exe").is_file()
    {
        command.arg("--update").arg(folder);
    }
    if let Some(folder) = setup.parent() {
        command.current_dir(folder);
    }
    command.arg(if english { "--en" } else { "--zh" });
    command.spawn().map(|_| ())
}

/// Removes installers that are no longer needed.
pub fn clean() {
    let Some(files) = folder().and_then(|folder| fs::read_dir(folder).ok()) else {
        return;
    };
    for file in files.flatten() {
        let name = file.file_name().to_string_lossy().into_owned();
        let version = name
            .strip_prefix("yujie-reader-v")
            .and_then(|rest| rest.split_once("-setup.exe"));
        if version.is_some_and(|(version, _)| !is_newer(version, env!("CARGO_PKG_VERSION"))) {
            let _ = fs::remove_file(file.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions_as_numbers() {
        assert!(is_newer("2.0.10", "2.0.9"));
        assert!(is_newer("2.1.0", "2.0.99"));
        assert!(!is_newer("2.0.1", "2.0.1"));
        assert!(!is_newer("1.9.9", "2.0.1"));
        assert!(!is_newer("2.0.2-beta", "2.0.1"));
        assert!(!is_newer("2.0", "2.0.1"));
    }

    #[test]
    fn reads_only_this_programs_installer() {
        let digest = "a".repeat(64);
        let body = format!(
            r###"{{"tag_name": "v2.0.2","name":"语界精读 2.0.2","assets":[
            {{"name":"SHA256SUMS.txt","size":3,"digest":"sha256:{0}","browser_download_url":"x"}},
            {{"name":"yujie-reader-v2.0.2-setup.exe","uploader":{{"login":"a"}},"size":123,"digest":"sha256:{1}","browser_download_url":"https://elsewhere.example/x"}}],
            "body":"## 更新\r\n- **历史** \"digest\": 1"}}"###,
            "b".repeat(64),
            digest
        );
        let release = read_release(&body).unwrap();
        assert_eq!((&*release.version, release.bytes), ("2.0.2", 123));
        assert_eq!(release.sha256, digest);
        assert_eq!(release.notes, "更新\n- 历史 \"digest\": 1");
        assert!(read_release(&body.replace("v2.0.2-setup", "v9-setup")).is_none());
        assert!(read_release(&body.replace("sha256:aaa", "sha256:zzz")).is_none());
        assert!(read_release(&body.replace("v2.0.2\"", "../../x\"")).is_none());
        assert!(read_release("").is_none());
    }
}
