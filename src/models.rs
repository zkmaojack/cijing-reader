//! The optional translation model and the program that runs it: where they are, and how to
//! get them.
//! Shared by the reader and the installer.
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

pub struct Part<'a> {
    /// Tried in the order of their speed at the moment.
    pub urls: &'a [&'a str],
    pub file: &'a str,
    pub sha256: &'a str,
    pub bytes: u64,
}

const MODEL: Part<'static> = Part {
    urls: &[
        "https://modelscope.cn/models/Tencent-Hunyuan/Hy-MT3-1.8B-GGUF/resolve/master/Hy-MT3-1.8B-Q4_K_M.gguf",
        "https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/main/Hy-MT3-1.8B-Q4_K_M.gguf",
    ],
    file: "Hy-MT3-1.8B-Q4_K_M.gguf",
    sha256: "bae6e591103654ff43ef0de7d1492f6e6df1f955505f6bb2cc52e86fc399a942",
    bytes: 1_348_432_160,
};
const RUNTIME: Part<'static> = Part {
    urls: &[
        "https://github.com/ggml-org/llama.cpp/releases/download/b13708/llama-b13708-bin-win-cpu-x64.zip",
    ],
    file: "llama-cpu.zip",
    sha256: "5c2bda405827d5008c9ad68ef8bedfe6f562dd5f79974b495f0dbd98ff09da2b",
    bytes: 27_791_979,
};
/// Speaks single words. Unmodified files of Kokoro v1.0 and ONNX Runtime.
const SPEECH_MODEL: Part<'static> = Part {
    urls: &[
        "https://hf-mirror.com/csukuangfj/kokoro-int8-multi-lang-v1_0/resolve/main/model.int8.onnx",
        "https://huggingface.co/csukuangfj/kokoro-int8-multi-lang-v1_0/resolve/main/model.int8.onnx",
    ],
    file: "kokoro-v1.0-int8.onnx",
    sha256: "75635ea3b85a32d00094dcdd61a258aba87c160f7c264c304a7b3ae9d734195e",
    bytes: 114_202_993,
};
/// Only `onnxruntime.dll` is taken from this archive.
const SPEECH_RUNTIME: Part<'static> = Part {
    urls: &[
        "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.8/sherpa-onnx-v1.13.8-win-x64-shared-MT-Release-no-tts-lib.tar.bz2",
    ],
    file: "onnxruntime.tar.bz2",
    sha256: "a1253e665c4f236119c443c8932a8acfca32a546c78c05962d483c9a0eae21b7",
    bytes: 7_536_080,
};
const SPEECH_LIBRARY: &str = "onnxruntime.dll";
pub const SPEECH_BYTES: u64 = SPEECH_MODEL.bytes + SPEECH_RUNTIME.bytes;
const RUNTIME_FOLDER: &str = "llama";
pub const DOWNLOAD_BYTES: u64 = MODEL.bytes + RUNTIME.bytes;

const LICENSE: &str = include_str!("../licenses/hy-mt/LICENSE.txt");
const NOTICE: &str = include_str!("../licenses/hy-mt/NOTICE.txt");
const LICENSE_FILES: [(&str, &str); 2] = [("HY-MT-LICENSE.txt", LICENSE), ("NOTICE.txt", NOTICE)];
const SPEECH_LICENSE_FILES: [(&str, &str); 2] = [
    (
        "KOKORO-LICENSE.txt",
        include_str!("../licenses/kokoro/LICENSE.txt"),
    ),
    (
        "SPEECH-NOTICE.txt",
        include_str!("../licenses/kokoro/NOTICE.txt"),
    ),
];

pub fn data_dir() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("YUJIE_DATA_DIR") {
        return Some(dir.into());
    }
    Some(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("YujieReader"))
}

/// Total and free memory in MB.
pub fn memory() -> Option<(u64, u64)> {
    #[cfg(windows)]
    return windows::memory();
    #[cfg(not(windows))]
    None
}

fn size(path: &Path) -> u64 {
    fs::metadata(path).map_or(0, |file| file.len())
}

pub fn server_path(folder: &Path) -> PathBuf {
    folder.join(RUNTIME_FOLDER).join("llama-server.exe")
}

pub fn model_path(folder: &Path) -> PathBuf {
    folder.join(MODEL.file)
}

pub fn installed(folder: &Path) -> bool {
    size(&model_path(folder)) == MODEL.bytes && server_path(folder).is_file()
}

fn part_downloaded(folder: &Path, part: &Part) -> u64 {
    let partial = folder.join(format!("{}.part", part.file));
    size(&folder.join(part.file))
        .max(size(&partial))
        .min(part.bytes)
}

/// Bytes already in `folder`, out of [`DOWNLOAD_BYTES`].
pub fn downloaded(folder: &Path) -> u64 {
    part_downloaded(folder, &MODEL)
        + if server_path(folder).is_file() {
            RUNTIME.bytes
        } else {
            part_downloaded(folder, &RUNTIME)
        }
}

pub fn speech_model_path(folder: &Path) -> PathBuf {
    folder.join(SPEECH_MODEL.file)
}

pub fn speech_runtime_path(folder: &Path) -> PathBuf {
    folder.join(SPEECH_LIBRARY)
}

pub fn speech_installed(folder: &Path) -> bool {
    size(&speech_model_path(folder)) == SPEECH_MODEL.bytes && speech_runtime_path(folder).is_file()
}

/// Bytes already in `folder`, out of [`SPEECH_BYTES`].
pub fn speech_downloaded(folder: &Path) -> u64 {
    part_downloaded(folder, &SPEECH_MODEL)
        + if speech_runtime_path(folder).is_file() {
            SPEECH_RUNTIME.bytes
        } else {
            part_downloaded(folder, &SPEECH_RUNTIME)
        }
}

pub fn writable(folder: &Path) -> bool {
    let probe = folder.join(".write-test");
    let writable = fs::create_dir_all(folder).is_ok() && fs::write(&probe, "").is_ok();
    let _ = fs::remove_file(probe);
    writable
}

/// Downloads what is missing into `folder`.
pub fn install(folder: &Path, cancel: &AtomicBool) -> Result<(), String> {
    let text = |err: std::io::Error| err.to_string();
    fs::create_dir_all(folder).map_err(text)?;
    for (name, content) in LICENSE_FILES {
        fs::write(folder.join(name), content).map_err(text)?;
    }
    if !server_path(folder).is_file() {
        let archive = fetch(folder, &RUNTIME, cancel)?;
        // Unpack aside and rename, so a broken archive never looks installed.
        let unpacking = folder.join("llama.part");
        fs::create_dir_all(&unpacking).map_err(text)?;
        run(
            background_command(system_tool("tar.exe"))
                .arg("-xf")
                .arg(&archive)
                .arg("-C")
                .arg(&unpacking),
            cancel,
        )
        .map_err(|_| "运行程序解压失败".to_string())?;
        fs::rename(&unpacking, folder.join(RUNTIME_FOLDER)).map_err(text)?;
        let _ = fs::remove_file(archive);
    }
    fetch(folder, &MODEL, cancel).map(|_| ())
}

/// Downloads what is missing for spoken words into `folder`.
pub fn install_speech(folder: &Path, cancel: &AtomicBool) -> Result<(), String> {
    let text = |err: std::io::Error| err.to_string();
    fs::create_dir_all(folder).map_err(text)?;
    for (name, content) in SPEECH_LICENSE_FILES {
        fs::write(folder.join(name), content).map_err(text)?;
    }
    if !speech_runtime_path(folder).is_file() {
        let archive = fetch(folder, &SPEECH_RUNTIME, cancel)?;
        let unpacking = folder.join("speech.part");
        fs::create_dir_all(&unpacking).map_err(text)?;
        run(
            background_command(system_tool("tar.exe"))
                .arg("-xf")
                .arg(&archive)
                .args(["--strip-components", "2", "-C"])
                .arg(&unpacking)
                .arg(format!("*/{SPEECH_LIBRARY}")),
            cancel,
        )
        .map_err(|_| "运行程序解压失败".to_string())?;
        fs::rename(unpacking.join(SPEECH_LIBRARY), speech_runtime_path(folder)).map_err(text)?;
        let _ = fs::remove_dir_all(unpacking);
        let _ = fs::remove_file(archive);
    }
    fetch(folder, &SPEECH_MODEL, cancel).map(|_| ())
}

/// Removes everything [`install`] and [`install_speech`] wrote. Other files in the folder stay.
#[allow(dead_code)]
pub fn remove(folder: &Path) {
    for part in [&MODEL, &RUNTIME, &SPEECH_MODEL, &SPEECH_RUNTIME] {
        let _ = fs::remove_file(folder.join(part.file));
        let _ = fs::remove_file(folder.join(format!("{}.part", part.file)));
    }
    let _ = fs::remove_file(folder.join(SPEECH_LIBRARY));
    for name in [RUNTIME_FOLDER, "llama.part", "speech.part"] {
        let _ = fs::remove_dir_all(folder.join(name));
    }
    for (name, _) in LICENSE_FILES.into_iter().chain(SPEECH_LICENSE_FILES) {
        let _ = fs::remove_file(folder.join(name));
    }
    let _ = fs::remove_dir(folder);
}

pub fn background_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

pub fn system_tool(name: &str) -> PathBuf {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    PathBuf::from(root).join("System32").join(name)
}

pub fn run(command: &mut Command, cancel: &AtomicBool) -> Result<Vec<u8>, String> {
    let (status, output) = output_of(command, cancel)?;
    status
        .success()
        .then_some(output)
        .ok_or_else(|| status.to_string())
}

fn output_of(command: &mut Command, cancel: &AtomicBool) -> Result<(ExitStatus, Vec<u8>), String> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|err| err.to_string())?;
    // Closing the app also ends a download in progress. The next one resumes it.
    #[cfg(windows)]
    let _job = windows::Job::holding(&child);
    // These tools print a few lines at most, so the pipe cannot fill up meanwhile.
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|err| err.to_string())? {
            break status;
        }
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("已取消".to_string());
        }
        thread::sleep(Duration::from_millis(50));
    };
    let mut output = Vec::new();
    if let Some(mut stdout) = child.stdout.take() {
        let _ = stdout.read_to_end(&mut output);
    }
    Ok((status, output))
}

/// The sources with the fastest first, from a few seconds of download each.
fn by_speed<'a>(urls: &[&'a str], cancel: &AtomicBool) -> Vec<&'a str> {
    if urls.len() < 2 {
        return urls.to_vec();
    }
    let speed = |url: &str| {
        // curl reports the speed also when the time limit ends the download.
        let command = &mut background_command(system_tool("curl.exe"));
        command
            .args(["-L", "--fail", "--silent", "--max-time", "4", "-r"])
            .args(["0-30000000", "-o", "NUL", "-w", "%{speed_download}"])
            .arg(url);
        let output = output_of(command, cancel).map_or(Vec::new(), |(_, output)| output);
        let text = String::from_utf8_lossy(&output).into_owned();
        text.trim().parse::<f64>().unwrap_or(0.) as u64
    };
    let mut ranked: Vec<_> = urls.iter().map(|url| (speed(url), *url)).collect();
    ranked.sort_by_key(|(speed, _)| std::cmp::Reverse(*speed));
    ranked.into_iter().map(|(_, url)| url).collect()
}

/// Downloads one file, resuming a partial one, and checks it before use.
pub fn fetch(folder: &Path, part: &Part, cancel: &AtomicBool) -> Result<PathBuf, String> {
    let done = folder.join(part.file);
    if size(&done) == part.bytes {
        return Ok(done);
    }
    let partial = folder.join(format!("{}.part", part.file));
    if size(&partial) < part.bytes {
        // Every source serves the same bytes, so the next one continues a partial file.
        let complete = by_speed(part.urls, cancel).into_iter().any(|url| {
            !cancel.load(Ordering::Relaxed)
                && run(
                    background_command(system_tool("curl.exe"))
                        .args(["-L", "--fail", "--silent", "--retry", "5"])
                        .args(["--connect-timeout", "20", "--speed-limit", "1000"])
                        .args(["--speed-time", "60", "-C", "-", "-o"])
                        .arg(&partial)
                        .arg(url),
                    cancel,
                )
                .is_ok()
        });
        if !complete {
            return Err("下载中断，请检查网络后重试，会接着已下载的部分继续".to_string());
        }
    }
    let listing = run(
        background_command(system_tool("certutil.exe"))
            .arg("-hashfile")
            .arg(&partial)
            .arg("SHA256"),
        cancel,
    )?;
    let matches = String::from_utf8_lossy(&listing)
        .lines()
        .any(|line| line.replace(' ', "").eq_ignore_ascii_case(part.sha256));
    if !matches {
        let _ = fs::remove_file(&partial);
        return Err("下载的文件校验失败，已删除，请重试".to_string());
    }
    fs::rename(&partial, &done).map_err(|err| err.to_string())?;
    Ok(done)
}

#[cfg(windows)]
pub mod windows {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;
    use std::process::Child;

    #[repr(C)]
    #[derive(Default)]
    struct MemoryStatus {
        length: u32,
        load: u32,
        total_physical: u64,
        free_physical: u64,
        rest: [u64; 5],
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobLimits {
        process_time: i64,
        job_time: i64,
        flags: u32,
        min_working_set: usize,
        max_working_set: usize,
        active_processes: u32,
        affinity: usize,
        priority: u32,
        scheduling: u32,
        io: [u64; 6],
        process_memory: usize,
        job_memory: usize,
        peak_process_memory: usize,
        peak_job_memory: usize,
    }

    const EXTENDED_LIMITS: i32 = 9;
    const KILL_ON_JOB_CLOSE: u32 = 0x2000;
    const PRIORITY_CLASS: u32 = 0x20;
    const BELOW_NORMAL: u32 = 0x4000;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalMemoryStatusEx(status: *mut MemoryStatus) -> i32;
        fn CreateJobObjectW(security: *const c_void, name: *const u16) -> *mut c_void;
        fn SetInformationJobObject(
            job: *mut c_void,
            class: i32,
            limits: *const c_void,
            length: u32,
        ) -> i32;
        fn AssignProcessToJobObject(job: *mut c_void, process: *mut c_void) -> i32;
        fn CloseHandle(handle: *mut c_void) -> i32;
    }

    pub fn memory() -> Option<(u64, u64)> {
        let mut status = MemoryStatus {
            length: size_of::<MemoryStatus>() as u32,
            ..MemoryStatus::default()
        };
        // SAFETY: `status` is a valid MEMORYSTATUSEX with its length set.
        (unsafe { GlobalMemoryStatusEx(&mut status) } != 0)
            .then_some((status.total_physical >> 20, status.free_physical >> 20))
    }

    /// Ends the child when this program ends, even after a crash.
    pub struct Job(*mut c_void);

    // SAFETY: the handle is only stored and closed.
    unsafe impl Send for Job {}

    impl Job {
        pub fn holding(child: &Child) -> Option<Job> {
            let limits = JobLimits {
                flags: KILL_ON_JOB_CLOSE | PRIORITY_CLASS,
                priority: BELOW_NORMAL,
                ..JobLimits::default()
            };
            // SAFETY: the struct matches JOBOBJECT_EXTENDED_LIMIT_INFORMATION, and `child`
            // keeps its process handle open for the call.
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if handle.is_null() {
                    return None;
                }
                let job = Job(handle);
                let ready = SetInformationJobObject(
                    handle,
                    EXTENDED_LIMITS,
                    (&raw const limits).cast(),
                    size_of::<JobLimits>() as u32,
                ) != 0
                    && AssignProcessToJobObject(handle, child.as_raw_handle()) != 0;
                ready.then_some(job)
            }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: the handle came from CreateJobObjectW and is closed once.
            unsafe { CloseHandle(self.0) };
        }
    }

    #[test]
    fn job_limits_match_the_windows_layout() {
        assert_eq!(size_of::<JobLimits>(), 144);
        assert_eq!(size_of::<MemoryStatus>(), 64);
        assert!(memory().is_some_and(|(total, free)| total > free && free > 0));
    }
}
