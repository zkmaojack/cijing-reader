//! CPUI owns the native window, the command bar and the settings panel. The
//! child WebView keeps the editor, print layout, dictionary and draft state in
//! one document. The panel shows a copy of that state and sends changes back, so
//! there is only ever one owner of the settings.
use super::update::{self, Problem, State, Updater};
use super::{app_temp_dir, background_command, json_bool, json_escape, json_string};
use cpui::{
    App, AppControl, Appearance, Bitmap, Color, FileDialog, FileDialogOutcome, Options, Theme, Ui,
    Waker, Window,
};
use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::rc::Rc;
use std::time::{Duration, Instant};
use wry::dpi::{PhysicalPosition, PhysicalSize};
use wry::{Rect, WebContext, WebView, WebViewBuilder};

pub const TITLE: &str = "语界精读 · Yujie Reader";
const CLOSE_TIMEOUT: Duration = Duration::from_secs(2);
/// Ignore echoes from the page for this long after an edit in the panel, or a
/// slider would jump back while it is being dragged.
const ECHO_DELAY: Duration = Duration::from_millis(350);
const PANEL_WIDTH: f32 = 290.;
const NARROW: f32 = 760.;

#[derive(Clone, Copy, Default)]
enum Closing {
    #[default]
    Idle,
    Waiting(Instant),
    Saved,
    Discarded,
}

#[derive(Debug, PartialEq, Eq)]
enum UpdateAction {
    Wait,
    Cancel,
    ExitWithoutInstalling,
    Install,
}

impl Closing {
    fn may_exit(self, now: Instant) -> bool {
        match self {
            Self::Idle => false,
            Self::Waiting(deadline) => now >= deadline,
            Self::Saved | Self::Discarded => true,
        }
    }

    fn update_action(self, now: Instant) -> UpdateAction {
        match self {
            Self::Waiting(deadline) if now < deadline => UpdateAction::Wait,
            Self::Idle | Self::Waiting(_) => UpdateAction::Cancel,
            Self::Discarded => UpdateAction::ExitWithoutInstalling,
            Self::Saved => UpdateAction::Install,
        }
    }
}

/// What the page last reported.
#[derive(Clone, Default)]
struct Page {
    ready: bool,
    dark: bool,
    english: bool,
    modal: bool,
    /// The part the guided tour points at: `history`, `actions`, `reading`, `layout`, `paper`,
    /// `app` or empty.
    tour: String,
    pdf_busy: bool,
    docx_busy: bool,
    grades: Vec<(String, String)>,
    grade_note: String,
    context_note: String,
    /// Label of the download button, or empty when there is nothing to download.
    context_action: String,
    speech_note: String,
    /// Like `context_action`, for the voice.
    speech_action: String,
    layout: Layout,
}

#[derive(Clone, Default)]
struct Layout {
    grade: String,
    preset: String,
    font_scale: f64,
    line_height: f64,
    english_size: f64,
    ipa_size: f64,
    zh_size: f64,
    word_spacing: f64,
    page_size: String,
    orientation: String,
    margin_preset: String,
    /// Top, bottom, left, right.
    margins: [f64; 4],
    page_width: f64,
    page_height: f64,
    guides: bool,
    context_gloss: bool,
}

impl Page {
    fn parse(json: &str) -> Option<Page> {
        let text = |key| json_string(json, key);
        let flag = |key| json_bool(json, key);
        let number = |key| json_string(json, key).map(|value| value.parse().unwrap_or(0.));
        Some(Page {
            ready: true,
            dark: flag("dark")?,
            english: flag("english")?,
            modal: flag("modal")?,
            tour: text("tour")?,
            pdf_busy: flag("pdfBusy")?,
            docx_busy: flag("docxBusy")?,
            grades: text("grades")?
                .lines()
                .filter_map(|line| line.split_once('\t'))
                .map(|(code, label)| (code.to_string(), label.to_string()))
                .collect(),
            grade_note: text("gradeNote")?,
            context_note: text("contextNote")?,
            context_action: text("contextAction")?,
            speech_note: text("speechNote")?,
            speech_action: text("speechAction")?,
            layout: Layout {
                grade: text("grade")?,
                preset: text("layoutPreset")?,
                font_scale: number("fontScale")?,
                line_height: number("lineHeight")?,
                english_size: number("englishSize")?,
                ipa_size: number("ipaSize")?,
                zh_size: number("zhSize")?,
                word_spacing: number("wordSpacing")?,
                page_size: text("pageSize")?,
                orientation: text("orientation")?,
                margin_preset: text("marginPreset")?,
                margins: [
                    number("marginTop")?,
                    number("marginBottom")?,
                    number("marginLeft")?,
                    number("marginRight")?,
                ],
                page_width: number("customPageWidth")?,
                page_height: number("customPageHeight")?,
                guides: flag("showMargins")?,
                context_gloss: flag("contextGloss")?,
            },
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Format {
    Pdf,
    Docx,
}

impl Format {
    fn parse(name: &str) -> Option<Format> {
        match name {
            "pdf" => Some(Format::Pdf),
            "docx" => Some(Format::Docx),
            _ => None,
        }
    }

    fn extension(self) -> &'static str {
        match self {
            Format::Pdf => "pdf",
            Format::Docx => "docx",
        }
    }
}

#[derive(Debug, PartialEq)]
enum Request {
    /// Ask where to save, suggesting this file name.
    Choose(Format, String),
    /// Move this generated file to the chosen place.
    Save(Format, String),
    OpenFile(Format),
    OpenFolder(Format),
}

impl Request {
    fn parse(message: &str) -> Option<Request> {
        let (name, rest) = message.split_once(':')?;
        let (format, value) = rest.split_once(':').unwrap_or((rest, ""));
        let format = Format::parse(format)?;
        let plain = !value.is_empty()
            && !value.contains(['/', '\\', ':'])
            && !value.chars().any(char::is_control)
            && value.ends_with(&format!(".{}", format.extension()));
        match name {
            "export-choose" if plain => Some(Request::Choose(format, value.into())),
            "export-save" if plain => Some(Request::Save(format, value.into())),
            "open-file" => Some(Request::OpenFile(format)),
            "open-folder" => Some(Request::OpenFolder(format)),
            _ => None,
        }
    }
}

/// Everything the IPC handler and the window share.
#[derive(Clone, Default)]
struct Shared {
    page: Rc<RefCell<Page>>,
    requests: Rc<RefCell<Vec<Request>>>,
    closing: Rc<Cell<Closing>>,
    failed: Rc<Cell<bool>>,
}

impl Shared {
    fn receive(&self, message: &str) {
        if let Some(json) = message.strip_prefix("state:") {
            match Page::parse(json) {
                Some(page) => *self.page.borrow_mut() = page,
                None => eprintln!("Invalid page state"),
            }
            return;
        }
        match message {
            "close:saved" | "close:failed" if matches!(self.closing.get(), Closing::Waiting(_)) => {
                self.closing.set(if message == "close:saved" {
                    Closing::Saved
                } else {
                    eprintln!("Draft save failed, cancelling close");
                    Closing::Idle
                })
            }
            "close:discard" => self.closing.set(Closing::Discarded),
            _ => match Request::parse(message) {
                Some(request) => self.requests.borrow_mut().push(request),
                None => eprintln!("Unknown or unexpected desktop IPC message"),
            },
        }
    }
}

struct Desktop {
    url: String,
    /// Fixed folder for drafts and settings, so reinstalling elsewhere keeps them.
    web: WebContext,
    view: Option<WebView>,
    bounds: Option<[u32; 4]>,
    shared: Shared,
    wake: Option<Waker>,
    retry_at: Option<Instant>,
    /// What the panel edits. Refreshed from the page unless it was just edited.
    layout: Layout,
    edited_at: Option<Instant>,
    fonts_open: bool,
    /// `None` follows the window width.
    panel: Option<bool>,
    was_narrow: bool,
    themed: bool,
    tour_shown: String,
    choosing: Option<Format>,
    chosen: [Option<PathBuf>; 2],
    saved: [Option<PathBuf>; 2],
    updater: Updater,
    /// The answer last scrolled into view.
    update_shown: State,
    /// The checked installer to start once the article is saved.
    installing: Option<PathBuf>,
}

impl Desktop {
    fn place_editor(&mut self, ui: &Ui<'_>, top: f32, panel: f32) -> wry::Result<()> {
        let (width, height) = ui.window_size();
        let px = |n: f32| (n * ui.scale_factor()).round() as u32;
        // A minimized window reports no size.
        if width < 1. || height <= top {
            return Ok(());
        }
        let size = [px(width), px(height), px(top), px(panel)];
        if self.bounds == Some(size) {
            return Ok(());
        }
        let visible = size[3] < size[0];
        // Hidden views keep their last size, so the page does not reflow.
        let web_width = if visible { size[0] - size[3] } else { size[0] };
        let bounds = Rect {
            position: PhysicalPosition::new(0, size[2] as i32).into(),
            size: PhysicalSize::new(web_width, size[1] - size[2]).into(),
        };
        if let Some(view) = &self.view {
            view.set_bounds(bounds)?;
            view.set_visible(visible)?;
        } else {
            let origin = self.url.clone();
            let wake = ui.waker();
            self.wake = Some(wake.clone());
            let shared = self.shared.clone();
            self.view = Some(
                WebViewBuilder::new_with_web_context(&mut self.web)
                    .with_bounds(bounds)
                    .with_initialization_script(super::auth_script(&self.url))
                    .with_initialization_script("window.__CPUI_HOST__ = true;")
                    .with_clipboard(true)
                    .with_navigation_handler(move |url| {
                        url == "about:blank" || url.starts_with(&origin)
                    })
                    .with_ipc_handler(move |request| {
                        shared.receive(request.body());
                        wake.wake();
                    })
                    .build_as_child(ui)?,
            );
            let view = self.view.as_ref().unwrap();
            super::storage_host::prepare(view, &self.url)
                .map_err(|e| wry::Error::Io(std::io::Error::other(e.to_string())))?;
            view.load_url(&self.url)?;
        }
        self.bounds = Some(size);
        Ok(())
    }

    fn run_script(&self, script: &str) {
        if let Some(view) = &self.view
            && let Err(err) = view.evaluate_script(script)
        {
            eprintln!("Desktop action failed: {err}");
        }
    }

    fn reply(&self, format: Format, result: Result<Option<&PathBuf>, String>) {
        let body = match result {
            Ok(Some(path)) => format!(
                r#"{{"ok":true,"path":"{}"}}"#,
                json_escape(&path.to_string_lossy())
            ),
            Ok(None) => r#"{"ok":false}"#.to_string(),
            Err(error) => format!(r#"{{"ok":false,"error":"{}"}}"#, json_escape(&error)),
        };
        self.run_script(&format!(
            "window.desktopExport('{}', {body})",
            format.extension()
        ));
    }

    fn handle_requests(&mut self, ui: &mut Ui<'_>, english: bool) {
        let tr = |zh: &'static str, en: &'static str| if english { en } else { zh };
        if let Some(format) = self.choosing {
            let outcome = match ui.file_dialog_outcome("export") {
                None => None,
                Some(FileDialogOutcome::Chosen([path, ..])) => {
                    Some(Ok(Some(with_extension(path.clone(), format))))
                }
                Some(FileDialogOutcome::Unavailable) => Some(Err(tr(
                    "无法打开保存窗口",
                    "Could not open the save dialog",
                ))),
                Some(_) => Some(Ok(None)),
            };
            if let Some(outcome) = outcome {
                self.choosing = None;
                match outcome {
                    Ok(path) => {
                        self.chosen[format as usize] = path;
                        self.reply(format, Ok(self.chosen[format as usize].as_ref()));
                    }
                    Err(error) => self.reply(format, Err(error.into())),
                }
            }
        }
        let requests = std::mem::take(&mut *self.shared.requests.borrow_mut());
        for request in requests {
            match request {
                Request::Choose(format, name) => {
                    self.choosing = Some(format);
                    let kind = match format {
                        Format::Pdf => tr("PDF 文件", "PDF document"),
                        Format::Docx => tr("Word 文档", "Word document"),
                    };
                    let mut dialog = FileDialog::save_file()
                        .title(tr("选择保存位置", "Choose where to save"))
                        .file_name(name)
                        .filter(kind, &[format.extension()]);
                    if let Some(folder) = self
                        .saved
                        .iter()
                        .flatten()
                        .last()
                        .and_then(|path| path.parent())
                    {
                        dialog = dialog.directory(folder);
                    }
                    ui.show_file_dialog("export", dialog);
                }
                Request::Save(format, name) => {
                    let from = app_temp_dir().join(name);
                    let result = match self.chosen[format as usize].take() {
                        None => Err(tr("没有选择保存位置", "No save location was chosen").into()),
                        Some(to) => match std::fs::copy(&from, &to) {
                            Ok(_) => Ok(to),
                            Err(err) => Err(format!(
                                "{}{err}",
                                tr(
                                    "无法保存，文件可能正被其他程序打开。",
                                    "Could not save. The file may be open in another program. "
                                )
                            )),
                        },
                    };
                    let _ = std::fs::remove_file(&from);
                    match result {
                        Ok(path) => {
                            self.saved[format as usize] = Some(path);
                            self.reply(format, Ok(self.saved[format as usize].as_ref()));
                        }
                        Err(error) => self.reply(format, Err(error)),
                    }
                }
                Request::OpenFile(format) => {
                    if let Some(path) = &self.saved[format as usize] {
                        let _ = background_command("explorer").arg(path).spawn();
                    }
                }
                Request::OpenFolder(format) => {
                    use std::os::windows::process::CommandExt;
                    if let Some(path) = &self.saved[format as usize] {
                        let _ = background_command("explorer")
                            .raw_arg(format!("/select,\"{}\"", path.display()))
                            .spawn();
                    }
                }
            }
        }
    }

    fn command_bar(&mut self, ui: &mut Ui<'_>, page: &Page, locked: bool, open: bool) {
        let tr = |zh: &'static str, en: &'static str| if page.english { en } else { zh };
        let busy = page.pdf_busy || page.docx_busy;
        let mut click = None;
        let mut toggle = false;
        ui.row()
            .w_fill()
            .h(52)
            .px(12)
            .items_center()
            .gap(6)
            .children(|ui| {
                ui.heading(tr("语界精读", "Yujie Reader"));
                ui.spacer();
                group(ui, page.tour == "actions", |ui| {
                    if ui
                        .button(tr("新建", "New"))
                        .outline()
                        .disabled(locked)
                        .clicked()
                    {
                        click = Some("clearBtn");
                    }
                    group(ui, page.tour == "history", |ui| {
                        if ui
                            .button(tr("历史", "History"))
                            .outline()
                            .disabled(locked)
                            .clicked()
                        {
                            click = Some("historyBtn");
                        }
                    });
                    let panel = if open {
                        tr("收起设置", "Hide settings")
                    } else {
                        tr("设置", "Settings")
                    };
                    toggle = ui.button(panel).outline().disabled(locked).clicked();
                    let export = if busy {
                        tr("导出中…", "Exporting…")
                    } else {
                        tr("导出", "Export")
                    };
                    // Opens a menu in the page, because native popups would be behind it.
                    if ui
                        .button(export)
                        .primary()
                        .disabled(locked || busy)
                        .clicked()
                    {
                        click = Some("exportBtn");
                    }
                });
            });
        if toggle {
            self.panel = Some(!open);
            ui.request_repaint();
        }
        if let Some(id) = click {
            if self.was_narrow {
                // The settings cover the page in a narrow window.
                self.panel = None;
                ui.request_repaint();
            }
            self.click(id);
            // Arrow keys, Enter and typing now go to what just opened.
            if let Some(view) = &self.view
                && let Err(err) = view.focus()
            {
                eprintln!("Could not focus the page: {err}");
            }
        }
    }

    fn click(&self, id: &str) {
        self.run_script(&format!("document.getElementById('{id}').click()"));
    }

    fn settings(&mut self, ui: &mut Ui<'_>, page: &Page) {
        let tr = |zh: &'static str, en: &'static str| if page.english { en } else { zh };
        let mut edits: Vec<(&str, String)> = Vec::new();
        let l = &mut self.layout;
        let fonts_open = &mut self.fonts_open;
        let mut download = false;
        let mut download_speech = false;

        section(ui, tr("阅读", "Reading"), page.tour == "reading");
        choice(
            ui,
            tr("学生年级", "Student grade"),
            "grade",
            &mut l.grade,
            &page.grades,
            &mut edits,
        );
        ui.text(&page.grade_note).text_sm().muted().w_fill();
        if ui
            .checkbox(
                &mut l.context_gloss,
                tr("结合文章选释义", "Definitions that fit the article"),
            )
            .changed()
        {
            edits.push(("contextGloss", l.context_gloss.to_string()));
        }
        if !page.context_note.is_empty() {
            ui.text(&page.context_note).text_sm().muted().w_fill();
        }
        if !page.context_action.is_empty() && ui.button(&page.context_action).outline().clicked() {
            download = true;
        }
        if !page.speech_note.is_empty() {
            ui.text(&page.speech_note).text_sm().muted().w_fill();
        }
        if !page.speech_action.is_empty() && ui.button(&page.speech_action).outline().clicked() {
            download_speech = true;
        }
        ui.separator();

        section(ui, tr("排版", "Layout"), page.tour == "layout");
        let presets = options(&[
            ("compact", tr("紧凑排版", "Compact")),
            ("standard", tr("标准精读", "Standard")),
            ("large", tr("大字阅读", "Large")),
            ("extra", tr("超大字体", "Extra large")),
            ("custom", tr("自定义", "Custom")),
        ]);
        if choice(
            ui,
            tr("排版模板", "Layout preset"),
            "layoutPreset",
            &mut l.preset,
            &presets,
            &mut edits,
        ) && l.preset == "custom"
        {
            *fonts_open = true;
        }
        let scale = l.font_scale;
        let points = |value: f64| format!("{} pt", (value * scale / 50.).round() / 2.);
        slide(
            ui,
            tr("整体字号", "Font scale"),
            "fontScale",
            &mut l.font_scale,
            (75., 150., 5.),
            |v| format!("{v}%"),
            &mut edits,
        );
        slide(
            ui,
            tr("行间距", "Line spacing"),
            "lineHeight",
            &mut l.line_height,
            (1.45, 3.2, 0.05),
            |v| format!("{v:.2}"),
            &mut edits,
        );
        ui.collapsible(tr("字体细节", "Font details"))
            .open(fonts_open)
            .children(|ui| {
                ui.column().w_fill().gap(12).children(|ui| {
                    slide(
                        ui,
                        tr("英文大小", "English size"),
                        "englishSize",
                        &mut l.english_size,
                        (9., 24., 0.5),
                        points,
                        &mut edits,
                    );
                    slide(
                        ui,
                        tr("音标大小", "IPA size"),
                        "ipaSize",
                        &mut l.ipa_size,
                        (4., 16., 0.5),
                        points,
                        &mut edits,
                    );
                    slide(
                        ui,
                        tr("释义大小", "Definition size"),
                        "zhSize",
                        &mut l.zh_size,
                        (4., 17., 0.5),
                        points,
                        &mut edits,
                    );
                    slide(
                        ui,
                        tr("单词间距", "Word spacing"),
                        "wordSpacing",
                        &mut l.word_spacing,
                        (-0.5, 12., 0.5),
                        |v| format!("{v} pt"),
                        &mut edits,
                    );
                });
            });
        ui.separator();

        section(ui, tr("纸张", "Paper"), page.tour == "paper");
        let sizes = options(&[
            ("letter", "Letter 8.5 × 11 in"),
            ("a4", "A4 210 × 297 mm"),
            ("b5", "B5 176 × 250 mm"),
            ("a5", "A5 148 × 210 mm"),
            ("custom", tr("自定义", "Custom")),
        ]);
        choice(
            ui,
            tr("页面大小", "Page size"),
            "pageSize",
            &mut l.page_size,
            &sizes,
            &mut edits,
        );
        if l.page_size == "custom" {
            ui.row().w_fill().gap(10).children(|ui| {
                number(
                    ui,
                    tr("宽度 mm", "Width mm"),
                    "customPageWidth",
                    &mut l.page_width,
                    (90., 500.),
                    &mut edits,
                );
                number(
                    ui,
                    tr("高度 mm", "Height mm"),
                    "customPageHeight",
                    &mut l.page_height,
                    (120., 700.),
                    &mut edits,
                );
            });
        }
        let directions = options(&[
            ("portrait", tr("纵向", "Portrait")),
            ("landscape", tr("横向", "Landscape")),
        ]);
        choice(
            ui,
            tr("页面方向", "Orientation"),
            "orientation",
            &mut l.orientation,
            &directions,
            &mut edits,
        );
        let margins = options(&[
            ("20", tr("普通 · 20 mm", "Normal · 20 mm")),
            ("10", tr("窄 · 10 mm", "Narrow · 10 mm")),
            ("30", tr("宽 · 30 mm", "Wide · 30 mm")),
            ("custom", tr("自定义", "Custom")),
        ]);
        choice(
            ui,
            tr("页边距", "Margins"),
            "marginPreset",
            &mut l.margin_preset,
            &margins,
            &mut edits,
        );
        if l.margin_preset == "custom" {
            let [above, below, left, right] = &mut l.margins;
            ui.row().w_fill().gap(10).children(|ui| {
                number(
                    ui,
                    tr("上 mm", "Top mm"),
                    "marginTop",
                    above,
                    (0., 35.),
                    &mut edits,
                );
                number(
                    ui,
                    tr("下 mm", "Bottom mm"),
                    "marginBottom",
                    below,
                    (0., 35.),
                    &mut edits,
                );
            });
            ui.row().w_fill().gap(10).children(|ui| {
                number(
                    ui,
                    tr("左 mm", "Left mm"),
                    "marginLeft",
                    left,
                    (0., 35.),
                    &mut edits,
                );
                number(
                    ui,
                    tr("右 mm", "Right mm"),
                    "marginRight",
                    right,
                    (0., 35.),
                    &mut edits,
                );
            });
        }
        if ui
            .checkbox(&mut l.guides, tr("显示页边距辅助线", "Show margin guides"))
            .changed()
        {
            edits.push(("showMargins", l.guides.to_string()));
        }
        ui.separator();
        if ui
            .button(tr("恢复默认排版", "Reset layout"))
            .outline()
            .clicked()
        {
            self.run_script("document.getElementById('resetLayout').click()");
        }

        if download {
            self.run_script("document.getElementById('contextDownload').click()");
        }
        if download_speech {
            self.run_script("document.getElementById('speechDownload').click()");
        }
        for (id, value) in &edits {
            self.run_script(&format!(
                "window.desktopSet('{id}', \"{}\")",
                json_escape(value)
            ));
        }
        if !edits.is_empty() {
            self.edited_at = Some(Instant::now());
            ui.request_repaint_after(ECHO_DELAY);
        }
        // The tour scrolls to the end for the paper settings, and then for this part.
        if page.tour != "paper" {
            self.software(ui, page);
        }
    }

    fn software(&mut self, ui: &mut Ui<'_>, page: &Page) {
        let tr = |zh: &'static str, en: &'static str| if page.english { en } else { zh };
        ui.separator();
        section(ui, tr("软件", "App"), page.tour == "app");
        ui.row().w_fill().gap(6).children(|ui| {
            if ui.button(tr("English", "中文")).outline().clicked() {
                self.run_script(tr(
                    "YujieI18n.setLocale('en')",
                    "YujieI18n.setLocale('zh-Hans')",
                ));
            }
            let theme = if page.dark {
                tr("浅色", "Light")
            } else {
                tr("深色", "Dark")
            };
            if ui.button(theme).outline().clicked() {
                self.click("themeBtn");
            }
            if ui.button(tr("引导", "Guide")).outline().clicked() {
                self.click("tourBtn");
            }
        });
        ui.text(format_args!(
            "{} {}",
            tr("当前版本", "Version"),
            env!("CARGO_PKG_VERSION")
        ))
        .text_sm()
        .muted();
        let state = self.updater.state();
        match &state {
            State::Idle => {}
            State::Checking => {
                ui.text(tr("正在检查…", "Checking…")).text_sm().muted();
            }
            State::Latest => {
                ui.text(tr("已是最新版本。", "You have the latest version."))
                    .text_sm()
                    .w_fill();
            }
            State::Available(release) => {
                ui.text(format_args!(
                    "{} {}（{:.0} MB）",
                    tr("有新版本", "New version"),
                    release.version,
                    release.bytes as f64 / 1e6
                ))
                .font_semibold()
                .w_fill();
                if ui.button(tr("立即更新", "Update now")).primary().clicked() {
                    self.updater.download(release.clone());
                }
                if !release.notes.is_empty() {
                    ui.text(&release.notes).text_sm().w_fill();
                }
                ui.text(tr(
                    "更新时软件会保存文章并自动重新打开。文章、历史、设置和模型都会保留，当前文章在“历史”中。",
                    "The app saves your article and reopens by itself. Articles, history, settings and the model are kept. Your article will be in History.",
                ))
                .text_sm()
                .muted()
                .w_fill();
            }
            State::Downloading(release) => {
                ui.text(tr(
                    "正在下载，可以继续编辑…",
                    "Downloading. You can keep editing…",
                ))
                .text_sm()
                .w_fill();
                ui.progress(update::progress(release))
                    .aria_label(tr("更新下载进度", "Update download progress"));
            }
            State::Ready(_) => {
                ui.text(tr("正在保存并更新…", "Saving and updating…"))
                    .text_sm()
                    .w_fill();
            }
            State::Failed(problem) => {
                ui.alert(match problem {
                    Problem::Check => tr(
                        "暂时无法检查更新。请检查网络，稍后再试，或打开下载页面。",
                        "Could not check for updates. Check your connection and try again later, or open the download page.",
                    ),
                    Problem::Download => tr(
                        "下载没有完成，或文件不完整。当前版本不受影响。请重试，或打开下载页面。",
                        "The download did not finish or the file is damaged. This version still works. Try again, or open the download page.",
                    ),
                    Problem::NotSaved => tr(
                        "文章没有保存成功，已取消更新。请先复制文章，再重试。",
                        "The article could not be saved, so the update was cancelled. Copy your article, then try again.",
                    ),
                    Problem::Start => tr(
                        "无法启动安装程序。当前版本不受影响。请打开下载页面手动安装。",
                        "Could not start the installer. This version still works. Install from the download page instead.",
                    ),
                })
                .danger();
                if ui
                    .button(tr("打开下载页面", "Open the download page"))
                    .outline()
                    .clicked()
                {
                    let _ = background_command("explorer")
                        .arg(update::RELEASES_PAGE)
                        .spawn();
                }
            }
        }
        if matches!(state, State::Idle | State::Latest | State::Failed(_))
            && ui
                .button(tr("检查更新", "Check for updates"))
                .outline()
                .clicked()
        {
            self.updater.check();
        }
        if matches!(
            self.updater.state(),
            State::Checking | State::Downloading(_) | State::Ready(_)
        ) {
            ui.request_repaint_after(Duration::from_millis(200));
        }
    }

    /// Asks the page to save. The answer arrives in [`Shared::receive`].
    fn request_save(&self) {
        let (Some(view), Some(wake)) = (&self.view, &self.wake) else {
            return;
        };
        self.shared
            .closing
            .set(Closing::Waiting(Instant::now() + CLOSE_TIMEOUT));
        // A minimized window may not repaint. Wake App::update independently.
        let wake = wake.clone();
        std::thread::spawn(move || {
            std::thread::sleep(CLOSE_TIMEOUT);
            wake.wake();
        });
        if let Err(err) = view.evaluate_script("window.flushDraftForClose?.()") {
            eprintln!("Cannot request draft save: {err}");
        }
    }

    /// Starts the installer once the article is saved. Unlike closing the window, an update
    /// never goes on without that confirmation.
    fn continue_update(&mut self) {
        if self.installing.is_none() {
            return;
        }
        let closing = &self.shared.closing;
        let problem = match closing.get().update_action(Instant::now()) {
            UpdateAction::Wait => return,
            UpdateAction::ExitWithoutInstalling => {
                // Keep Discarded so App::update honors the user's explicit close.
                self.installing = None;
                return;
            }
            UpdateAction::Cancel => Problem::NotSaved,
            UpdateAction::Install => {
                let english = self.shared.page.borrow().english;
                let setup = self.installing.take().unwrap_or_default();
                match update::start(&setup, english) {
                    Ok(()) => return,
                    Err(error) => eprintln!("Could not start the update: {error}"),
                }
                Problem::Start
            }
        };
        self.installing = None;
        closing.set(Closing::Idle);
        self.updater.fail(problem);
    }
}

fn with_extension(path: PathBuf, format: Format) -> PathBuf {
    let matches = path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(format.extension()));
    if matches {
        return path;
    }
    let mut name = path.into_os_string();
    name.push(".");
    name.push(format.extension());
    name.into()
}

fn options(items: &[(&str, &str)]) -> Vec<(String, String)> {
    items
        .iter()
        .map(|(value, label)| (value.to_string(), label.to_string()))
        .collect()
}

type Edits = Vec<(&'static str, String)>;

/// A heading in the settings, filled while the tour explains that section.
fn section(ui: &mut Ui<'_>, title: &str, pointed_at: bool) {
    if !pointed_at {
        ui.text(title).font_semibold();
        return;
    }
    let theme = ui.theme();
    ui.row()
        .w_fill()
        .px(10)
        .py(6)
        .rounded(6)
        .bg(theme.accent)
        .text_color(theme.accent_foreground)
        .children(|ui| {
            ui.text(title).font_semibold();
        });
}

/// Buttons in the command bar, outlined while the tour explains them.
fn group(ui: &mut Ui<'_>, pointed_at: bool, children: impl FnOnce(&mut Ui<'_>)) {
    let accent = ui.theme().accent;
    let mut row = ui.row().items_center().gap(6);
    if pointed_at {
        row = row.rounded(6).ring(2, accent);
    }
    row.children(children);
}

fn choice(
    ui: &mut Ui<'_>,
    label: &str,
    id: &'static str,
    value: &mut String,
    options: &[(String, String)],
    edits: &mut Edits,
) -> bool {
    ui.column().w_fill().gap(5).children(|ui| {
        ui.text(label).text_sm();
        let changed = ui
            .select(value, options)
            .w_fill()
            .aria_label(label)
            .changed();
        if changed {
            edits.push((id, value.clone()));
        }
        changed
    })
}

fn slide(
    ui: &mut Ui<'_>,
    label: &str,
    id: &'static str,
    value: &mut f64,
    (min, max, step): (f64, f64, f64),
    show: impl Fn(f64) -> String,
    edits: &mut Edits,
) {
    ui.column().w_fill().gap(5).children(|ui| {
        ui.row().w_fill().children(|ui| {
            ui.text(label).text_sm();
            ui.spacer();
            ui.text(show(*value)).text_sm().muted().tabular_nums(true);
        });
        if ui
            .slider(value, min..=max)
            .step(step)
            .w_fill()
            .aria_label(label)
            .changed()
        {
            // Steps such as 0.05 are not exact in binary.
            *value = (*value * 100.).round() / 100.;
            edits.push((id, value.to_string()));
        }
    });
}

fn number(
    ui: &mut Ui<'_>,
    label: &str,
    id: &'static str,
    value: &mut f64,
    (min, max): (f64, f64),
    edits: &mut Edits,
) {
    ui.column().w_fill().gap(5).children(|ui| {
        ui.text(label).text_sm();
        if ui
            .number_input(value, min..=max)
            .w_fill()
            .aria_label(label)
            .changed()
        {
            edits.push((id, value.to_string()));
        }
    });
}

impl App for Desktop {
    fn close_requested(&mut self, _: Window) -> bool {
        let closing = self.shared.closing.get();
        if self.view.is_none() {
            return true;
        }
        if matches!(closing, Closing::Idle) {
            self.request_save();
            return false;
        }
        self.installing.is_none() && closing.may_exit(Instant::now())
    }

    fn update(&mut self, app: &mut AppControl<'_>) {
        self.continue_update();
        let closing = self.shared.closing.get();
        if app.windows().is_empty() || closing.may_exit(Instant::now()) {
            if matches!(closing, Closing::Waiting(_)) {
                eprintln!("Timed out waiting for draft save");
            }
            app.quit();
        }
    }

    fn ui(&mut self, ui: &mut Ui<'_>) {
        if !self.themed {
            self.themed = true;
            ui.set_themes(
                Theme::light().with_accent(Color::hex(0x0f766e)),
                Theme::dark().with_accent(Color::hex(0x2dd4bf)),
            );
        }
        let page = self.shared.page.borrow().clone();
        ui.set_appearance(if page.dark {
            Appearance::Dark
        } else {
            Appearance::Light
        });
        let (width, height) = ui.window_size();
        let narrow = width < NARROW;
        if narrow != self.was_narrow {
            self.was_narrow = narrow;
            self.panel = None;
        }
        // The page's own dialogs live inside the WebView, so it must stay visible.
        let closing = !matches!(self.shared.closing.get(), Closing::Idle);
        let locked = page.modal || closing || !page.ready;
        // The tour explains the settings beside the page, and lets the user try them.
        let explained = matches!(&*page.tour, "reading" | "layout" | "paper" | "app");
        let open = page.ready
            && (self.panel.unwrap_or(width >= 1000.) || explained)
            && !(narrow && page.modal);
        let top = 53.;
        let panel = match (open, narrow) {
            (false, _) => 0.,
            (true, true) => width,
            (true, false) => PANEL_WIDTH,
        };
        let now = Instant::now();
        if let Some(retry) = self.retry_at.filter(|at| *at > now) {
            ui.request_repaint_after(retry - now);
        } else if let Err(err) = self.place_editor(ui, top, panel) {
            if self.view.is_none() {
                eprintln!("WebView2 creation failed: {err}");
                self.shared.failed.set(true);
                ui.quit();
                return;
            }
            eprintln!("WebView2 resize failed, keeping current editor and retrying: {err}");
            let delay = Duration::from_millis(300);
            self.retry_at = Some(now + delay);
            ui.request_repaint_after(delay);
        } else {
            self.retry_at = None;
        }
        self.handle_requests(ui, page.english);
        // An open dialog or export is finished first.
        if !locked
            && !page.pdf_busy
            && !page.docx_busy
            && self.choosing.is_none()
            && self.installing.is_none()
            && let State::Ready(setup) = self.updater.state()
        {
            self.installing = Some(setup);
            self.request_save();
        }
        match self.edited_at {
            Some(at) if now - at < ECHO_DELAY => ui.request_repaint_after(ECHO_DELAY - (now - at)),
            _ => {
                self.edited_at = None;
                self.layout = page.layout.clone();
            }
        }

        ui.column().w_fill().gap(0).children(|ui| {
            ui.column().w_fill().h(top - 1.).children(|ui| {
                self.command_bar(ui, &page, locked, open);
            });
            ui.separator();
            if open {
                // Popups open inside this column, where the WebView cannot cover them.
                ui.row()
                    .w_fill()
                    .h(height - top)
                    .justify_end()
                    .children(|ui| {
                        let (_, area) = ui
                            .scroll()
                            .w(panel)
                            .h(height - top)
                            .p(16)
                            .gap(12)
                            .disabled(closing || locked && !explained)
                            .children_with_response(|ui| self.settings(ui, &page));
                        let answer = self.updater.state();
                        if self.update_shown != answer {
                            // The answer appears at the end, often below the visible part.
                            if !matches!(answer, State::Idle) {
                                ui.scroll_to_end(&area);
                            }
                            self.update_shown = answer;
                        }
                        if self.tour_shown != page.tour {
                            self.tour_shown.clone_from(&page.tour);
                            match &*page.tour {
                                "paper" | "app" => ui.scroll_to_end(&area),
                                "reading" | "layout" => ui.set_scroll_offset(&area, 0),
                                _ => {}
                            }
                        }
                    });
            }
        });
    }
}

pub fn run(url: &str) -> Result<(), String> {
    let mut options = Options::new(TITLE).size(1260, 820).min_size(460, 380);
    if let Ok(icon) = Bitmap::from_png(super::BRAND_LOGO_PNG) {
        options = options.icon(icon);
    }
    let shared = Shared::default();
    let app = Desktop {
        url: url.into(),
        web: WebContext::new(super::profile::web_folder()),
        view: None,
        bounds: None,
        shared: shared.clone(),
        wake: None,
        retry_at: None,
        layout: Layout::default(),
        edited_at: None,
        fonts_open: false,
        panel: None,
        was_narrow: false,
        themed: false,
        tour_shown: String::new(),
        choosing: None,
        chosen: [None, None],
        saved: [None, None],
        updater: Updater::default(),
        update_shown: State::Idle,
        installing: None,
    };
    std::thread::spawn(|| {
        // The installer that just updated this program may still be closing.
        std::thread::sleep(Duration::from_secs(5));
        update::clean();
    });
    cpui::run(options, app).map_err(|e| e.to_string())?;
    if shared.failed.get() {
        Err("Unable to attach editor".into())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn close_waits_for_ack_or_deadline() {
        let now = Instant::now();
        let waiting = Closing::Waiting(now + CLOSE_TIMEOUT);
        assert!(!waiting.may_exit(now));
        assert!(waiting.may_exit(now + CLOSE_TIMEOUT));
        assert!(Closing::Saved.may_exit(now));
        assert!(!Closing::Idle.may_exit(now + CLOSE_TIMEOUT));
    }

    #[test]
    fn discard_exits_without_installing_even_with_a_late_save_reply() {
        let now = Instant::now();
        for messages in [
            &["close:discard"][..],
            &["close:failed", "close:discard"],
            &["close:discard", "close:saved"],
            &["close:saved", "close:discard"],
        ] {
            let shared = Shared::default();
            shared.closing.set(Closing::Waiting(now + CLOSE_TIMEOUT));
            for message in messages {
                shared.receive(message);
            }
            let closing = shared.closing.get();
            assert!(closing.may_exit(now));
            assert_eq!(
                closing.update_action(now),
                UpdateAction::ExitWithoutInstalling
            );
        }
    }

    #[test]
    fn update_requires_a_requested_successful_save() {
        let now = Instant::now();
        let shared = Shared::default();
        shared.receive("close:saved");
        assert_eq!(
            shared.closing.get().update_action(now),
            UpdateAction::Cancel
        );
        let waiting = Closing::Waiting(now + CLOSE_TIMEOUT);
        assert_eq!(waiting.update_action(now), UpdateAction::Wait);
        assert_eq!(
            waiting.update_action(now + CLOSE_TIMEOUT),
            UpdateAction::Cancel
        );
        shared.closing.set(waiting);
        shared.receive("close:failed");
        assert_eq!(
            shared.closing.get().update_action(now),
            UpdateAction::Cancel
        );
        shared.closing.set(waiting);
        shared.receive("close:saved");
        assert_eq!(
            shared.closing.get().update_action(now),
            UpdateAction::Install
        );
    }

    #[test]
    fn export_requests_accept_only_plain_file_names() {
        assert_eq!(
            Request::parse("export-choose:pdf:海龟 Reading.pdf"),
            Some(Request::Choose(Format::Pdf, "海龟 Reading.pdf".into()))
        );
        assert_eq!(
            Request::parse("export-save:docx:a_1.docx"),
            Some(Request::Save(Format::Docx, "a_1.docx".into()))
        );
        assert_eq!(
            Request::parse("open-folder:pdf"),
            Some(Request::OpenFolder(Format::Pdf))
        );
        for bad in [
            "export-save:pdf:..\\a.pdf",
            "export-save:pdf:C:a.pdf",
            "export-save:pdf:a.exe",
            "export-save:pdf:",
            "export-save:exe:a.exe",
            "close:saved",
        ] {
            assert_eq!(Request::parse(bad), None, "{bad}");
        }
    }

    #[test]
    fn chosen_paths_get_the_right_extension() {
        let fix = |path: &str| with_extension(path.into(), Format::Pdf);
        assert_eq!(fix("C:\\a.PDF"), PathBuf::from("C:\\a.PDF"));
        assert_eq!(fix("C:\\Unit 1.2"), PathBuf::from("C:\\Unit 1.2.pdf"));
    }
}
