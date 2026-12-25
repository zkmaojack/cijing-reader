//! Definitions that fit the sentence, from a small translation model on this computer.
//!
//! The model translates the sentence, then the word with both as context. It runs on the
//! CPU in a separate `llama-server` process that only listens on 127.0.0.1 and stops when
//! idle. Articles never leave the computer. Without the model, or when memory is short,
//! the page keeps the dictionary's choice from `gloss.rs`.

use super::models::{self, data_dir};
use super::{background_command, json_escape, json_string};
use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

/// Definitions are saved per model, so a better one replaces them.
const CACHE_FILE: &str = "glosses-hy-mt3.tsv";
/// The server keeps about 1 GB of its own plus the model file, which Windows can page out.
const FREE_MEMORY_NEEDED_MB: u64 = 1_600;
const IDLE_LIMIT: Duration = Duration::from_secs(90);
const CACHE_LIMIT: usize = 8_000;
const MAX_SENTENCE_CHARS: usize = 900;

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

#[derive(Default)]
struct Work {
    phase: Phase,
    queue: VecDeque<Target>,
    glosses: HashMap<Target, String>,
    worker_running: bool,
}

struct Inner {
    folders: Vec<PathBuf>,
    cache_file: Option<PathBuf>,
    work: Mutex<Work>,
    changed: Condvar,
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
        let mut folders = Vec::new();
        // Beside the program first, so copying the folder to another computer brings it along.
        if let Some(dir) = std::env::current_exe()
            .ok()
            .and_then(|exe| Some(exe.parent()?.join("ai")))
        {
            folders.push(dir);
        }
        folders.extend(data_dir().map(|dir| dir.join("ai")));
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
        if !work.queue.is_empty() && !work.worker_running {
            work.worker_running = true;
            let inner = self.0.clone();
            thread::spawn(move || inner.run_worker());
        }
        self.0.changed.notify_all();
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
            let target = {
                let mut work = self.lock();
                loop {
                    if let Some(target) = work.queue.pop_front() {
                        if work.glosses.contains_key(&target) {
                            continue;
                        }
                        break target;
                    }
                    work.phase = Phase::Idle;
                    let (guard, wait) = self
                        .changed
                        .wait_timeout(work, IDLE_LIMIT)
                        .unwrap_or_else(|poisoned| poisoned.into_inner());
                    work = guard;
                    if wait.timed_out() && work.queue.is_empty() {
                        // Dropping the server gives its memory back.
                        work.worker_running = false;
                        return;
                    }
                }
            };
            if server.is_none() {
                self.lock().phase = Phase::Starting;
            }
            match self.define(&mut server, &mut translated, &target) {
                Ok(gloss) => {
                    self.remember(&target, &gloss);
                    let mut work = self.lock();
                    work.glosses.insert(target, gloss);
                    work.phase = Phase::Working;
                }
                Err(phase) => {
                    let mut work = self.lock();
                    work.queue.clear();
                    work.phase = phase;
                    work.worker_running = false;
                    return;
                }
            }
        }
    }

    fn define(
        &self,
        server: &mut Option<Server>,
        translated: &mut Option<(String, String)>,
        (sentence, word): &Target,
    ) -> Result<String, Phase> {
        let running = match server {
            Some(running) => running,
            None => {
                let folder = self.installed().ok_or(Phase::Idle)?;
                let needed = std::env::var("YUJIE_AI_MIN_FREE_MB")
                    .ok()
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(FREE_MEMORY_NEEDED_MB);
                if models::memory().is_some_and(|(_, free)| free < needed) {
                    return Err(Phase::LowMemory);
                }
                server.insert(Server::start(folder).map_err(|error| {
                    eprintln!("Local model did not start: {error}");
                    Phase::Failed(error)
                })?)
            }
        };
        let ask = |prompt: &str, limit| {
            running.complete(prompt, limit).map_err(|error| {
                eprintln!("Local model stopped answering: {error}");
                Phase::Failed(error)
            })
        };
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
mod tests {
    use super::*;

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
    fn saved_definitions_read_back() {
        let saved = parse_cache("bank\t岸边\tThe bank of the river.\nbroken line\n");
        assert_eq!(saved.len(), 1);
        assert_eq!(
            saved[&("The bank of the river.".to_string(), "bank".to_string())],
            "岸边"
        );
    }
}
