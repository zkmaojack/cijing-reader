use crate::{FILES, PROGRAM, models, options, prefers_english, set_theme, system};
use cpui::{App, AppControl, Ui, Window};
use std::path::{Path, PathBuf};
use std::{env, fs};

enum Page {
    Ask,
    InUse,
    Done,
}

struct Uninstall {
    folder: PathBuf,
    delete_articles: bool,
    page: Page,
    english: bool,
    themed: bool,
}

/// A running program cannot delete itself, so the window runs from a copy in the temp folder.
pub fn run() -> Result<(), String> {
    let args: Vec<_> = env::args_os().collect();
    let folder = match args.iter().position(|arg| arg == "--from") {
        Some(at) => PathBuf::from(args.get(at + 1).ok_or("--from needs a folder")?),
        None => {
            let exe = env::current_exe().map_err(|err| err.to_string())?;
            let temp = env::temp_dir().join(format!("yujie-uninstall-{}", std::process::id()));
            fs::create_dir_all(&temp).map_err(|err| err.to_string())?;
            let copy = temp.join("uninstall.exe");
            fs::copy(&exe, &copy).map_err(|err| err.to_string())?;
            std::process::Command::new(copy)
                .current_dir(&temp)
                .arg("--from")
                .arg(exe.parent().ok_or("no folder")?)
                .spawn()
                .map_err(|err| err.to_string())?;
            return Ok(());
        }
    };
    let english = prefers_english();
    let title = if english {
        "Uninstall Yujie Reader"
    } else {
        "卸载语界精读"
    };
    let app = Uninstall {
        folder,
        delete_articles: false,
        page: Page::Ask,
        english,
        themed: false,
    };
    cpui::run(options(title, 520, 380), app).map_err(|err| err.to_string())
}

/// Removes only what the installer and the program wrote. Returns `false`, with nothing
/// changed, while the program is open.
fn remove(folder: &Path, delete_articles: bool) -> bool {
    let program = folder.join(PROGRAM);
    if program.exists() && fs::remove_file(&program).is_err() {
        return false;
    }
    for file in FILES {
        let _ = fs::remove_file(folder.join(file));
    }
    models::remove(&folder.join("ai"));
    // Stays when it holds anything else.
    let _ = fs::remove_dir(folder);
    if system::registered_folder().is_none_or(|registered| registered == folder) {
        system::remove_shortcuts();
        system::unregister();
    }
    if delete_articles && let Some(data) = models::data_dir() {
        let _ = fs::remove_dir_all(data);
    }
    true
}

impl App for Uninstall {
    fn update(&mut self, app: &mut AppControl<'_>) {
        if app.windows().is_empty() {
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
        }
        let english = self.english;
        let tr = |zh: &'static str, en: &'static str| if english { en } else { zh };
        let (_, height) = ui.window_size();
        ui.column().w_fill().h(height).p(24).gap(14).children(|ui| {
            if matches!(self.page, Page::Done) {
                ui.heading(tr("语界精读已卸载", "Yujie Reader was uninstalled"));
                if !self.delete_articles {
                    ui.text(tr(
                        "文章、历史和设置仍保存在这台电脑上，重新安装后可以继续使用。",
                        "Your articles, history and settings are still on this computer and will be there if you install again.",
                    ))
                    .muted()
                    .w_fill();
                }
                ui.spacer();
                ui.row().w_fill().justify_end().children(|ui| {
                    if ui.button(tr("关闭", "Close")).primary().clicked() {
                        ui.quit();
                    }
                });
                return;
            }
            ui.heading(tr("卸载语界精读？", "Uninstall Yujie Reader?"));
            ui.text(tr(
                "将删除下面文件夹中的程序和本地 AI 模型，文件夹里的其他文件不受影响。",
                "This removes the program and the local AI model from the folder below. Other files there are kept.",
            ))
            .w_fill();
            ui.text(self.folder.display()).muted().w_fill();
            ui.checkbox(
                &mut self.delete_articles,
                tr(
                    "同时删除我的文章、历史和设置（无法恢复）",
                    "Also delete my articles, history and settings (cannot be undone)",
                ),
            );
            if matches!(self.page, Page::InUse) {
                ui.alert(tr(
                    "语界精读正在运行。请先关闭它，再点“卸载”。",
                    "Yujie Reader is open. Close it, then choose Uninstall again.",
                ))
                .warning();
            }
            ui.spacer();
            ui.row().w_fill().gap(8).justify_end().children(|ui| {
                if ui.button(tr("取消", "Cancel")).outline().clicked() {
                    ui.quit();
                }
                if ui.button(tr("卸载", "Uninstall")).danger().clicked() {
                    self.page = if remove(&self.folder, self.delete_articles) {
                        Page::Done
                    } else {
                        Page::InUse
                    };
                    ui.request_repaint();
                }
            });
        });
    }
}
