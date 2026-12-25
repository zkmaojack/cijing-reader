//! Definitions that fit the sentence, from a small translation model on this computer.
//!
//! The model translates the sentence, then the word with both as context. It runs on the
//! CPU in a separate `llama-server` process that only listens on 127.0.0.1 and stops when
//! idle. Articles never leave the computer. Without the model, or when memory is short,
//! the page keeps the dictionary's choice from `gloss.rs`.

use super::models::{self, data_dir};
use super::{background_command, json_escape, json_string};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Condvar, Mutex, MutexGuard, mpsc};
use std::thread;
use std::time::{Duration, Instant};

/// Definitions are saved per model, so a better one replaces them.
const CACHE_FILE: &str = "glosses-hy-mt3.tsv";
/// The server keeps about 1 GB of its own plus the model file, which Windows can page out.
const FREE_MEMORY_NEEDED_MB: u64 = 1_600;
const IDLE_LIMIT: Duration = Duration::from_secs(90);
const CACHE_LIMIT: usize = 8_000;
const MAX_SENTENCE_CHARS: usize = 900;
/// The start of an article is enough for its title, and keeps small computers responsive.
const MAX_ARTICLE_CHARS: usize = 1_600;
const MAX_TRANSLATED_CHARS: usize = 700;
const ANSWER_LIMIT: Duration = Duration::from_secs(150);

/// One word to define: its sentence as written, and the word in lower case.
pub type Target = (String, String);

#[derive(Clone, Debug, Default, PartialEq)]
enum Phase {
    #[default]
    Idle,
    Downloading,
    Starting,
    Working,
    LowMemory,
    Failed(String),
}

/// What the history page asks about an article, or about the words typed in its search box.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Question {
    Title,
    Topics,
    Translation,
    /// A search in Chinese, translated to compare it with the English text.
    Search,
}

impl Question {
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "title" => Some(Self::Title),
            "topics" => Some(Self::Topics),
            "translation" => Some(Self::Translation),
            "search" => Some(Self::Search),
            _ => None,
        }
    }

    /// A search is about the words in the search box and outlives a deleted article.
    fn about_article(self) -> bool {
        self != Self::Search
    }

    /// The prompt and the most tokens to answer with.
    fn prompt(self, text: &str) -> (String, usize) {
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        let start = |limit| text.chars().take(limit).collect::<String>();
        match self {
            Self::Title => (
                format!(
                    "阅读下面的英文文章，用中文写一个不超过12个字的标题，只输出标题。\n\n{}",
                    start(MAX_ARTICLE_CHARS)
                ),
                30,
            ),
            Self::Topics => (
                format!(
                    "列出这篇文章的主题分类和相关的近义词，用中文，最多10个词，用逗号隔开，只输出这些词。\n\n{}",
                    start(MAX_ARTICLE_CHARS)
                ),
                60,
            ),
            Self::Translation => (
                format!(
                    "将以下文本翻译为中文，注意只需要输出翻译后的结果，不要额外解释：\n\n{}",
                    start(MAX_TRANSLATED_CHARS)
                ),
                400,
            ),
            Self::Search => (
                format!("把下面的内容翻译成英文，只输出翻译结果：\n\n{}", start(60)),
                30,
            ),
        }
    }

    fn clean(self, answer: &str) -> String {
        match self {
            Self::Title => clean_title(answer),
            Self::Topics => clean_topics(answer).join("、"),
            Self::Translation | Self::Search => answer.trim().to_string(),
        }
    }
}

struct Task {
    question: Question,
    text: String,
    reply: mpsc::Sender<Result<String, &'static str>>,
}

enum Job {
    Define(Target),
    Answer(Task),
}

#[derive(Default)]
struct Work {
    phase: Phase,
    queue: VecDeque<Target>,
    tasks: VecDeque<Task>,
    glosses: HashMap<Target, String>,
    worker_running: bool,
    /// The sentence or article that the model reads right now.
    reading: Option<String>,
    /// Its article was deleted meanwhile, so the answer must not be kept.
    discard: bool,
}

impl Work {
    /// The next job, noted as the one the model reads until its answer is stored.
    fn begin(&mut self) -> Option<Job> {
        let job = self.next()?;
        self.discard = false;
        self.reading = match &job {
            Job::Define((sentence, _)) => Some(sentence.clone()),
            Job::Answer(task) => task.question.about_article().then(|| task.text.clone()),
        };
        Some(job)
    }

    /// Whether the finished answer may be kept.
    fn end(&mut self) -> bool {
        self.reading = None;
        !std::mem::take(&mut self.discard)
    }

    /// Someone waits for a search. Titles wait until every definition is done.
    fn next(&mut self) -> Option<Job> {
        if let Some(at) = self
            .tasks
            .iter()
            .position(|task| task.question == Question::Search)
        {
            return self.tasks.remove(at).map(Job::Answer);
        }
        while let Some(target) = self.queue.pop_front() {
            if !self.glosses.contains_key(&target) {
                return Some(Job::Define(target));
            }
        }
        self.tasks.pop_front().map(Job::Answer)
    }
}

struct Inner {
    folders: Vec<PathBuf>,
    cache_file: Option<PathBuf>,
    work: Mutex<Work>,
    changed: Condvar,
}

/// Where models may be, in the order of preference.
pub fn model_folders() -> Vec<PathBuf> {
    // Beside the program first, so copying the folder to another computer brings it along.
    let beside = std::env::current_exe()
        .ok()
        .and_then(|exe| Some(exe.parent()?.join("ai")));
    let data = data_dir().map(|dir| dir.join("ai"));
    beside.into_iter().chain(data).collect()
}

#[derive(Clone)]
pub struct LocalAi(Arc<Inner>);

thread_local! {
    /// Set while one request renders with context definitions. Rendering is single threaded
    /// and passes through many layers that do not otherwise care where a definition came from.
    static WANTED: RefCell<Option<Vec<Target>>> = const { RefCell::new(None) };
}

impl LocalAi {
    pub fn load() -> Self {
        let folders = model_folders();
        let cache_file = data_dir().map(|dir| dir.join(CACHE_FILE));
        trim_cache(cache_file.as_deref());
        let glosses = cache_file
            .as_deref()
            .and_then(|path| fs::read_to_string(path).ok())
            .map(|text| parse_cache(&text))
            .unwrap_or_default();
        Self(Arc::new(Inner {
            folders,
            cache_file,
            work: Mutex::new(Work {
                glosses,
                ..Work::default()
            }),
            changed: Condvar::new(),
        }))
    }

    /// Runs `render` with context definitions and returns the words that still need one.
    pub fn collect<T>(&self, enabled: bool, render: impl FnOnce() -> T) -> (T, Vec<Target>) {
        WANTED.with(|wanted| *wanted.borrow_mut() = enabled.then(Vec::new));
        let result = render();
        let wanted = WANTED.with(|wanted| wanted.borrow_mut().take());
        (result, wanted.unwrap_or_default())
    }

    /// The model's definition when one is ready. Otherwise notes the word for later.
    pub fn gloss(&self, sentence: &str, word: &str, dictionary: &str) -> Option<String> {
        WANTED.with(|wanted| {
            let mut wanted = wanted.borrow_mut();
            let wanted = wanted.as_mut()?;
            let target = (sentence.trim().to_string(), word.to_string());
            if let Some(found) = self.0.lock().glosses.get(&target) {
                return (!found.is_empty()).then(|| shorten(found, dictionary));
            }
            if !wanted.contains(&target) && target.0.chars().count() <= MAX_SENTENCE_CHARS {
                wanted.push(target);
            }
            None
        })
    }

    /// Replaces the waiting words. An empty list stops the work.
    pub fn submit(&self, targets: Vec<Target>) {
        let installed = self.0.installed().is_some();
        let mut work = self.0.lock();
        work.queue = if installed {
            targets.into()
        } else {
            VecDeque::new()
        };
        if matches!(work.phase, Phase::LowMemory | Phase::Failed(_)) && installed {
            work.phase = Phase::Idle;
        }
        if !work.queue.is_empty() {
            self.wake_worker(&mut work);
        }
    }

    fn wake_worker(&self, work: &mut Work) {
        if !work.worker_running {
            work.worker_running = true;
            let inner = self.0.clone();
            thread::spawn(move || inner.run_worker());
        }
        self.0.changed.notify_all();
    }

    /// Answers one question about an article, waiting for its turn. The error says why the
    /// model cannot answer now, in the words of [`Self::status_json`].
    pub fn ask(&self, question: Question, text: &str) -> Result<String, &'static str> {
        if self.0.installed().is_none() {
            return Err("missing");
        }
        let (reply, answer) = mpsc::channel();
        {
            let mut work = self.0.lock();
            work.tasks.push_back(Task {
                question,
                text: text.to_string(),
                reply,
            });
            self.wake_worker(&mut work);
        }
        match answer.recv_timeout(ANSWER_LIMIT) {
            Ok(answer) => answer,
            Err(_) => Err("failed"),
        }
    }

    /// Forgets everything that does not stand in `keep`, the text of every article that is
    /// left: saved definitions, which hold sentences, waiting jobs, and the answer the model is
    /// working on. Comparing with what is left also finds sentences that were rewritten before
    /// any version of them was saved. The slow comparison runs before the lock is taken. The
    /// lock is then held until the file is written, so that no answer can slip in between.
    pub fn forget_except(&self, keep: &str) {
        let plain = |text: &str| text.split_whitespace().collect::<Vec<_>>().join(" ");
        let keep = plain(keep);
        // Every word of a sentence is saved with the whole sentence, so remember each result.
        let known = RefCell::new(HashMap::new());
        let gone = |text: &str| {
            let text = plain(text);
            if let Some(gone) = known.borrow().get(&text) {
                return *gone;
            }
            let gone = !keep.contains(&text);
            known.borrow_mut().insert(text, gone);
            gone
        };
        // What arrives after this copy is compared under the lock. That is a few sentences.
        let saved: HashSet<String> = {
            let work = self.0.lock();
            let sentences = work.glosses.keys().chain(&work.queue);
            sentences.map(|(sentence, _)| sentence.clone()).collect()
        };
        let on_disk = self.0.cache_file.as_deref().map(fs::read_to_string);
        for line in on_disk.iter().flatten().flat_map(|text| text.lines()) {
            gone(line.splitn(3, '\t').nth(2).unwrap_or(""));
        }
        for sentence in &saved {
            gone(sentence);
        }
        #[cfg(test)]
        let locked = Instant::now();
        let mut work = self.0.lock();
        work.glosses.retain(|(sentence, _), _| !gone(sentence));
        work.queue.retain(|(sentence, _)| !gone(sentence));
        work.tasks.retain(|task| {
            let drop = task.question.about_article() && gone(&task.text);
            if drop {
                let _ = task.reply.send(Err("forgotten"));
            }
            !drop
        });
        if work.reading.as_deref().is_some_and(gone) {
            work.discard = true;
        }
        let Some(path) = &self.0.cache_file else {
            return;
        };
        let Ok(text) = fs::read_to_string(path) else {
            return;
        };
        let kept: String = text
            .lines()
            .filter(|line| !gone(line.splitn(3, '\t').nth(2).unwrap_or("")))
            .flat_map(|line| [line, "\n"])
            .collect();
        if let Err(error) = fs::write(path, kept) {
            eprintln!("Could not clear saved definitions: {error}");
        }
        #[cfg(test)]
        LOCKED_FOR.set(locked.elapsed());
    }

    pub fn download(&self) {
        let mut work = self.0.lock();
        if work.phase == Phase::Downloading || self.0.installed().is_some() {
            return;
        }
        work.phase = Phase::Downloading;
        let inner = self.0.clone();
        thread::spawn(move || {
            let result = inner.install();
            inner.lock().phase = match result {
                Ok(()) => Phase::Idle,
                Err(error) => {
                    eprintln!("Local model download failed: {error}");
                    Phase::Failed(error)
                }
            };
        });
    }

    pub fn status_json(&self) -> String {
        let installed = self.0.installed().is_some();
        let (phase, remaining) = {
            let work = self.0.lock();
            (work.phase.clone(), work.queue.len())
        };
        let (state, error) = match &phase {
            Phase::Downloading => ("downloading", ""),
            Phase::Failed(error) => ("failed", error.as_str()),
            _ if !installed => ("missing", ""),
            Phase::LowMemory => ("low-memory", ""),
            Phase::Starting => ("starting", ""),
            Phase::Working => ("working", ""),
            Phase::Idle if remaining > 0 => ("starting", ""),
            Phase::Idle => ("ready", ""),
        };
        format!(
            "{{\"ok\":true,\"state\":\"{state}\",\"installed\":{installed},\"remaining\":{remaining},\"percent\":{},\"error\":\"{}\"}}",
            self.0.download_percent(),
            json_escape(error)
        )
    }
}

impl Inner {
    fn lock(&self) -> MutexGuard<'_, Work> {
        self.work
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The folder that holds a complete model and runtime.
    fn installed(&self) -> Option<&Path> {
        self.folders
            .iter()
            .map(PathBuf::as_path)
            .find(|folder| models::installed(folder))
    }

    fn download_percent(&self) -> u64 {
        let done = self
            .folders
            .iter()
            .map(|folder| models::downloaded(folder))
            .max();
        done.unwrap_or(0) * 100 / models::DOWNLOAD_BYTES
    }

    fn install(&self) -> Result<(), String> {
        let folder = self
            .folders
            .iter()
            .find(|folder| models::writable(folder))
            .ok_or("没有可写入的文件夹")?;
        models::install(folder, &AtomicBool::new(false))
    }

    fn run_worker(&self) {
        let mut server: Option<Server> = None;
        let mut translated: Option<(String, String)> = None;
        loop {
            let job = {
                let mut work = self.lock();
                loop {
                    if let Some(job) = work.begin() {
                        break job;
                    }
                    if matches!(work.phase, Phase::Starting | Phase::Working) {
                        work.phase = Phase::Idle;
                    }
                    let (guard, wait) = self
                        .changed
                        .wait_timeout(work, IDLE_LIMIT)
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    work = guard;
                    if wait.timed_out() && work.queue.is_empty() && work.tasks.is_empty() {
                        // Dropping the server gives its memory back.
                        work.worker_running = false;
                        return;
                    }
                }
            };
            let target = match job {
                Job::Define(target) => target,
                Job::Answer(task) => {
                    let answer = self.answer(&mut server, &task);
                    if matches!(answer, Err(Phase::Failed(_))) {
                        server = None;
                    }
                    self.deliver(&task, answer);
                    continue;
                }
            };
            if server.is_none() {
                self.lock().phase = Phase::Starting;
            }
            match self.define(&mut server, &mut translated, &target) {
                Ok(gloss) => {
                    if !self.store(target, gloss) {
                        translated = None;
                    }
                }
                Err(phase) => {
                    let mut work = self.lock();
                    work.end();
                    work.queue.clear();
                    work.tasks.clear();
                    work.phase = phase;
                    work.worker_running = false;
                    return;
                }
            }
        }
    }

    /// Keeps a finished definition, unless its article was deleted while the model worked.
    /// The file is written under the lock, so [`LocalAi::forget`] sees both copies or none.
    fn store(&self, target: Target, gloss: String) -> bool {
        let mut work = self.lock();
        work.phase = Phase::Working;
        let keep = work.end();
        if keep {
            self.remember(&target, &gloss);
            work.glosses.insert(target, gloss);
        }
        keep
    }

    fn deliver(&self, task: &Task, answer: Result<String, Phase>) {
        let keep = self.lock().end();
        let _ = task.reply.send(match answer {
            _ if !keep => Err("forgotten"),
            Ok(answer) => Ok(answer),
            Err(Phase::LowMemory) => Err("low-memory"),
            Err(_) => Err("failed"),
        });
    }

    /// The running server, started first when needed.
    fn start<'a>(&self, server: &'a mut Option<Server>) -> Result<&'a Server, Phase> {
        if let Some(running) = server {
            return Ok(running);
        }
        let folder = self.installed().ok_or(Phase::Idle)?;
        let needed = std::env::var("YUJIE_AI_MIN_FREE_MB")
            .ok()
            .and_then(|value| value.parse().ok())
            .unwrap_or(FREE_MEMORY_NEEDED_MB);
        if models::memory().is_some_and(|(_, free)| free < needed) {
            return Err(Phase::LowMemory);
        }
        Ok(server.insert(Server::start(folder).map_err(|error| {
            eprintln!("Local model did not start: {error}");
            Phase::Failed(error)
        })?))
    }

    fn answer(&self, server: &mut Option<Server>, task: &Task) -> Result<String, Phase> {
        let (prompt, limit) = task.question.prompt(&task.text);
        let answer = self.start(server)?.ask(&prompt, limit)?;
        Ok(task.question.clean(&answer))
    }

    fn define(
        &self,
        server: &mut Option<Server>,
        translated: &mut Option<(String, String)>,
        (sentence, word): &Target,
    ) -> Result<String, Phase> {
        let running = self.start(server)?;
        let ask = |prompt: &str, limit| running.ask(prompt, limit);
        // Words arrive in reading order, so one remembered sentence is enough.
        if translated
            .as_ref()
            .is_none_or(|(known, _)| known != sentence)
        {
            let chinese = ask(
                &format!(
                    "将以下文本翻译为中文，注意只需要输出翻译后的结果，不要额外解释：\n\n{sentence}"
                ),
                400,
            )?;
            *translated = Some((sentence.clone(), chinese));
        }
        let chinese = translated.as_ref().map_or("", |(_, chinese)| chinese);
        let answer = ask(
            &format!(
                "{sentence}\n{chinese}\n参考上面的信息，把下面的文本翻译成中文，注意不需要翻译上文，也不要额外解释：\n{word}"
            ),
            16,
        )?;
        Ok(clean_answer(&answer).unwrap_or_default())
    }

    fn remember(&self, (sentence, word): &Target, gloss: &str) {
        let Some(path) = &self.cache_file else { return };
        if let Some(folder) = path.parent() {
            let _ = fs::create_dir_all(folder);
        }
        let line = format!("{word}\t{gloss}\t{}\n", sentence.replace(['\t', '\n'], " "));
        if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
            let _ = file.write_all(line.as_bytes());
        }
    }
}

/// Keeps the newest entries. The file is rewritten by [`trim_cache`] at start when it is long.
fn parse_cache(text: &str) -> HashMap<Target, String> {
    let lines: Vec<&str> = text.lines().collect();
    lines[lines.len().saturating_sub(CACHE_LIMIT)..]
        .iter()
        .filter_map(|line| {
            let mut fields = line.splitn(3, '\t');
            let (word, gloss, sentence) = (fields.next()?, fields.next()?, fields.next()?);
            Some(((sentence.to_string(), word.to_string()), gloss.to_string()))
        })
        .collect()
}

/// Drops the oldest saved definitions so the file cannot grow without limit.
fn trim_cache(path: Option<&Path>) {
    let Some(path) = path else { return };
    let Ok(text) = fs::read_to_string(path) else {
        return;
    };
    let lines: Vec<&str> = text.lines().collect();
    if lines.len() > CACHE_LIMIT {
        let _ = fs::write(
            path,
            lines[lines.len() - CACHE_LIMIT / 2..].join("\n") + "\n",
        );
    }
}

fn is_cjk(ch: char) -> bool {
    ('\u{3400}'..='\u{9fff}').contains(&ch)
}

/// A short Chinese gloss, or `None` when the answer is not usable as one.
fn clean_answer(answer: &str) -> Option<String> {
    let answer = answer
        .trim()
        .trim_start_matches(['“', '"', '「', '《', '‘']);
    let first = answer
        .split([
            '/', '／', '；', ';', '，', ',', '、', '。', '（', '(', '\n', '：', ':',
        ])
        .next()?;
    let gloss: String = first
        .chars()
        .filter(|ch| !ch.is_whitespace() && !"“”\"'‘’「」《》！？!?.…".contains(*ch))
        .collect();
    // 点燃了蜡烛 answers for the whole phrase. 简单明了 is one word.
    let gloss = match gloss.split_once('了') {
        Some((verb, _))
            if !verb.is_empty() && !gloss.contains("明了") && !gloss.contains("了解") =>
        {
            verb.to_string()
        }
        _ => gloss,
    };
    let length = gloss.chars().count();
    // Longer answers retell the sentence, except for names.
    ((1..=5).contains(&length) || (length <= 10 && gloss.contains('·'))).then_some(())?;
    gloss
        .chars()
        .all(|ch| is_cjk(ch) || ch == '·')
        .then_some(gloss)
}

/// Answers sometimes begin with a label, such as 标题： or 主题分类：.
fn without_label(answer: &str) -> &str {
    let answer = answer.trim();
    match answer.split_once(['：', ':']) {
        Some((label, rest))
            if label.chars().count() <= 8
                && ["标题", "主题", "分类", "近义词", "关键词"]
                    .iter()
                    .any(|word| label.contains(word)) =>
        {
            rest.trim()
        }
        _ => answer,
    }
}

/// A short Chinese title, or an empty text when the answer is not usable as one.
fn clean_title(answer: &str) -> String {
    let title = without_label(answer)
        .trim_matches(|ch: char| ch.is_whitespace() || "“”\"'‘’「」《》。.，,！!".contains(ch));
    let usable = (2..=20).contains(&title.chars().count())
        && title.chars().filter(|ch| is_cjk(*ch)).count() >= 2;
    if usable {
        title.to_string()
    } else {
        String::new()
    }
}

fn clean_topics(answer: &str) -> Vec<String> {
    let mut topics: Vec<String> = Vec::new();
    for part in answer.split(['，', ',', '、', '；', ';', '。', '\n']) {
        let topic = without_label(part).trim_matches(|ch: char| !ch.is_alphanumeric());
        let usable = (2..=8).contains(&topic.chars().count()) && topic.chars().any(is_cjk);
        if usable && topics.len() < 10 && !topics.iter().any(|known| known == topic) {
            topics.push(topic.to_string());
        }
    }
    topics
}

/// Models sometimes answer with a whole phrase, such as 水流湍急 for "current".
fn shorten(answer: &str, dictionary: &str) -> String {
    let wordy = answer.chars().count() >= 4;
    if wordy && dictionary.chars().count() >= 2 && answer.contains(dictionary) {
        return dictionary.to_string();
    }
    answer.to_string()
}

struct Server {
    child: Child,
    port: u16,
    #[cfg(windows)]
    _job: Option<models::windows::Job>,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Server {
    fn start(folder: &Path) -> Result<Self, String> {
        let port = TcpListener::bind(("127.0.0.1", 0))
            .and_then(|listener| listener.local_addr())
            .map_err(|err| err.to_string())?
            .port();
        // Half the logical processors, so typing stays smooth on small computers.
        let threads = thread::available_parallelism()
            .map_or(2, |count| count.get() / 2)
            .clamp(2, 6);
        let program = models::server_path(folder);
        let mut command = background_command(&program);
        command
            .current_dir(program.parent().unwrap_or(folder))
            .arg("-m")
            .arg(models::model_path(folder))
            .args(["--host", "127.0.0.1", "--port", &port.to_string()])
            .args(["-t", &threads.to_string(), "-c", "2048", "-np", "1"])
            .args(["--cache-ram", "0", "--no-ui"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let child = command.spawn().map_err(|err| err.to_string())?;
        let mut server = Server {
            #[cfg(windows)]
            _job: models::windows::Job::holding(&child),
            child,
            port,
        };
        let deadline = Instant::now() + Duration::from_secs(120);
        loop {
            if let Ok(Some(status)) = server.child.try_wait() {
                return Err(format!("本地模型未能启动（{status}）"));
            }
            if server.request("GET", "/health", "").is_ok() {
                return Ok(server);
            }
            if Instant::now() > deadline {
                return Err("本地模型启动超时".to_string());
            }
            thread::sleep(Duration::from_millis(200));
        }
    }

    fn ask(&self, prompt: &str, limit: usize) -> Result<String, Phase> {
        self.complete(prompt, limit).map_err(|error| {
            eprintln!("Local model stopped answering: {error}");
            Phase::Failed(error)
        })
    }

    fn complete(&self, prompt: &str, limit: usize) -> Result<String, String> {
        let body = format!(
            "{{\"prompt\":\"{}\",\"n_predict\":{limit},\"temperature\":0,\"cache_prompt\":true,\"stop\":[\"\\n\"]}}",
            json_escape(&format!(
                "<｜hy_begin▁of▁sentence｜><｜hy_User｜>{prompt}<｜hy_Assistant｜>"
            ))
        );
        let response = self.request("POST", "/completion", &body)?;
        json_string(&response, "content").ok_or_else(|| "本地模型返回了无法识别的内容".to_string())
    }

    fn request(&self, method: &str, path: &str, body: &str) -> Result<String, String> {
        let fail = |err: std::io::Error| err.to_string();
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).map_err(fail)?;
        stream
            .set_read_timeout(Some(Duration::from_secs(90)))
            .map_err(fail)?;
        write!(
            stream,
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .map_err(fail)?;
        let mut data = Vec::new();
        stream.read_to_end(&mut data).map_err(fail)?;
        let text = String::from_utf8_lossy(&data);
        let (head, body) = text.split_once("\r\n\r\n").ok_or("empty reply")?;
        let status = head.split_whitespace().nth(1).unwrap_or("");
        if status == "200" {
            Ok(body.to_string())
        } else {
            Err(format!("HTTP {status}"))
        }
    }
}

#[cfg(test)]
thread_local! {
    /// How long the last [`LocalAi::forget_except`] kept others waiting.
    static LOCKED_FOR: std::cell::Cell<Duration> = const { std::cell::Cell::new(Duration::ZERO) };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forgetting_beside_a_full_history_hardly_blocks_the_model() {
        let (ai, path) = with_cache("large");
        // The fullest cache and history that the app allows, with four words per sentence.
        let sentence = |n: usize| format!("Sentence {n} is about the long walk home from school.");
        let mut file = String::new();
        for n in 0..CACHE_LIMIT / 4 {
            for word in ["sentence", "long", "walk", "school"] {
                file += &format!("{word}\t词\t{}\n", sentence(n));
            }
        }
        fs::write(&path, &file).unwrap();
        ai.0.lock().glosses = parse_cache(&file);
        // Every second sentence is still in an article, at the far end of the history.
        let mut keep = "Other words fill the history of this reader. ".repeat(55_000);
        for n in (0..CACHE_LIMIT / 4).step_by(2) {
            keep += &sentence(n);
            keep.push(' ');
        }
        let started = Instant::now();
        ai.forget_except(&keep);
        let (all, locked) = (started.elapsed(), LOCKED_FOR.get());
        println!("{} characters: {all:?}, locked for {locked:?}", keep.len());
        assert_eq!(ai.0.lock().glosses.len(), CACHE_LIMIT / 2);
        assert_eq!(
            fs::read_to_string(&path).unwrap().lines().count(),
            CACHE_LIMIT / 2
        );
        // Comparing takes far longer than deleting. A share is steadier than a time limit.
        assert!(locked < all / 2, "locked for {locked:?} of {all:?}");
        let _ = fs::remove_file(path);
    }

    #[test]
    fn answers_become_short_glosses() {
        assert_eq!(clean_answer("处理/解决").as_deref(), Some("处理"));
        assert_eq!(clean_answer(" “被冲刷了”。").as_deref(), Some("被冲刷"));
        assert_eq!(clean_answer("哈利·波特").as_deref(), Some("哈利·波特"));
        assert_eq!(clean_answer("点燃了蜡烛").as_deref(), Some("点燃"));
        assert_eq!(clean_answer("简单明了").as_deref(), Some("简单明了"));
        assert_eq!(clean_answer("在冬季到来之前"), None);
        assert_eq!(clean_answer("fine"), None);
        assert_eq!(clean_answer("他把工具存放在花园的小屋里"), None);
        assert_eq!(clean_answer(""), None);
    }

    #[test]
    fn wordy_answers_fall_back_to_the_dictionary_word() {
        assert_eq!(shorten("水流湍急", "水流"), "水流");
        assert_eq!(shorten("坐落", "坐"), "坐落");
        assert_eq!(shorten("河岸", "岸边"), "河岸");
    }

    #[test]
    fn words_are_noted_only_while_collecting() {
        let ai = LocalAi(Arc::new(Inner {
            folders: Vec::new(),
            cache_file: None,
            work: Mutex::new(Work::default()),
            changed: Condvar::new(),
        }));
        assert_eq!(ai.gloss("A bank.", "bank", "银行"), None);
        let (_, wanted) = ai.collect(true, || {
            ai.gloss("A bank.", "bank", "银行");
            ai.gloss("A bank.", "bank", "银行")
        });
        assert_eq!(wanted, [("A bank.".to_string(), "bank".to_string())]);
        ai.0.lock().glosses.insert(wanted[0].clone(), "岸".into());
        let (found, wanted) = ai.collect(true, || ai.gloss("A bank.", "bank", "银行"));
        assert_eq!((found.as_deref(), wanted.len()), (Some("岸"), 0));
        assert_eq!(
            ai.collect(false, || ai.gloss("A bank.", "bank", "银行")).0,
            None
        );
        assert!(ai.status_json().contains("\"state\":\"missing\""));
    }

    #[test]
    fn titles_and_topics_are_cleaned() {
        assert_eq!(clean_title("标题：《海龟回家》。"), "海龟回家");
        assert_eq!(clean_title("1969登月之旅"), "1969登月之旅");
        assert_eq!(clean_title("The Moon"), "");
        assert_eq!(clean_title(&"很长的标题".repeat(5)), "");
        assert_eq!(
            clean_topics("主题分类：海洋动物，海龟、海龟, turtle，。繁殖"),
            ["海洋动物", "海龟", "繁殖"]
        );
    }

    #[test]
    fn searches_come_first_and_titles_last() {
        let (reply, _answer) = mpsc::channel();
        let task = |question| Task {
            question,
            text: String::new(),
            reply: reply.clone(),
        };
        let mut work = Work::default();
        work.tasks.push_back(task(Question::Title));
        work.tasks.push_back(task(Question::Search));
        work.queue.push_back(("A bank.".into(), "bank".into()));
        let order: Vec<_> = std::iter::from_fn(|| work.next())
            .map(|job| match job {
                Job::Define(_) => None,
                Job::Answer(task) => Some(task.question),
            })
            .collect();
        assert_eq!(order, [Some(Question::Search), None, Some(Question::Title)]);
    }

    #[test]
    fn deleted_articles_leave_no_sentences() {
        let path = std::env::temp_dir().join(format!("yujie-forget-{}.tsv", std::process::id()));
        fs::write(&path, "bank\t岸\tA bank  here.\nsea\t海\tThe sea.\n").unwrap();
        let ai = LocalAi(Arc::new(Inner {
            folders: Vec::new(),
            cache_file: Some(path.clone()),
            work: Mutex::new(Work {
                glosses: parse_cache(&fs::read_to_string(&path).unwrap()),
                ..Work::default()
            }),
            changed: Condvar::new(),
        }));
        ai.forget_except("Title\nThe  sea. More.");
        assert_eq!(fs::read_to_string(&path).unwrap(), "sea\t海\tThe sea.\n");
        assert_eq!(ai.0.lock().glosses.len(), 1);
        ai.forget_except("");
        assert_eq!(fs::read_to_string(&path).unwrap(), "");
        assert!(ai.0.lock().glosses.is_empty());
        let _ = fs::remove_file(path);
    }

    fn with_cache(name: &str) -> (LocalAi, PathBuf) {
        let path = std::env::temp_dir().join(format!("yujie-{name}-{}.tsv", std::process::id()));
        let _ = fs::remove_file(&path);
        let ai = LocalAi(Arc::new(Inner {
            folders: Vec::new(),
            cache_file: Some(path.clone()),
            work: Mutex::new(Work::default()),
            changed: Condvar::new(),
        }));
        (ai, path)
    }

    fn target(sentence: &str) -> Target {
        (sentence.to_string(), "word".to_string())
    }

    #[test]
    fn deleting_an_article_stops_its_waiting_and_running_jobs() {
        let (ai, path) = with_cache("jobs");
        let (gone, stays) = ("A bank here.", "The sea is wide.");
        let mut answers = Vec::new();
        {
            let mut work = ai.0.lock();
            work.queue
                .extend([target(gone), target(gone), target(stays)]);
            for (question, text) in [
                (Question::Title, gone),
                (Question::Title, stays),
                (Question::Search, gone),
            ] {
                let (reply, answer) = mpsc::channel();
                answers.push(answer);
                work.tasks.push_back(Task {
                    question,
                    text: text.into(),
                    reply,
                });
            }
            // The search goes first. Then the model reads the sentence that is deleted.
            assert!(matches!(work.begin(), Some(Job::Answer(task)) if task.text == gone));
            work.end();
            assert!(matches!(work.begin(), Some(Job::Define(found)) if found == target(gone)));
        }
        ai.forget_except(stays);
        assert_eq!(answers[0].try_recv(), Ok(Err("forgotten")));
        assert!(!ai.0.store(target(gone), "岸".into()));
        assert!(ai.0.lock().glosses.is_empty() && !path.exists());

        // The other article goes on as before.
        assert!(matches!(ai.0.lock().begin(), Some(Job::Define(found)) if found == target(stays)));
        assert!(ai.0.store(target(stays), "海".into()));
        let Some(Job::Answer(title)) = ai.0.lock().begin() else {
            panic!("the title of the other article is still wanted");
        };
        ai.forget_except("");
        ai.0.deliver(&title, Ok("大海".into()));
        assert_eq!(answers[1].try_recv(), Ok(Err("forgotten")));
        assert!(ai.0.lock().begin().is_none());
        let _ = fs::remove_file(path);
    }

    #[test]
    fn deleting_while_definitions_arrive_leaves_nothing_behind() {
        let (ai, path) = with_cache("race");
        let worker = ai.clone();
        let sentences = |name: &str| {
            (0..200)
                .map(|n| format!("{name} {n} ends."))
                .collect::<Vec<_>>()
        };
        let (gone, stays) = (sentences("Gone"), sentences("Kept"));
        {
            let mut work = ai.0.lock();
            for (a, b) in gone.iter().zip(&stays) {
                work.queue.extend([target(a), target(b)]);
            }
        }
        let (started, wait) = mpsc::channel();
        let writer = thread::spawn(move || {
            for count in 0.. {
                let Some(Job::Define(found)) = worker.0.lock().begin() else {
                    break;
                };
                if count == 40 {
                    started.send(()).unwrap();
                }
                thread::sleep(Duration::from_micros(200));
                worker.0.store(found, "词".into());
            }
        });
        wait.recv().unwrap();
        ai.forget_except(&stays.join(" "));
        writer.join().unwrap();
        let saved = parse_cache(&fs::read_to_string(&path).unwrap());
        let work = ai.0.lock();
        assert_eq!(saved, work.glosses);
        assert_eq!(saved.len(), stays.len());
        assert!(
            saved
                .keys()
                .all(|(sentence, _)| sentence.starts_with("Kept"))
        );
        drop(work);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn saved_definitions_read_back() {
        let saved = parse_cache("bank\t岸边\tThe bank of the river.\nbroken line\n");
        assert_eq!(saved.len(), 1);
        assert_eq!(
            saved[&("The bank of the river.".to_string(), "bank".to_string())],
            "岸边"
        );
    }
}
