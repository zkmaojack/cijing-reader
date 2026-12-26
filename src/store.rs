//! The desktop profile owns this database. Ports and executable paths are not identities.
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const DRAFT: &str = "cijing-editor-draft-v2";
const HISTORY: &str = "cijing-editor-history-v2";
const NOTES: &str = "yujie-history-notes-v1";
const RETENTION: i64 = 30 * 86400;

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

fn validate(key: &str, raw: &str) -> Result<()> {
    match key {
        DRAFT => check_draft(&serde_json::from_str(raw)?)?,
        HISTORY => {
            let entries: Vec<Value> = serde_json::from_str(raw)?;
            for entry in entries {
                check_draft(&entry["draft"])?;
            }
        }
        NOTES => {
            serde_json::from_str::<serde_json::Map<String, Value>>(raw)?;
        }
        "cijing-editor-draft-v2-before-annotation-removal"
        | "cijing-editor-history-v2-before-annotation-removal"
        | "cijing-theme"
        | "cijing-preview-zoom-v1"
        | "cijing-pane-layout-v2"
        | "yujie-context-gloss"
        | "yujie-ui-locale-v1"
        | "yujie-tour-done-v1" => {}
        _ => return Err("Unknown storage key".into()),
    }
    Ok(())
}

fn check_draft(draft: &Value) -> Result<()> {
    if !draft["article"].is_string() {
        return Err("Unreadable article".into());
    }
    Ok(())
}

pub struct Store {
    root: PathBuf,
    // Also serialize emergency file operations with draft commits.
    db: Mutex<Option<Connection>>,
}

fn atomic_file(path: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = path.with_extension("writing");
    let mut file = fs::File::create(&tmp)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    drop(file);
    fs::rename(tmp, path)?;
    Ok(())
}

fn remove(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => Err(err.into()),
        _ => Ok(()),
    }
}

impl Store {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            db: Mutex::new(None),
        }
    }

    fn open(&self) -> Result<Connection> {
        // An interruption between the two directory renames must not start a
        // second migration from old WebView data.
        let pending = self.root.with_extension("restart");
        if !self.root.try_exists()? && pending.join("migrated").try_exists()? {
            fs::rename(pending, &self.root)?;
        }
        fs::create_dir_all(&self.root)?;
        let file = self.root.join("reader.db");
        let migrated = self.root.join("migrated").try_exists()?;
        if migrated && !file.try_exists()? {
            return Err("Missing database".into());
        }
        let db = Connection::open(file)?;
        db.busy_timeout(std::time::Duration::from_millis(450))?;
        db.execute_batch("PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;")?;
        if db.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))? != "ok" {
            return Err("SQLite integrity check failed".into());
        }
        if !migrated {
            db.execute_batch("CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS migration(id INTEGER PRIMARY KEY CHECK(id=1), completed INTEGER NOT NULL, purge INTEGER NOT NULL DEFAULT 0, cleaned INTEGER NOT NULL DEFAULT 0);")?;
        }
        Ok(db)
    }

    fn damaged(&self) -> Result<bool> {
        let path = self.root.join("reader.db");
        if !self.root.join("migrated").is_file() || !path.is_file() {
            return Ok(false);
        }
        if path.metadata()?.len() == 0 {
            return Ok(true);
        }
        let probe = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .and_then(|db| {
                db.busy_timeout(std::time::Duration::from_millis(300))?;
                db.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))
            });
        Ok(match probe {
            Ok(result) => result != "ok",
            Err(err) => matches!(
                err.sqlite_error_code(),
                Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)
            ),
        })
    }

    fn restart(&self) -> Result<Value> {
        if !self.damaged()? {
            return Err("No confirmed database damage".into());
        }
        let suffix = format!("{}-{:016x}", now(), getrandom::u64()?);
        let archive = self.root.with_extension(format!("damaged-{suffix}"));
        let staging = self.root.with_extension(format!("new-{suffix}"));
        let pending = self.root.with_extension("restart");
        // Keep the original retention deadline even if the database is unreadable.
        let completed = self
            .root
            .join("migrated")
            .metadata()?
            .modified()?
            .duration_since(UNIX_EPOCH)?
            .as_secs() as i64;
        fs::create_dir(&staging)?;
        {
            let fresh = Store::new(staging.clone());
            fresh.request(r#"{"op":"import","items":{}}"#)?;
            let db = fresh.open()?;
            db.execute("UPDATE migration SET completed=?1", [completed])?;
        }
        if pending.try_exists()? {
            fs::rename(
                &pending,
                self.root.with_extension(format!("unused-{suffix}")),
            )?;
        }
        fs::rename(&staging, &pending)?;
        // Preserve the database, its journal and emergency file together.
        fs::rename(&self.root, &archive)?;
        if let Err(error) = fs::rename(&pending, &self.root) {
            let _ = fs::rename(&archive, &self.root);
            return Err(error.into());
        }
        Ok(json!({"archive":archive.display().to_string()}))
    }

    fn snapshot(&self, db: &Connection) -> Result<Value> {
        let mut items = serde_json::Map::new();
        let mut stmt = db.prepare("SELECT key,value FROM kv")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let key: String = row.get(0)?;
            let raw: String = row.get(1)?;
            validate(&key, &raw)?;
            items.insert(key, Value::String(raw));
        }
        Ok(Value::Object(items))
    }

    fn cleanup_due(db: &Connection, time: i64) -> Result<bool> {
        Ok(db.query_row(
            "SELECT cleaned=0 AND (purge=1 OR completed<=?1) FROM migration WHERE id=1",
            [time - RETENTION],
            |r| r.get(0),
        )?)
    }

    // Never descend into user archives or remove the live recovery file.
    fn clean_recovery_copies(&self, all: bool, time: i64) -> Result<()> {
        for entry in fs::read_dir(&self.root)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(suffix) = name
                .to_str()
                .and_then(|s| s.strip_prefix("recovery-damaged-"))
                .and_then(|s| s.strip_suffix(".json"))
            else {
                continue;
            };
            let expired = suffix
                .split_once('-')
                .and_then(|(timestamp, _)| timestamp.parse::<i64>().ok())
                .is_some_and(|stamp| stamp <= time - RETENTION);
            if (all || expired) && entry.file_type()?.is_file() {
                remove(&entry.path())?;
            }
        }
        Ok(())
    }

    // WebView2 has not opened its LevelDB files yet. Only remove the private
    // profile stores after a committed migration and a completed logical purge.
    pub fn sweep_profile(&self, profile: &Path) -> Result<()> {
        if !self.root.join("migrated").try_exists()? {
            return Ok(());
        }
        let db = self.open()?;
        let pending: bool = db.query_row(
            "SELECT cleaned=1 AND purge<>2 FROM migration WHERE id=1",
            [],
            |r| r.get(0),
        )?;
        if !pending {
            return Ok(());
        }
        for name in ["Local Storage", "IndexedDB"] {
            let mut dir = profile.to_owned();
            for part in ["", "EBWebView", "Default", name] {
                if !part.is_empty() {
                    dir.push(part);
                }
                if !dir.try_exists()? {
                    break;
                }
                let meta = dir.symlink_metadata()?;
                if !meta.is_dir() || meta.is_symlink() {
                    return Err("Unexpected profile path".into());
                }
                #[cfg(windows)]
                if std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0 {
                    return Err("Refusing to follow a profile reparse point".into());
                }
                if part == name {
                    fs::remove_dir_all(&dir)?;
                }
            }
        }
        db.execute("UPDATE migration SET purge=2 WHERE id=1", [])?;
        Ok(())
    }

    pub fn request(&self, body: &str) -> Result<Value> {
        let input: Value = serde_json::from_str(body)?;
        let op = input["op"].as_str().ok_or("Missing operation")?;
        let mut lock = self.db.lock().map_err(|_| "Storage lock failed")?;
        let copy = self.root.join("recovery.json");
        match op {
            "canRestart" => return Ok(json!(self.damaged()?)),
            "restart" if input["confirmed"] == true => {
                *lock = None;
                return self.restart();
            }
            "recover" => {
                return match fs::read(&copy) {
                    Ok(bytes) => {
                        if let Ok(draft) = serde_json::from_slice::<Value>(&bytes)
                            && check_draft(&draft).is_ok()
                        {
                            Ok(draft)
                        } else {
                            let name = format!(
                                "recovery-damaged-{}-{:016x}.json",
                                now(),
                                getrandom::u64()?
                            );
                            fs::rename(&copy, self.root.join(&name))?;
                            Ok(json!({"damagedCopy":name}))
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
                    Err(e) => Err(e.into()),
                };
            }
            "backup" => {
                check_draft(&input["draft"])?;
                fs::create_dir_all(&self.root)?;
                atomic_file(&copy, &serde_json::to_vec(&input["draft"])?)?;
                return Ok(Value::Null);
            }
            "discard" => {
                remove(&copy)?;
                return Ok(Value::Null);
            }
            _ => {}
        }
        if lock.is_none() {
            *lock = Some(self.open()?);
        }
        let db = lock.as_mut().ok_or("Unavailable database")?;
        let marker = self.root.join("migrated");
        let migrated = db
            .query_row("SELECT completed FROM migration WHERE id=1", [], |row| {
                row.get::<_, i64>(0)
            })
            .optional()?
            .is_some();
        if !migrated {
            if marker.try_exists()? {
                return Err("Missing migration record".into());
            }
            if op == "load" {
                return Ok(json!({"import":true}));
            }
            if op != "import" {
                return Err("Migration incomplete".into());
            }
            let tx = db.transaction()?;
            let items = input["items"].as_object().ok_or("Missing legacy data")?;
            for (key, value) in items {
                let raw = value.as_str().ok_or("Invalid legacy value")?;
                validate(key, raw)?;
                tx.execute("INSERT INTO kv VALUES(?1,?2)", params![key, raw])?;
            }
            if self.snapshot(&tx)? != input["items"] {
                return Err("Migration verification failed".into());
            }
            if let Some(bad) = input["rejected"].as_array() {
                tx.execute_batch(
                    "CREATE TABLE IF NOT EXISTS legacy_rejected(original TEXT NOT NULL)",
                )?;
                for item in bad {
                    tx.execute(
                        "INSERT INTO legacy_rejected VALUES(?1)",
                        [item.as_str().ok_or("Invalid quarantine record")?],
                    )?;
                }
            }
            tx.execute("INSERT INTO migration(id,completed) VALUES(1,?1)", [now()])?;
            #[cfg(test)]
            if self
                .root
                .file_name()
                .is_some_and(|s| s == "interrupt-before-commit")
                && std::env::var_os("YUJIE_TEST_CRASH").as_deref() == Some(self.root.as_os_str())
            {
                // Stop the isolated test process without unwinding the transaction.
                std::process::exit(73);
            }
            tx.commit()?;
        }
        match op {
            "load" | "import" => {
                let items = self.snapshot(db)?;
                if !marker.try_exists()? {
                    atomic_file(&marker, b"1")?;
                }
                let cleanup = Self::cleanup_due(db, now())?;
                let copy_warning = !cleanup && self.clean_recovery_copies(false, now()).is_err();
                Ok(
                    json!({"items":items,"cleanup":cleanup,"copyWarning":copy_warning,
                    "rejected":!migrated && input["rejected"].as_array().is_some_and(|a|!a.is_empty())}),
                )
            }
            "due" => {
                let due = Self::cleanup_due(db, now())?;
                if !due {
                    self.clean_recovery_copies(false, now())?;
                }
                Ok(json!(due))
            }
            "cleaned" => {
                let tx = db.transaction()?;
                if Self::cleanup_due(&tx, now())? {
                    self.clean_recovery_copies(true, now())?;
                    tx.execute_batch("DROP TABLE IF EXISTS legacy_rejected")?;
                    tx.execute(
                        "DELETE FROM kv WHERE key LIKE '%-before-annotation-removal'",
                        [],
                    )?;
                    tx.execute("UPDATE migration SET cleaned=1 WHERE id=1", [])?;
                }
                tx.commit()?;
                Ok(Value::Null)
            }
            "write" => {
                let changes = input["changes"].as_object().ok_or("Missing changes")?;
                let tx = db.transaction()?;
                for (key, value) in changes {
                    if value.is_null() {
                        if !matches!(key.as_str(), DRAFT | HISTORY | NOTES) {
                            validate(key, "")?;
                        }
                        tx.execute("DELETE FROM kv WHERE key=?1", [key])?;
                    } else {
                        let raw = value.as_str().ok_or("Expected string")?;
                        validate(key, raw)?;
                        tx.execute("INSERT OR REPLACE INTO kv VALUES(?1,?2)", params![key, raw])?;
                    }
                }
                if input["clear"] == true {
                    tx.execute("UPDATE migration SET purge=1, cleaned=0 WHERE id=1", [])?;
                }
                tx.commit()?;
                Ok(Value::Null)
            }
            _ => Err("Unknown operation".into()),
        }
    }

    pub fn remaining(&self, current: &str) -> Result<String> {
        let lock = self.db.lock().map_err(|_| "Storage lock failed")?;
        let db = lock.as_ref().ok_or("No history database")?;
        db.query_row("SELECT completed FROM migration WHERE id=1", [], |_| Ok(()))?;
        let raw: Option<String> = db
            .query_row("SELECT value FROM kv WHERE key=?1", [HISTORY], |r| r.get(0))
            .optional()?;
        let entries: Vec<Value> = serde_json::from_str(raw.as_deref().unwrap_or("[]"))?;
        let mut texts = vec![current.to_owned()];
        for entry in entries {
            let draft = &entry["draft"];
            check_draft(draft)?;
            for field in [&draft["fields"]["title"], &draft["article"]] {
                texts.push(field.as_str().unwrap_or("").replace("[[分页]]", " "));
            }
        }
        Ok(texts.join("\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("reader-test-{:x}", getrandom::u64().unwrap()));
            fs::create_dir(&root).unwrap();
            Self(root)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn import() -> Value {
        json!({"op":"import","items":{
            DRAFT:json!({"article":"The river is quiet."}).to_string(),
            HISTORY:json!([{"draft":{"article":"An otter swims."}}]).to_string(),
            NOTES:"{}", "cijing-theme":"dark"
        }})
    }
    #[test]
    fn interrupted_import_retries_without_duplicates() {
        if let Some(folder) = std::env::var_os("YUJIE_TEST_CRASH") {
            let _ = Store::new(folder.into()).request(&import().to_string());
            panic!("transaction did not reach interruption");
        }
        let temp = Temp::new();
        let root = temp.0.join("interrupt-before-commit");
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "store::tests::interrupted_import_retries_without_duplicates",
            ])
            .env("YUJIE_TEST_CRASH", &root)
            .status()
            .unwrap();
        assert_eq!(child.code(), Some(73));
        assert!(!root.join("migrated").exists());
        let store = Store::new(root);
        assert_eq!(store.request(r#"{"op":"load"}"#).unwrap()["import"], true);
        let data = import();
        assert_eq!(
            store.request(&data.to_string()).unwrap()["items"],
            data["items"]
        );
        store
            .request(&json!({"op":"write","changes":{HISTORY:"[]"}}).to_string())
            .unwrap();
        assert_eq!(
            store.request(&data.to_string()).unwrap()["items"][HISTORY],
            "[]"
        );
    }
    #[test]
    fn retention_starts_at_commit_and_clear_all_requests_immediate_cleanup() {
        let temp = Temp::new();
        let store = Store::new(temp.0.clone());
        let mut bad = import();
        bad["items"][HISTORY] = json!("invalid");
        assert!(store.request(&bad.to_string()).is_err());
        assert!(store.request(r#"{"op":"due"}"#).is_err());
        store.request(&import().to_string()).unwrap();
        {
            let lock = store.db.lock().unwrap();
            let db = lock.as_ref().unwrap();
            let t: i64 = db
                .query_row("SELECT completed FROM migration", [], |r| r.get(0))
                .unwrap();
            assert!(!Store::cleanup_due(db, t + RETENTION - 1).unwrap());
            assert!(Store::cleanup_due(db, t + RETENTION).unwrap());
        }
        store
            .request(&json!({"op":"write","changes":{HISTORY:"[]"},"clear":true}).to_string())
            .unwrap();
        assert_eq!(store.request(r#"{"op":"due"}"#).unwrap(), true);
        store.request(r#"{"op":"cleaned"}"#).unwrap();
        assert_eq!(store.request(r#"{"op":"due"}"#).unwrap(), false);
    }
    #[test]
    fn recovery_cleanup_respects_archives_expiry_and_repeated_clear() {
        let temp = Temp::new();
        let root = temp.0.join("storage");
        let store = Store::new(root.clone());
        store.request(&import().to_string()).unwrap();
        let archive = temp.0.join("storage.damaged-test");
        fs::create_dir(&archive).unwrap();
        let filename = format!("recovery-damaged-{}-test.json", now());
        let quarantined = root.join(&filename);
        let preserved = archive.join(&filename);
        let active = root.join("recovery.json");
        for path in [&quarantined, &preserved, &active] {
            fs::write(path, b"test").unwrap();
        }
        assert_eq!(store.request(r#"{"op":"due"}"#).unwrap(), false);
        assert!(quarantined.exists());
        store
            .open()
            .unwrap()
            .execute("UPDATE migration SET completed=?1", [now() - RETENTION])
            .unwrap();
        store.request(r#"{"op":"cleaned"}"#).unwrap();
        assert!(!quarantined.exists());
        fs::write(&quarantined, b"new damaged copy").unwrap();
        store
            .request(&json!({"op":"write","changes":{HISTORY:"[]"},"clear":true}).to_string())
            .unwrap();
        store.request(r#"{"op":"cleaned"}"#).unwrap();
        assert!(!quarantined.exists());
        let expired = root.join("recovery-damaged-100-test.json");
        fs::write(&expired, b"expired").unwrap();
        store.request(r#"{"op":"due"}"#).unwrap();
        assert!(!expired.exists());
        assert!(active.exists() && preserved.exists());
    }

    #[test]
    fn healthy_or_busy_database_cannot_be_restarted() {
        let temp = Temp::new();
        let store = Store::new(temp.0.join("storage"));
        store.request(&import().to_string()).unwrap();
        let attempt = r#"{"op":"restart","confirmed":true}"#;
        assert!(store.request(attempt).is_err());
        let connection = store.open().unwrap();
        connection.execute_batch("BEGIN EXCLUSIVE").unwrap();
        assert!(store.request(attempt).is_err());
        connection.execute_batch("ROLLBACK").unwrap();
        assert_eq!(
            store.request(r#"{"op":"load"}"#).unwrap()["items"],
            import()["items"]
        );
    }

    #[test]
    fn preserve_rejected_data_and_corrupt_recovery() {
        let temp = Temp::new();
        let store = Store::new(temp.0.clone());
        let mut payload = import();
        let raw = r#"{"port":8766,"raw":"incomplete \ud83d"}"#;
        payload["rejected"] = json!([raw]);
        assert_eq!(
            store.request(&payload.to_string()).unwrap()["rejected"],
            true
        );
        let db = store.open().unwrap();
        assert_eq!(
            db.query_row("SELECT original FROM legacy_rejected", [], |r| r
                .get::<_, String>(0))
                .unwrap(),
            raw
        );
        fs::write(temp.0.join("recovery.json"), b"{broken").unwrap();
        let result = store.request(r#"{"op":"recover"}"#).unwrap();
        let saved = temp.0.join(result["damagedCopy"].as_str().unwrap());
        assert_eq!(fs::read(saved).unwrap(), b"{broken");
        assert!(store.request(r#"{"op":"recover"}"#).unwrap().is_null());
        assert_eq!(
            store.request(r#"{"op":"load"}"#).unwrap()["items"],
            payload["items"]
        );
    }

    #[test]
    fn restart_interrupted_between_renames_resumes_without_reimport() {
        let temp = Temp::new();
        let root = temp.0.join("storage");
        let store = Store::new(root.clone());
        store.request(&import().to_string()).unwrap();
        drop(store);
        fs::write(root.join("reader.db"), b"damaged").unwrap();
        let store = Store::new(root.clone());
        assert!(store.request(r#"{"op":"restart"}"#).is_err());
        let result = store
            .request(r#"{"op":"restart","confirmed":true}"#)
            .unwrap();
        let archived = Path::new(result["archive"].as_str().unwrap());
        assert_eq!(fs::read(archived.join("reader.db")).unwrap(), b"damaged");
        fs::rename(&root, root.with_extension("restart")).unwrap();
        assert_eq!(
            store.request(&import().to_string()).unwrap()["items"],
            json!({})
        );
    }

    #[test]
    fn corrupt_or_missing_database_cannot_silently_reimport_or_erase_recovery() {
        let temp = Temp::new();
        let store = Store::new(temp.0.clone());
        store.request(&import().to_string()).unwrap();
        store
            .request(r#"{"op":"backup","draft":{"article":"Last words."}}"#)
            .unwrap();
        drop(store);
        let path = temp.0.join("reader.db");
        fs::write(&path, b"broken").unwrap();
        let store = Store::new(temp.0.clone());
        assert!(store.request(r#"{"op":"load"}"#).is_err());
        assert_eq!(
            store.request(r#"{"op":"recover"}"#).unwrap()["article"],
            "Last words."
        );
        fs::remove_file(path).unwrap();
        assert!(store.request(&import().to_string()).is_err());
    }
    #[test]
    fn keep_uses_all_versions_and_unsaved_text_and_fails_closed() {
        let temp = Temp::new();
        let store = Store::new(temp.0.clone());
        let mut data = import();
        data["items"][HISTORY] = json!(
            json!([
                {"draft":{"article":"鸟".repeat(1_500_000),"fields":{"title":"Title"}}},
                {"draft":{"article":"Another version."}}
            ])
            .to_string()
        );
        store.request(&data.to_string()).unwrap();
        let kept = store.remaining("Work in progress.").unwrap();
        assert!(
            kept.len() > 4 * 1024 * 1024
                && kept.contains("Work in progress.")
                && kept.contains("Title")
                && kept.contains("Another version.")
        );
        store
            .db
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .execute("UPDATE kv SET value='bad' WHERE key=?1", [HISTORY])
            .unwrap();
        assert!(store.remaining("").is_err());
    }
}
