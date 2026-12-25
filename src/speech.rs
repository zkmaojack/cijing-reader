//! Spoken words from a small model on this computer, for words without a recording.
//! The sounds come from word lists for each accent. A word whose sounds are not certain is
//! not spoken, and one accent never stands in for the other.
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use super::models::{self, background_command};

/// Word, American sounds, British sounds, sorted by word. See tools/build-speech-data.py.
const WORDS: &str = include_str!("../assets/data/speech.tsv");
/// The American voice and the British one, with a row of [`STYLE`] floats per input length.
const VOICES: &[u8] = include_bytes!("../assets/data/speech-voices.bin");
const STYLE: usize = 256;
const LENGTHS: usize = VOICES.len() / 2 / STYLE / 4;
const RATE: u32 = 24_000;
/// The argument that turns this program into the process that runs the model.
pub const WORKER: &str = "--speech-worker";
const IDLE_LIMIT: Duration = Duration::from_secs(90);
const ANSWER_LIMIT: Duration = Duration::from_secs(40);
/// Free memory in MB that the model needs to start.
const MEMORY_NEEDED: u64 = 500;
/// Spoken words kept until the program closes. They are not written to disk, so no list of
/// the words someone looked up stays on the computer.
const KEPT: usize = 200;

/// The model's symbols and their numbers.
const TOKENS: &str = ";1:2,3.4!5?6—9…10\"11(12)13“14”15 16A24I25O31Q33S35T36W39Y41ᵊ42a43b44c45d46e47f48h50i51j52k53l54m55n56o57p58q59r60s61t62u63v64w65x66y67z68ɑ69ɐ70ɒ71æ72ɔ76ð81ʤ82ə83ɚ85ɛ86ɜ87ɡ92ɪ102ŋ112θ119ɹ123ɾ125ʃ131ʧ133ʊ135ʌ138ʒ147ʔ148ˈ156ˌ157ː158ᵻ177";

fn token(symbol: char) -> Option<i64> {
    let mut symbols = TOKENS.chars().peekable();
    while let Some(found) = symbols.next() {
        let mut number = 0;
        while let Some(digit) = symbols.peek().and_then(|next| next.to_digit(10)) {
            number = number * 10 + i64::from(digit);
            symbols.next();
        }
        if found == symbol {
            return Some(number);
        }
    }
    None
}

/// The sounds that the word list gives for a word.
fn listed(word: &str, british: bool) -> Option<&'static str> {
    let bytes = WORDS.as_bytes();
    let (mut low, mut high) = (0, bytes.len());
    while low < high {
        let middle = low + (high - low) / 2;
        let start = bytes[..middle]
            .iter()
            .rposition(|byte| *byte == b'\n')
            .map_or(0, |at| at + 1);
        let end = bytes[start..]
            .iter()
            .position(|byte| *byte == b'\n')
            .map_or(bytes.len(), |at| start + at);
        let mut fields = WORDS[start..end].split('\t');
        match fields.next()?.cmp(word) {
            std::cmp::Ordering::Less => low = end + 1,
            std::cmp::Ordering::Greater => high = start,
            std::cmp::Ordering::Equal => {
                let (us, gb) = (fields.next()?, fields.next()?);
                let sounds = if british && gb != "=" { gb } else { us };
                return (!sounds.is_empty()).then_some(sounds);
            }
        }
    }
    None
}

/// American sounds from the CMU dictionary in the symbols of the model.
fn from_arpabet(phones: &[String]) -> Option<String> {
    let mut sounds = String::new();
    let vowel = |phone: &str| phone.ends_with(|end: char| end.is_ascii_digit());
    for (index, phone) in phones.iter().enumerate() {
        let (name, stress) = match phone.chars().last()? {
            digit @ '0'..='2' => (&phone[..phone.len() - 1], digit),
            _ => (phone.as_str(), ' '),
        };
        match stress {
            '1' => sounds.push('ˈ'),
            '2' => sounds.push('ˌ'),
            _ => {}
        }
        let before = index.checked_sub(1).map(|at| phones[at].as_str());
        let next = phones.get(index + 1).map(String::as_str);
        sounds.push_str(match name {
            "AA" => "ɑ",
            "AE" => "æ",
            "AH" if stress == '0' => "ə",
            "AH" => "ʌ",
            "AO" => "ɔ",
            "AW" => "W",
            "AY" => "I",
            "B" => "b",
            "CH" => "ʧ",
            "D" => "d",
            "DH" => "ð",
            "EH" => "ɛ",
            "ER" if stress == '0' => "əɹ",
            "ER" => "ɜɹ",
            "EY" => "A",
            "F" => "f",
            "G" => "ɡ",
            "HH" => "h",
            "IH" => "ɪ",
            "IY" => "i",
            "JH" => "ʤ",
            "K" => "k",
            "L" => "l",
            "M" => "m",
            "N" => "n",
            "NG" => "ŋ",
            "OW" => "O",
            "OY" => "Y",
            "P" => "p",
            "R" => "ɹ",
            "S" => "s",
            "SH" => "ʃ",
            // Between vowels, before an unstressed one, as in "water".
            "T" if before.is_some_and(|before| vowel(before) || before == "R")
                && next.is_some_and(|next| next.ends_with('0')) =>
            {
                "ɾ"
            }
            "T" => "t",
            "TH" => "θ",
            "UH" => "ʊ",
            "UW" => "u",
            "V" => "v",
            "W" => "w",
            "Y" => "j",
            "Z" => "z",
            "ZH" => "ʒ",
            _ => return None,
        });
    }
    (!sounds.is_empty()).then_some(sounds)
}

/// Spellings a word may have had before `-ed`, `-ing` or `-est`, best guess first.
fn stems(rest: &str) -> Vec<String> {
    let letters = rest.as_bytes();
    let Some(&last) = letters.last() else {
        return Vec::new();
    };
    let vowel = |byte: u8| b"aeiou".contains(&byte);
    let before = letters.len().checked_sub(2).map(|at| letters[at]);
    let mut found = vec![rest.to_string(), format!("{rest}e")];
    if before == Some(last) && !vowel(last) {
        found.push(rest[..rest.len() - 1].to_string());
    } else if !vowel(last) && before.is_some_and(vowel) {
        // "hoping" comes from "hope". "hop" would have doubled its last letter.
        found.swap(0, 1);
    }
    if let Some(short) = rest.strip_suffix('i') {
        found.insert(0, format!("{short}y"));
    }
    found
}

/// Adds a regular ending to the sounds of a listed word.
fn with_ending(word: &str, british: bool, base: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    let stem = |rest: &str| {
        let mut found = stems(rest)
            .into_iter()
            .filter_map(|stem| Some((base(&stem)?, stem)));
        let best = found.next()?;
        // "bathing" may come from "bath" or "bathe", so only spelling can decide, or nothing.
        let hopes = best.1.len() > rest.len() && best.1.ends_with('e');
        let mut best = (hopes || found.all(|other| other.0 == best.0)).then_some(best)?;
        // "delegate" is listed as the noun, and the verb ends in a full vowel.
        if best.1.len() > 5
            && best.1.ends_with("ate")
            && let Some(verb) = ["ət", "ɪt", "ᵻt"]
                .iter()
                .find_map(|weak| best.0.strip_suffix(weak))
        {
            best.0 = format!("{verb}ˌAt");
        }
        Some(best)
    };
    let weak = if british { 'ɪ' } else { 'ᵻ' };
    // Before a vowel, American t becomes a tap and British English speaks a written r.
    let joined = |(mut sounds, stem): (String, String)| {
        // "bubble" loses its weak vowel in "bubbling".
        if stem.ends_with("le")
            && let Some(short) = sounds.strip_suffix("ᵊl")
        {
            sounds = format!("{short}l");
        }
        let mut end = sounds.chars().rev();
        if british {
            if end.next().is_some_and(|last| "əː".contains(last))
                && (stem.ends_with('r') || stem.ends_with("re"))
            {
                sounds.push('ɹ');
            }
        } else if end.next() == Some('t')
            && end
                .next()
                .is_some_and(|before| "AIOQWYɑæɔəɛɜiɪuʊʌɹ".contains(before))
        {
            sounds.pop();
            sounds.push('ɾ');
        }
        sounds
    };
    if let Some(rest) = word.strip_suffix("'s").or_else(|| {
        let rest = word.strip_suffix('s')?;
        (!rest.ends_with(['s', 'u', 'i', '\''])).then_some(rest)
    }) {
        let plain = base(rest).or_else(|| {
            let short = rest.strip_suffix('e')?;
            short
                .strip_suffix('i')
                .and_then(|short| base(&format!("{short}y")))
                .or_else(|| {
                    let hisses = ["s", "x", "z", "ch", "sh", "o"];
                    hisses
                        .iter()
                        .any(|end| short.ends_with(end))
                        .then(|| base(short))?
                })
        });
        if let Some(mut sounds) = plain {
            match sounds.chars().last()? {
                'p' | 't' | 'k' | 'f' | 'θ' => sounds.push('s'),
                's' | 'z' | 'ʃ' | 'ʒ' | 'ʧ' | 'ʤ' => sounds.extend([weak, 'z']),
                _ => sounds.push('z'),
            }
            return Some(sounds);
        }
    }
    if let Some((mut sounds, spelling)) = word.strip_suffix("ed").and_then(stem) {
        match sounds.chars().last()? {
            't' | 'd' => {
                sounds = joined((sounds, spelling));
                sounds.extend([weak, 'd']);
            }
            'p' | 'k' | 'f' | 'θ' | 's' | 'ʃ' | 'ʧ' => sounds.push('t'),
            _ => sounds.push('d'),
        }
        return Some(sounds);
    }
    if let Some(rest) = word.strip_suffix("ier")
        && let Some(sounds) = base(&format!("{rest}y"))
    {
        return Some(sounds + if british { "ə" } else { "əɹ" });
    }
    // No other "-er", because too many words only look as if they had that ending.
    for (ending, spoken) in [("ing", "ɪŋ"), ("est", "ɪst")] {
        if let Some(found) = word.strip_suffix(ending).and_then(stem) {
            return Some(joined(found) + spoken);
        }
    }
    for (ending, us, gb) in [
        ("ness", "nəs", "nɪs"),
        ("less", "ləs", "lɪs"),
        ("ly", "li", "li"),
    ] {
        if let Some(rest) = word.strip_suffix(ending)
            && !rest.ends_with(['l', 'i'])
            // "blessedly" speaks an extra syllable, and nothing in the spelling shows it.
            && !(ending == "ly" && rest.ends_with("ed"))
            && let Some(sounds) = base(rest)
        {
            return Some(sounds + if british { gb } else { us });
        }
    }
    None
}

/// The sounds of a word in one accent, or `None` when they are not certain.
pub fn sounds(
    word: &str,
    british: bool,
    cmu: &HashMap<String, Vec<Vec<String>>>,
) -> Option<String> {
    fn find(
        word: &str,
        british: bool,
        cmu: &HashMap<String, Vec<Vec<String>>>,
        endings: u8,
    ) -> Option<String> {
        // Two letters can be an abbreviation, so a stem needs three.
        if endings < 2 && word.len() < 3 {
            return None;
        }
        if let Some(sounds) = listed(word, british) {
            return Some(sounds.to_string());
        }
        if !british
            && let Some(sounds) = cmu
                .get(word)
                .and_then(|spoken| from_arpabet(spoken.first()?))
        {
            return Some(sounds);
        }
        if endings == 0 {
            return None;
        }
        with_ending(word, british, &|stem| find(stem, british, cmu, endings - 1))
    }
    let word = word.to_ascii_lowercase().replace('’', "'");
    find(&word, british, cmu, 2).or_else(|| {
        let parts: Option<Vec<String>> = word
            .contains('-')
            .then(|| word.split('-').map(|part| find(part, british, cmu, 2)))?
            .collect();
        parts.map(|parts| parts.join(" "))
    })
}

type Answer = Result<Vec<u8>, String>;

struct Worker {
    child: Child,
    input: ChildStdin,
    answers: Receiver<Option<Vec<u8>>>,
    used: Instant,
    #[cfg(windows)]
    _job: Option<models::windows::Job>,
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Worker {
    fn start(folder: &Path) -> Result<Self, String> {
        if models::memory().is_some_and(|(_, free)| free < MEMORY_NEEDED) {
            return Err("可用内存不足，请关闭一些程序后重试".to_string());
        }
        let text = |err: std::io::Error| err.to_string();
        let mut child = background_command(std::env::current_exe().map_err(text)?)
            .arg(WORKER)
            .arg(folder)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(text)?;
        let (input, mut output) = (
            child.stdin.take().ok_or("no input")?,
            child.stdout.take().ok_or("no output")?,
        );
        let (sender, answers) = mpsc::channel();
        thread::spawn(move || {
            loop {
                let mut length = [0; 4];
                if output.read_exact(&mut length).is_err() {
                    return;
                }
                let mut sound = vec![0; u32::from_le_bytes(length) as usize];
                if output.read_exact(&mut sound).is_err()
                    || sender.send((!sound.is_empty()).then_some(sound)).is_err()
                {
                    return;
                }
            }
        });
        Ok(Self {
            #[cfg(windows)]
            _job: models::windows::Job::holding(&child),
            child,
            input,
            answers,
            used: Instant::now(),
        })
    }

    fn say(&mut self, sounds: &str, british: bool) -> Answer {
        writeln!(self.input, "{}\t{sounds}", u8::from(british)).map_err(|err| err.to_string())?;
        let answer = self.answers.recv_timeout(ANSWER_LIMIT);
        self.used = Instant::now();
        answer
            .map_err(|_| "本机语音没有响应，请重试".to_string())?
            .ok_or_else(|| "本机语音未能生成".to_string())
    }
}

#[derive(Default)]
enum Download {
    #[default]
    Idle,
    Running,
    Failed(String),
}

type Spoken = ((String, bool), Vec<u8>);

struct Inner {
    folders: Vec<PathBuf>,
    download: Mutex<Download>,
    worker: Mutex<Option<Worker>>,
    kept: Mutex<VecDeque<Spoken>>,
}

#[derive(Clone)]
pub struct Speech(Arc<Inner>);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Speech {
    pub fn new(folders: Vec<PathBuf>) -> Self {
        Self(Arc::new(Inner {
            folders,
            download: Mutex::default(),
            worker: Mutex::default(),
            kept: Mutex::default(),
        }))
    }

    fn folder(&self) -> Option<&Path> {
        self.0
            .folders
            .iter()
            .map(PathBuf::as_path)
            .find(|folder| models::speech_installed(folder))
    }

    pub fn status_json(&self) -> String {
        let installed = self.folder().is_some();
        let done = self.0.folders.iter();
        let done = done.map(|folder| models::speech_downloaded(folder)).max();
        let (state, error) = match &*lock(&self.0.download) {
            _ if installed => ("ready", String::new()),
            Download::Running => ("downloading", String::new()),
            Download::Failed(error) => ("failed", super::json_escape(error)),
            Download::Idle => ("missing", String::new()),
        };
        format!(
            "\"state\":\"{state}\",\"percent\":{},\"error\":\"{error}\"",
            done.unwrap_or(0) * 100 / models::SPEECH_BYTES
        )
    }

    pub fn download(&self) {
        let mut download = lock(&self.0.download);
        if self.folder().is_some() || matches!(*download, Download::Running) {
            return;
        }
        *download = Download::Running;
        let speech = self.clone();
        thread::spawn(move || {
            let folders = &speech.0.folders;
            let result = folders
                .iter()
                .find(|folder| models::writable(folder))
                .ok_or_else(|| "没有可写入的文件夹".to_string())
                .and_then(|folder| models::install_speech(folder, &AtomicBool::new(false)));
            *lock(&speech.0.download) = result.map_or_else(Download::Failed, |()| Download::Idle);
        });
    }

    /// Starts the model early, because loading it takes longer than speaking a word.
    pub fn warm(&self) {
        if self.folder().is_some() {
            let speech = self.clone();
            thread::spawn(move || {
                let _ = speech.with_worker(|_| Ok(Vec::new()));
            });
        }
    }

    fn with_worker(&self, work: impl FnOnce(&mut Worker) -> Answer) -> Answer {
        let folder = self.folder().ok_or("还没有下载本机语音")?;
        let mut slot = lock(&self.0.worker);
        if slot
            .as_mut()
            .is_none_or(|worker| !matches!(worker.child.try_wait(), Ok(None)))
        {
            *slot = Some(Worker::start(folder)?);
            let speech = self.clone();
            // Ends the model once nobody has asked for a word for a while.
            thread::spawn(move || {
                loop {
                    thread::sleep(Duration::from_secs(5));
                    let mut slot = lock(&speech.0.worker);
                    match &*slot {
                        Some(worker) if worker.used.elapsed() < IDLE_LIMIT => {}
                        Some(_) => {
                            *slot = None;
                            return;
                        }
                        None => return,
                    }
                }
            });
        }
        let answer = work(slot.as_mut().ok_or("本机语音未能启动")?);
        if answer.is_err() {
            *slot = None;
        }
        answer
    }

    /// The word as a WAV file.
    pub fn say(&self, word: &str, british: bool, sounds: &str) -> Answer {
        let key = (word.to_ascii_lowercase(), british);
        let kept = || {
            let kept = lock(&self.0.kept);
            let found = kept.iter().find(|(spoken, _)| *spoken == key);
            found.map(|(_, sound)| sound.clone())
        };
        if let Some(sound) = kept() {
            return Ok(sound);
        }
        self.with_worker(|worker| {
            // The same word may have been spoken while this request was waiting.
            if let Some(sound) = kept() {
                return Ok(sound);
            }
            let sound = worker.say(sounds, british)?;
            let mut kept = lock(&self.0.kept);
            if kept.len() >= KEPT {
                kept.pop_front();
            }
            kept.push_back((key.clone(), sound.clone()));
            Ok(sound)
        })
    }
}

fn wav(samples: &[f32]) -> Vec<u8> {
    // Single words come out quietly, so bring each to the same loudness.
    let peak = samples
        .iter()
        .fold(0f32, |peak, sample| peak.max(sample.abs()));
    if !peak.is_finite() || peak < 0.001 {
        return Vec::new();
    }
    let gain = (0.85 / peak).min(4.) * 32_767.;
    let bytes = (samples.len() * 2) as u32;
    let mut file = Vec::with_capacity(44 + samples.len() * 2);
    file.extend(b"RIFF");
    file.extend((36 + bytes).to_le_bytes());
    file.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    file.extend(RATE.to_le_bytes());
    file.extend((RATE * 2).to_le_bytes());
    file.extend(b"\x02\0\x10\0data");
    file.extend(bytes.to_le_bytes());
    for sample in samples {
        file.extend(((sample * gain) as i16).to_le_bytes());
    }
    file
}

/// Runs the model for [`Worker`]: reads the accent and sounds of one word per line, and
/// answers with a length and a WAV file. An empty answer means that it did not work.
#[cfg(windows)]
pub fn run_worker(folder: &Path) -> Result<(), String> {
    let model = onnx::Model::load(
        &models::speech_runtime_path(folder),
        &models::speech_model_path(folder),
    )?;
    let mut output = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let line = line.map_err(|err| err.to_string())?;
        let (accent, sounds) = line.split_once('\t').ok_or("bad request")?;
        let mut tokens = vec![0];
        tokens.extend(sounds.chars().filter_map(token));
        tokens.push(0);
        let row = (tokens.len() - 2).min(LENGTHS - 1) + if accent == "1" { LENGTHS } else { 0 };
        let mut style: Vec<f32> = VOICES[row * STYLE * 4..][..STYLE * 4]
            .chunks_exact(4)
            .map(|bytes| f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
            .collect();
        let sound = match model.speak(&mut tokens, &mut style) {
            Ok(samples) => wav(&samples),
            Err(error) => {
                eprintln!("{error}");
                Vec::new()
            }
        };
        output
            .write_all(&(sound.len() as u32).to_le_bytes())
            .and_then(|()| output.write_all(&sound))
            .and_then(|()| output.flush())
            .map_err(|err| err.to_string())?;
    }
    Ok(())
}

/// The few functions of ONNX Runtime that are needed, called through its C interface.
#[cfg(windows)]
mod onnx {
    use std::ffi::{CStr, c_char, c_void};
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::ptr::{null, null_mut};

    type Handle = *mut c_void;
    type Status = *mut c_void;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn LoadLibraryExW(file: *const u16, reserved: Handle, flags: u32) -> Handle;
        fn GetProcAddress(module: Handle, name: *const c_char) -> *const c_void;
    }
    const LOAD_WITH_ALTERED_SEARCH_PATH: u32 = 8;

    #[repr(C)]
    struct ApiBase {
        get_api: unsafe extern "system" fn(u32) -> *const [*const c_void; 100],
        version: unsafe extern "system" fn() -> *const c_char,
    }

    // `OrtApi` is a table that only ever grows at its end. These are places in that table,
    // from onnxruntime_c_api.h 1.20, and `API_VERSION` asks for a table of that kind.
    const API_VERSION: u32 = 20;
    const GET_ERROR_MESSAGE: usize = 2;
    const CREATE_ENV: usize = 3;
    const CREATE_SESSION: usize = 7;
    const RUN: usize = 9;
    const CREATE_SESSION_OPTIONS: usize = 10;
    const SET_OPTIMIZATION: usize = 23;
    const SET_THREADS: usize = 24;
    const CREATE_TENSOR: usize = 49;
    const TENSOR_DATA: usize = 51;
    const ELEMENT_COUNT: usize = 64;
    const TENSOR_SHAPE: usize = 65;
    const CREATE_CPU_MEMORY: usize = 69;
    const RELEASE_STATUS: usize = 93;
    const RELEASE_VALUE: usize = 96;
    const RELEASE_SHAPE: usize = 99;

    const FLOAT: i32 = 1;
    const INT64: i32 = 7;
    const WARNING: i32 = 2;
    const BASIC: i32 = 1;

    pub struct Model {
        api: *const [*const c_void; 100],
        session: Handle,
        memory: Handle,
    }

    /// Calls one entry of the table as a function with the given argument types.
    macro_rules! call {
        ($api:expr, $at:expr, ($($kind:ty),*) -> $result:ty, $($argument:expr),*) => {{
            let entry: unsafe extern "system" fn($($kind),*) -> $result =
                std::mem::transmute((*$api)[$at]);
            entry($($argument),*)
        }};
    }

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(Some(0)).collect()
    }

    impl Model {
        fn check(&self, status: Status) -> Result<(), String> {
            if status.is_null() {
                return Ok(());
            }
            // SAFETY: a status that is not null holds a message until it is released.
            unsafe {
                let message = call!(self.api, GET_ERROR_MESSAGE, (Status) -> *const c_char, status);
                let text = CStr::from_ptr(message).to_string_lossy().into_owned();
                call!(self.api, RELEASE_STATUS, (Status) -> (), status);
                Err(text)
            }
        }

        pub fn load(runtime: &Path, file: &Path) -> Result<Self, String> {
            let threads = std::thread::available_parallelism()
                .map_or(2, |count| count.get() / 2)
                .clamp(2, 4) as i32;
            // SAFETY: the library is the checked download, the table matches its header, and
            // every pointer stays valid during its call. The process keeps these objects.
            unsafe {
                let library = LoadLibraryExW(
                    wide(runtime).as_ptr(),
                    null_mut(),
                    LOAD_WITH_ALTERED_SEARCH_PATH,
                );
                if library.is_null() {
                    return Err(std::io::Error::last_os_error().to_string());
                }
                let entry = GetProcAddress(library, c"OrtGetApiBase".as_ptr());
                if entry.is_null() {
                    return Err("OrtGetApiBase is missing".to_string());
                }
                let base: unsafe extern "system" fn() -> *const ApiBase =
                    std::mem::transmute(entry);
                let api = ((*base()).get_api)(API_VERSION);
                if api.is_null() {
                    return Err("unsupported ONNX Runtime".to_string());
                }
                let mut model = Model {
                    api,
                    session: null_mut(),
                    memory: null_mut(),
                };
                let (mut env, mut options) = (null_mut(), null_mut());
                model.check(call!(
                    api, CREATE_ENV, (i32, *const c_char, *mut Handle) -> Status,
                    WARNING, c"yujie".as_ptr(), &mut env
                ))?;
                model.check(call!(
                    api, CREATE_SESSION_OPTIONS, (*mut Handle) -> Status, &mut options
                ))?;
                model.check(call!(api, SET_THREADS, (Handle, i32) -> Status, options, threads))?;
                model
                    .check(call!(api, SET_OPTIMIZATION, (Handle, i32) -> Status, options, BASIC))?;
                let mut session = null_mut();
                model.check(call!(
                    api, CREATE_SESSION,
                    (Handle, *const u16, Handle, *mut Handle) -> Status,
                    env, wide(file).as_ptr(), options, &mut session
                ))?;
                let mut memory = null_mut();
                model.check(call!(
                    api, CREATE_CPU_MEMORY, (i32, i32, *mut Handle) -> Status, 0, 0, &mut memory
                ))?;
                model.session = session;
                model.memory = memory;
                Ok(model)
            }
        }

        fn tensor<T>(&self, data: &mut [T], shape: &[i64], kind: i32) -> Result<Handle, String> {
            let mut value = null_mut();
            // SAFETY: the caller keeps `data` alive until the value is released.
            self.check(unsafe {
                call!(
                    self.api, CREATE_TENSOR,
                    (Handle, Handle, usize, *const i64, usize, i32, *mut Handle) -> Status,
                    self.memory, data.as_mut_ptr().cast(), size_of_val(data),
                    shape.as_ptr(), shape.len(), kind, &mut value
                )
            })?;
            Ok(value)
        }

        pub fn speak(&self, tokens: &mut [i64], style: &mut [f32]) -> Result<Vec<f32>, String> {
            let mut speed = [1f32];
            let shapes = ([1, tokens.len() as i64], [1, style.len() as i64]);
            let inputs = [
                self.tensor(tokens, &shapes.0, INT64)?,
                self.tensor(style, &shapes.1, FLOAT)?,
                self.tensor(&mut speed, &[1], FLOAT)?,
            ];
            let names = [c"tokens".as_ptr(), c"style".as_ptr(), c"speed".as_ptr()];
            let output_name = [c"audio".as_ptr()];
            let mut output = null_mut();
            // SAFETY: names, inputs and the buffers behind them live until the end of this
            // function. The samples are copied before their value is released.
            unsafe {
                let ran = self.check(call!(
                    self.api, RUN,
                    (Handle, *const c_void, *const *const c_char, *const Handle, usize,
                     *const *const c_char, usize, *mut Handle) -> Status,
                    self.session, null(), names.as_ptr(), inputs.as_ptr(), inputs.len(),
                    output_name.as_ptr(), 1, &mut output
                ));
                let samples = ran.and_then(|()| {
                    let (mut shape, mut count, mut data) = (null_mut(), 0usize, null_mut());
                    self.check(call!(
                        self.api, TENSOR_SHAPE, (Handle, *mut Handle) -> Status, output, &mut shape
                    ))?;
                    let counted = self.check(call!(
                        self.api, ELEMENT_COUNT, (Handle, *mut usize) -> Status, shape, &mut count
                    ));
                    call!(self.api, RELEASE_SHAPE, (Handle) -> (), shape);
                    counted?;
                    self.check(call!(
                        self.api, TENSOR_DATA, (Handle, *mut Handle) -> Status, output, &mut data
                    ))?;
                    Ok(std::slice::from_raw_parts(data.cast::<f32>(), count).to_vec())
                });
                for value in inputs.into_iter().chain([output]) {
                    if !value.is_null() {
                        call!(self.api, RELEASE_VALUE, (Handle) -> (), value);
                    }
                }
                samples
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accents_come_from_their_own_list() {
        let none = HashMap::new();
        let say = |word, british| sounds(word, british, &none);
        assert_eq!(say("Schedule", true).unwrap(), "ʃˈɛdjuːl");
        assert_eq!(say("schedule", false).unwrap(), "skˈɛʤˌul");
        assert_eq!(say("bath", true).unwrap(), "bˈɑːθ");
        // The first and last words of the list.
        for line in [WORDS.lines().next(), WORDS.lines().last()] {
            let word = line.unwrap().split('\t').next().unwrap();
            assert!(say(word, true).or(say(word, false)).is_some(), "{word}");
        }
        assert_eq!(say("qzxv", true), None);
        // The American dictionary never fills in for British English.
        let cmu = HashMap::from([(
            "zzword".into(),
            vec![vec!["W".into(), "ER1".into(), "D".into()]],
        )]);
        assert_eq!(sounds("zzword", false, &cmu).unwrap(), "wˈɜɹd");
        assert_eq!(sounds("zzword", true, &cmu), None);
    }

    #[test]
    fn every_listed_sound_has_a_token() {
        let mut missing = std::collections::BTreeSet::new();
        for line in WORDS.lines() {
            for sounds in line.split('\t').skip(1).filter(|sounds| *sounds != "=") {
                missing.extend(sounds.chars().filter(|symbol| token(*symbol).is_none()));
            }
        }
        assert!(missing.is_empty(), "{missing:?}");
    }

    /// Hides listed words that have a regular ending, and compares the rules with the list.
    #[test]
    fn endings_agree_with_the_word_list() {
        let plain = |sounds: &str| -> String {
            // Dictionaries differ among themselves in weak vowels and stress marks.
            let same = sounds
                .replace(['ᵻ', 'ᵊ', 'ɪ', 'i', 'ʊ', 'ɛ'], "ə")
                .replace("əə", "ə")
                .replace("əl", "l")
                .replace('ŋ', "n");
            same.chars()
                .filter(|symbol| !"ˈˌː".contains(*symbol))
                .collect()
        };
        for british in [false, true] {
            for ending in ["s", "ed", "ing", "est", "ness", "less", "ly"] {
                let (mut right, mut all, mut wrong) = (0, 0, Vec::new());
                for line in WORDS.lines() {
                    let word = line.split('\t').next().unwrap();
                    if !word.ends_with(ending) || word.contains(['-', '\'']) {
                        continue;
                    }
                    let Some(known) = listed(word, british) else {
                        continue;
                    };
                    let base = |stem: &str| {
                        (stem.len() > 2)
                            .then(|| listed(stem, british))?
                            .map(str::to_string)
                    };
                    let Some(guess) = with_ending(word, british, &base) else {
                        continue;
                    };
                    all += 1;
                    if plain(&guess) == plain(known) {
                        right += 1;
                    } else if wrong.len() < 400 {
                        wrong.push(format!("{word} {guess} / {known}"));
                    }
                }
                let some: Vec<_> = wrong.iter().step_by((wrong.len() / 8).max(1)).collect();
                assert!(right * 100 >= all * 89, "-{ending}: {right}/{all} {some:?}");
                println!("british {british} -{ending}: {right}/{all} {some:?}");
            }
        }
    }

    #[test]
    fn most_inflected_words_can_be_spoken() {
        let cmu = super::super::load_pronunciations().unwrap();
        let common: std::collections::HashSet<&str> = include_str!("../assets/data/tiers.tsv")
            .lines()
            .filter_map(|line| line.split_once('\t'))
            .flat_map(|(_, words)| words.split(' '))
            .collect();
        let words: Vec<(&str, bool)> = include_str!("../assets/data/forms.tsv")
            .lines()
            .filter_map(|line| line.split_once('\t'))
            .filter(|(word, _)| word.bytes().all(|byte| byte.is_ascii_lowercase()))
            .map(|(word, lemma)| {
                let lemma = lemma.split(':').next().unwrap_or("");
                (word, common.contains(lemma))
            })
            .collect();
        for (british, only_common) in [(false, false), (false, true), (true, false), (true, true)] {
            let chosen = || words.iter().filter(|(_, common)| *common || !only_common);
            let silent: Vec<_> = chosen()
                .filter(|(word, _)| sounds(word, british, &cmu).is_none())
                .map(|(word, _)| *word)
                .collect();
            let (all, lost) = (chosen().count(), silent.len());
            let some: Vec<_> = silent.iter().step_by((lost / 12).max(1)).collect();
            println!("british {british} common {only_common}: silent {lost}/{all} {some:?}");
            assert!(lost * 100 < all * if only_common { 2 } else { 15 });
        }
    }
}
