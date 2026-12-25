use crate::{PROGRAM, models, options, prefers_english, set_theme, system};
use cpui::{App, AppControl, FileDialog, Ui, Waker, Window};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

/// Name, size and compressed bytes of each file.
const PAYLOAD: &[(&str, usize, &[u8])] = include!(concat!(env!("OUT_DIR"), "/payload.rs"));
const WEBVIEW_PAGE: &str = "https://developer.microsoft.com/microsoft-edge/webview2/";
/// Room for the program itself and a margin.
const PROGRAM_SPACE: u64 = 300_000_000;
/// How long an update waits for the program that started it to close.
const CLOSING_TIME: Duration = Duration::from_secs(20);

#[derive(Clone, Copy, PartialEq)]
enum Page {
    Folder,
    Model,
    Working,
    Done,
}

#[derive(Default)]
struct Status {
    /// The program is in place. Only the model may still be missing.
    program_ready: bool,
    finished: bool,
    error: Option<String>,
}

#[derive(Default)]
struct Shared {
    status: Mutex<Status>,
    cancel: AtomicBool,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Status> {
        self.status
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

struct Wizard {
    page: Page,
    folder: String,
    desktop: bool,
    /// Whether to download the local model.
    model: bool,
    problem: Option<String>,
    webview: bool,
    shared: Arc<Shared>,
    english: bool,
    themed: bool,
    /// Started by the program itself: replace it in its folder and open it again.
    updating: bool,
}

pub fn run() -> Result<(), String> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let english = match args.last().and_then(|arg| arg.to_str()) {
        Some("--en") => true,
        Some("--zh") => false,
        _ => prefers_english(),
    };
    let update = match &args[..] {
        [flag, folder, ..] if flag == "--update" => {
            Some(PathBuf::from(folder)).filter(|folder| folder.join(PROGRAM).is_file())
        }
        _ => None,
    };
    let updating = update.is_some();
    let previous = system::registered_folder().filter(|folder| folder.is_dir());
    let app = Wizard {
        page: Page::Folder,
        folder: update
            .or(previous)
            .unwrap_or_else(system::default_folder)
            .display()
            .to_string(),
        // An update does not bring back a shortcut that was deleted.
        desktop: !updating || system::has_desktop_shortcut(),
        model: !updating,
        problem: None,
        webview: system::has_webview(),
        shared: Arc::default(),
        english,
        themed: false,
        updating,
    };
    let title = if english {
        "Install Yujie Reader"
    } else {
        "安装语界精读"
    };
    cpui::run(options(title, 640, 600), app).map_err(|err| err.to_string())
}

const ALL_MODELS: u64 = models::DOWNLOAD_BYTES + models::SPEECH_BYTES;

fn downloaded(ai: &Path) -> u64 {
    models::downloaded(ai) + models::speech_downloaded(ai)
}

fn gigabytes(bytes: u64) -> String {
    format!("{:.1} GB", bytes as f64 / 1e9)
}

/// A folder of its own inside the chosen one, unless that is empty or holds Yujie Reader.
fn own_folder(chosen: &Path) -> PathBuf {
    let ours = |name: &str| name == PROGRAM || name.ends_with(".exe.WebView2");
    let keep = match fs::read_dir(chosen) {
        Err(_) => chosen.parent().is_some(),
        Ok(entries) => {
            let names: Vec<String> = entries
                .flatten()
                .map(|entry| entry.file_name().to_string_lossy().into_owned())
                .collect();
            chosen.parent().is_some() && names.is_empty() || names.iter().any(|name| ours(name))
        }
    };
    if keep {
        chosen.to_path_buf()
    } else {
        chosen.join("YujieReader")
    }
}

/// Replaces `target`, trying again until `deadline` while the old program is still closing.
fn replace(new: &Path, target: &Path, deadline: Instant) -> std::io::Result<()> {
    loop {
        match fs::rename(new, target) {
            Err(_) if Instant::now() < deadline => thread::sleep(Duration::from_millis(200)),
            result => return result,
        }
    }
}

fn write_program(
    folder: &Path,
    desktop: bool,
    english: bool,
    wait: Duration,
) -> Result<(), String> {
    let deadline = Instant::now() + wait;
    let mut total = 0;
    for (name, size, packed) in PAYLOAD {
        let data = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(packed, *size)
            .map_err(|_| "安装包已损坏，请重新下载".to_string())?;
        total += data.len() as u64;
        let target = folder.join(name);
        // Written aside and renamed, so a failed update leaves the old program working.
        let writing = folder.join(format!("{name}.new"));
        fs::write(&writing, data).map_err(|err| err.to_string())?;
        if let Err(error) = replace(&writing, &target, deadline) {
            let _ = fs::remove_file(writing);
            return Err(if target.exists() {
                let hint = if english {
                    "Yujie Reader is open. Close it, then try again."
                } else {
                    "语界精读正在运行。请先关闭它，再点“重试”。"
                };
                hint.to_string()
            } else {
                error.to_string()
            });
        }
    }
    system::create_shortcuts(&folder.join(PROGRAM), desktop).map_err(|err| err.to_string())?;
    system::register(folder, total).map_err(|err| err.to_string())
}

impl Wizard {
    fn tr(&self, zh: &'static str, en: &'static str) -> &'static str {
        if self.english { en } else { zh }
    }

    fn check_folder(&mut self) {
        let folder = PathBuf::from(self.folder.trim());
        self.problem = if !folder.is_absolute() {
            Some(self.tr(
                "请输入完整路径，例如 D:\\YujieReader",
                "Enter a full path, such as D:\\YujieReader",
            ))
        } else if !models::writable(&folder) {
            Some(self.tr(
                "无法写入这个文件夹，请换一个位置。",
                "This folder cannot be written to. Choose another one.",
            ))
        } else {
            self.folder = folder.display().to_string();
            self.page = Page::Model;
            None
        }
        .map(str::to_string);
    }

    fn start(&mut self, waker: Waker) {
        let folder = PathBuf::from(&self.folder);
        let ai = folder.join("ai");
        let missing = if self.model {
            ALL_MODELS - downloaded(&ai)
        } else {
            0
        };
        let needed = missing + PROGRAM_SPACE;
        if let Some(free) = system::free_space(&folder)
            && free < needed
        {
            self.problem = Some(format!(
                "{} {}，{} {}",
                self.tr("磁盘空间不足，需要", "Not enough disk space. Needed:"),
                gigabytes(needed),
                self.tr("剩余", "free:"),
                gigabytes(free)
            ));
            return;
        }
        self.problem = None;
        self.page = Page::Working;
        let shared = Arc::new(Shared::default());
        self.shared = shared.clone();
        let (desktop, english, model) = (self.desktop, self.english, self.model);
        let updating = self.updating;
        thread::spawn(move || {
            let wait = if updating {
                CLOSING_TIME
            } else {
                Duration::ZERO
            };
            let result = write_program(&folder, desktop, english, wait).and_then(|()| {
                shared.lock().program_ready = true;
                waker.wake();
                if model {
                    models::install(&ai, &shared.cancel)
                        .and_then(|()| models::install_speech(&ai, &shared.cancel))
                } else {
                    Ok(())
                }
            });
            let mut status = shared.lock();
            status.finished = result.is_ok();
            status.error = result.err();
            drop(status);
            waker.wake();
        });
    }

    fn folder_page(&mut self, ui: &mut Ui<'_>) {
        ui.text(self.tr("安装到哪里？", "Where should it go?"))
            .font_semibold();
        ui.row().w_fill().gap(8).children(|ui| {
            let label = self.tr("安装文件夹", "Install folder");
            ui.text_input(&mut self.folder).w_fill().aria_label(label);
            if ui.button(self.tr("浏览…", "Browse…")).outline().clicked() {
                let start = Path::new(&self.folder)
                    .ancestors()
                    .find(|path| path.is_dir());
                let mut dialog = FileDialog::open_folder()
                    .title(self.tr("选择安装文件夹", "Choose the install folder"));
                if let Some(start) = start {
                    dialog = dialog.directory(start);
                }
                ui.show_file_dialog("folder", dialog);
            }
        });
        if let Some([path]) = ui.file_dialog_result("folder") {
            self.folder = own_folder(path).display().to_string();
            self.problem = None;
        }
        if let Some(free) = system::free_space(Path::new(self.folder.trim())) {
            ui.text(format_args!(
                "{} {}",
                self.tr("这个磁盘剩余", "Free on this disk:"),
                gigabytes(free)
            ))
            .text_sm()
            .muted();
        }
        let label = self.tr("在桌面创建快捷方式", "Create a desktop shortcut");
        ui.checkbox(&mut self.desktop, label);
        ui.text(self.tr(
            "文章和设置保存在你的 Windows 用户文件夹中，更新或更换安装位置都不会丢失。如果用过旧的便携版，把安装文件夹选为旧程序所在的文件夹，首次打开会带入原来的文章。",
            "Articles and settings are kept in your Windows user folder, so updating or moving the program does not lose them. If you used an older portable version, choose the folder that holds it and your articles are brought over on first start.",
        ))
        .text_sm()
        .muted()
        .w_fill();
        if !self.webview {
            ui.alert(self.tr(
                "这台电脑缺少 Microsoft Edge WebView2，安装后需要它才能显示编辑界面。",
                "Microsoft Edge WebView2 is missing. The editor needs it.",
            ))
            .warning();
            if ui
                .button(self.tr("打开微软下载页面", "Open Microsoft's download page"))
                .outline()
                .clicked()
            {
                let _ = models::background_command("explorer")
                    .arg(WEBVIEW_PAGE)
                    .spawn();
            }
        }
    }

    fn model_page(&mut self, ui: &mut Ui<'_>) {
        ui.text(self.tr("本地 AI 模型", "Local AI model"))
            .font_semibold();
        ui.text(self.tr(
            "模型按句子意思选择中文释义，并朗读没有录音的单词。免费，在本机运行，文章不会上传。",
            "The models choose definitions that fit each sentence and speak words without a recording. They are free and run on this computer. Articles are not uploaded.",
        ))
        .text_sm()
        .muted()
        .w_fill();
        let ai = Path::new(&self.folder).join("ai");
        let installed = models::installed(&ai) && models::speech_installed(&ai);
        let size = gigabytes(ALL_MODELS);
        let label = if installed {
            self.tr(
                "释义模型和 AI 语音（已安装）",
                "Definitions and AI voice (installed)",
            )
            .to_string()
        } else if self.english {
            format!("Definitions and AI voice, {size} download (recommended)")
        } else {
            format!("释义模型和 AI 语音，下载 {size}（推荐）")
        };
        ui.radio(&mut self.model, true, label);
        ui.row().pl(26).w_fill().children(|ui| {
            ui.text(self.tr(
                "8 GB 内存、核显即可运行，不需要独立显卡。",
                "Runs with 8 GB of memory and integrated graphics.",
            ))
            .text_sm()
            .muted()
            .w_fill();
        });
        let label = self.tr("暂不安装，只用内置词典", "Not now, use the dictionary only");
        ui.radio(&mut self.model, false, label);
        if let Some((total, _)) = models::memory()
            && total < 7_000
        {
            ui.alert(self.tr(
                "这台电脑内存不足 8 GB，建议只用内置词典。",
                "This computer has less than 8 GB of memory. The dictionary alone is the better choice.",
            ))
            .warning();
        }
        ui.text(self.tr(
            "释义模型 Hy-MT3-1.8B 由腾讯混元提供，语音模型为 Kokoro-82M，均为 Apache 2.0 许可。本软件与它们没有从属关系。",
            "Hy-MT3-1.8B is by Tencent Hunyuan and the voice is Kokoro-82M, both under Apache 2.0. This app is not affiliated with either.",
        ))
        .text_sm()
        .muted()
        .w_fill();
    }

    fn working_page(&mut self, ui: &mut Ui<'_>) {
        let (program_ready, finished, error) = {
            let status = self.shared.lock();
            (status.program_ready, status.finished, status.error.clone())
        };
        if finished {
            self.page = Page::Done;
            if self.updating {
                self.open_program();
                ui.quit();
            }
            ui.request_repaint();
            return;
        }
        let title = if program_ready {
            self.tr(
                "程序已安装，正在下载模型",
                "Installed. Downloading the model",
            )
        } else if self.updating {
            self.tr(
                "正在更新，完成后会自动打开",
                "Updating. The app opens when this is done",
            )
        } else {
            self.tr("正在安装程序", "Installing the program")
        };
        ui.text(title).font_semibold();
        if self.model && program_ready {
            let ai = Path::new(&self.folder).join("ai");
            let (done, total) = (downloaded(&ai), ALL_MODELS);
            ui.progress(done as f64 / total as f64)
                .aria_label(self.tr("下载进度", "Download progress"));
            let note = if done >= total {
                self.tr("正在校验文件…", "Checking the files…").to_string()
            } else {
                format!("{} / {}", gigabytes(done), gigabytes(total))
            };
            ui.text(note).text_sm().muted().tabular_nums(true);
        }
        match error {
            Some(error) => {
                ui.alert(error).danger();
            }
            None => ui.request_repaint_after(Duration::from_millis(300)),
        }
    }

    fn open_program(&self) {
        let _ = std::process::Command::new(Path::new(&self.folder).join(PROGRAM))
            .current_dir(&self.folder)
            .spawn();
    }

    fn done_page(&mut self, ui: &mut Ui<'_>) {
        ui.text(self.tr("安装完成", "Installation complete"))
            .font_semibold();
        ui.text(&self.folder).muted().w_fill();
        if !models::installed(&Path::new(&self.folder).join("ai")) {
            ui.text(self.tr(
                "没有安装本地模型，释义使用内置词典。以后可以在软件的设置里下载。",
                "No local model was installed, so the dictionary is used. You can download one later in the app's settings.",
            ))
            .w_fill();
        }
    }

    fn buttons(&mut self, ui: &mut Ui<'_>) {
        let failed = self.shared.lock().error.is_some();
        let program_ready = self.shared.lock().program_ready;
        match self.page {
            Page::Folder => {
                if ui.button(self.tr("取消", "Cancel")).outline().clicked() {
                    ui.quit();
                }
                if ui.button(self.tr("下一步", "Next")).primary().clicked() {
                    self.check_folder();
                    ui.request_repaint();
                }
            }
            Page::Model => {
                if ui.button(self.tr("上一步", "Back")).outline().clicked() {
                    self.page = Page::Folder;
                    self.problem = None;
                    ui.request_repaint();
                }
                if ui.button(self.tr("安装", "Install")).primary().clicked() {
                    self.start(ui.waker());
                    ui.request_repaint();
                }
            }
            Page::Working if failed => {
                if program_ready {
                    let label = self.tr("以后再下载", "Download later");
                    if ui.button(label).outline().clicked() {
                        self.page = Page::Done;
                        ui.request_repaint();
                    }
                } else if ui.button(self.tr("上一步", "Back")).outline().clicked() {
                    self.page = Page::Folder;
                    ui.request_repaint();
                }
                if ui.button(self.tr("重试", "Retry")).primary().clicked() {
                    self.start(ui.waker());
                    ui.request_repaint();
                }
            }
            Page::Working => {
                let label = self.tr("停止下载", "Stop download");
                if ui
                    .button(label)
                    .outline()
                    .disabled(!program_ready)
                    .clicked()
                {
                    self.shared.cancel.store(true, Ordering::Relaxed);
                }
            }
            Page::Done => {
                if ui.button(self.tr("关闭", "Close")).outline().clicked() {
                    ui.quit();
                }
                let label = self.tr("打开语界精读", "Open Yujie Reader");
                if ui.button(label).primary().clicked() {
                    self.open_program();
                    ui.quit();
                }
            }
        }
    }
}

impl App for Wizard {
    fn update(&mut self, app: &mut AppControl<'_>) {
        if app.windows().is_empty() {
            // Also ends a download. The next run continues it.
            self.shared.cancel.store(true, Ordering::Relaxed);
            app.quit();
        }
    }

    fn close_requested(&mut self, _: Window) -> bool {
        true
    }

    fn ui(&mut self, ui: &mut Ui<'_>) {
        if !self.themed {
            self.themed = true;
            set_theme(ui);
            if self.updating {
                self.start(ui.waker());
            }
        }
        let (_, height) = ui.window_size();
        ui.column().w_fill().h(height).gap(0).children(|ui| {
            ui.row()
                .w_fill()
                .px(24)
                .py(16)
                .gap(8)
                .items_center()
                .children(|ui| {
                    ui.heading(self.tr("语界精读", "Yujie Reader"));
                    ui.text(concat!("v", env!("CARGO_PKG_VERSION"))).muted();
                    ui.spacer();
                    if ui.button(self.tr("English", "中文")).ghost().clicked() {
                        self.english = !self.english;
                        ui.request_repaint();
                    }
                });
            ui.separator();
            ui.scroll()
                .w_fill()
                .h(height - 138.)
                .p(24)
                .gap(12)
                .children(|ui| {
                    match self.page {
                        Page::Folder => self.folder_page(ui),
                        Page::Model => self.model_page(ui),
                        Page::Working => self.working_page(ui),
                        Page::Done => self.done_page(ui),
                    }
                    if let Some(problem) = &self.problem {
                        ui.alert(problem).danger();
                    }
                });
            ui.separator();
            ui.row()
                .w_fill()
                .px(24)
                .py(14)
                .gap(8)
                .justify_end()
                .children(|ui| self.buttons(ui));
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_with_other_files_gets_a_subfolder() {
        let root = std::env::temp_dir().join(format!("yujie-setup-{}", std::process::id()));
        fs::create_dir_all(root.join("empty")).unwrap();
        fs::create_dir_all(root.join("old/yujie-reader-v1.4.1-windows.exe.WebView2")).unwrap();
        assert_eq!(own_folder(&root), root.join("YujieReader"));
        assert_eq!(own_folder(&root.join("empty")), root.join("empty"));
        assert_eq!(own_folder(&root.join("old")), root.join("old"));
        assert_eq!(own_folder(&root.join("new")), root.join("new"));
        assert_eq!(
            own_folder(Path::new("C:\\")),
            Path::new("C:\\").join("YujieReader")
        );
        fs::remove_dir_all(root).unwrap();
    }
}
