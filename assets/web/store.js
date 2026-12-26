// A page-local mirror for reads. Publish changes only after SQLite commits.
(() => {
  const native = !!window.readerToken;
  const token = window.readerToken || location.hash.slice(1);
  delete window.readerToken;
  const original = window.fetch.bind(window);
  window.fetch = (input, options = {}) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin !== location.origin || !/^\/(api|download)\//.test(url.pathname)) return original(input, options);
    const headers = new Headers(options.headers || (input instanceof Request ? input.headers : undefined));
    headers.set("X-Yujie-Token", token);
    return original(input, { ...options, headers, redirect: "error" });
  };

  async function request(op, payload = {}) {
    const response = await fetch("/api/store", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: readerMigration.encode({ op, ...payload }),
    });
    if (!response.ok) throw Error("Storage unavailable");
    return response.json();
  }

  // Existing edit, history and close handlers need an immediate commit result.
  function commit(changes, clear = false) {
    for (const key of Object.keys(changes)) changes[key] = readerMigration.normalize(key, changes[key]);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/store", false);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.setRequestHeader("X-Yujie-Token", token);
    xhr.send(JSON.stringify({ op: "write", changes, clear }));
    if (xhr.status !== 200) throw Error("Storage write failed");
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) delete items[key];
      else items[key] = value;
    }
  }

  // WebView2 intercepts this exact URL and returns our embedded document, even
  // when an unrelated application has bound the old port.
  function legacy(port, clear) {
    const old = "http://127.0.0.1:" + port;
    if (location.origin === old) return window.readOldProfile(clear);
    return new Promise((resolve, reject) => {
      const frame = document.createElement("iframe");
      frame.hidden = true;
      const timer = setTimeout(() => finish(), 15000);
      function finish(data) {
        clearTimeout(timer);
        window.removeEventListener("message", receive);
        frame.remove();
        if (data?.items) resolve(data.items);
        else reject(Error("Legacy profile unavailable"));
      }
      function receive(event) {
        if (event.origin === old && event.source === frame.contentWindow) finish(event.data);
      }
      window.addEventListener("message", receive);
      frame.onload = () => frame.contentWindow.postMessage(clear ? "clear" : "read", old);
      frame.src = old + "/__reader_legacy";
      document.body.append(frame);
    });
  }

  async function profiles(clear) {
    if (!native) return [];
    const sources = [];
    for (let port = 8765; port < 8795; port += 5) {
      const group = await Promise.all(Array.from({length:5}, async (_,i) =>
        [port+i, await legacy(port+i, clear)]));
      sources.push(...group);
    }
    return sources;
  }
  async function purge() {
    await profiles(true);
    await request("cleaned");
    for (const key of Object.keys(items)) {
      if (key.endsWith("-before-annotation-removal")) delete items[key];
    }
  }
  const tr = (zh,en) => (items["yujie-ui-locale-v1"] || navigator.language).startsWith("en") ? en : zh;
  function notify(message) {
    const notice = document.createElement("p");
    notice.setAttribute("role", "alert");
    notice.textContent = message;
    const dialog = document.createElement("dialog");
    const close = document.createElement("button");
    dialog.className = "editor-dialog storage-dialog";
    close.className = "button primary";
    close.textContent = tr("知道了","OK");
    close.onclick = () => dialog.close();
    dialog.append(notice,close);
    document.body.append(dialog);
    dialog.showModal();
  }
  function warn() {
    notify(tr("旧版副本清理未完成，下次打开时会重试。","Old data could not be cleared. The app will retry at the next launch."));
  }

  const items = Object.create(null);
  let recoveryQueue = Promise.resolve();
  class ReaderStorage {
    getItem(key) { return items[key] ?? null; }
    setItem(key, value) { commit({ [key]: String(value) }); }
    removeItem(key) { commit({ [key]: null }); }
    toJSON() { return items; }
    change(changes, clear) {
      commit(changes, clear);
      if (clear) purge().catch(warn);
    }
    // Never let a delayed emergency save finish after the user discarded it.
    recovery(op, draft) {
      const next = recoveryQueue.then(() => request(op, { draft })).then(value => {
        if (op === "recover" && value?.damagedCopy) {
          notify(tr("应急副本损坏，已保留原文件。继续使用文章库。","The damaged recovery file was preserved. Your article library is available.") + " " + value.damagedCopy);
          return null;
        }
        return value;
      });
      recoveryQueue = next.catch(() => {});
      return next;
    }
  }

  async function start() {
    if (!/^[0-9a-f]{64}$/.test(token)) throw Error("No session");
    let snapshot = await request("load");
    if (snapshot.import) {
      const data = readerMigration.merge(await profiles(false));
      snapshot = await request("import", data);
    }
    Object.assign(items, snapshot.items);
    if (snapshot.rejected) notify(tr("旧数据中有无法直接导入的内容，原始记录已单独保留。","Some old data needed repair. The original records have been preserved separately."));
    if (snapshot.copyWarning) warn();
    if (snapshot.cleanup) await purge().catch(warn);
    setInterval(async () => {
      try { if (await request("due")) await purge(); } catch { warn(); }
    }, 3600000);
    window.readerStore = new ReaderStorage();
    window.dispatchEvent(new Event("reader-storage-ready"));
    for (const file of ["i18n", "history", "editor-tools", "pagination", "tour", "app"]) {
      const script = document.createElement("script");
      script.src = "/" + file + ".js";
      script.async = false;
      document.body.append(script);
    }
  }

  window.storageUnavailable = async error => {
    console.warn("Could not open article storage", error);
    document.documentElement.dataset.theme ||= items["cijing-theme"] ||
      (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    const dialog = document.createElement("dialog");
    dialog.className = "editor-dialog storage-dialog";
    dialog.addEventListener("cancel", event => event.preventDefault());
    const text = document.createElement("p");
    text.textContent = tr("文章库无法读取或迁移未完成。已暂停编辑，原数据不会被空白内容覆盖。请检查存储空间后重试。","Could not open or migrate your article library. Editing is paused to protect your data. Check available storage and retry.");
    const retry = document.createElement("button");
    retry.className = "button primary";
    retry.textContent = tr("重试","Retry");
    retry.onclick = () => location.reload();
    dialog.append(text, retry);
    document.body.append(dialog);
    dialog.showModal();
    try {
      const draft = await request("recover");
      if (draft?.damagedCopy) {
        notify(tr("已保留损坏的应急副本：","Damaged recovery file preserved: ") + draft.damagedCopy);
      } else if (draft) {
        const copy = document.createElement("textarea");
        copy.readOnly = true;
        copy.value = [draft.fields?.title, draft.article].join("\n");
        dialog.insertBefore(copy, retry);
      }
    } catch { /* Never replace an unreadable recovery file. */ }
    if (!await request("canRestart").catch(() => false)) return;
    const restart = document.createElement("button");
    restart.className = "button";
    restart.id = "archiveAndRestart";
    restart.textContent = tr("保留损坏文件并重新开始", "Keep damaged files and start over");
    dialog.append(restart);
    restart.onclick = () => {
      const confirm = document.createElement("dialog");
      confirm.className = "editor-dialog storage-dialog";
      const warning = document.createElement("p");
      warning.textContent = tr(
        "确定重新开始？原文章库和应急副本将封存到单独的文件夹。新库为空，原文章、历史和设置需要另行恢复。",
        "Start over? Your existing library and recovery file will be archived in a separate folder. The new library will be empty. Old articles, history and settings must be recovered separately."
      );
      const cancel = document.createElement("button");
      cancel.className = "button";
      cancel.textContent = tr("取消","Cancel");
      cancel.onclick = () => { confirm.close(); confirm.remove(); };
      const proceed = document.createElement("button");
      proceed.className = "button primary";
      proceed.id = "confirmArchive";
      proceed.textContent = tr("确认封存并新建文章库","Archive and create empty library");
      proceed.onclick = async () => {
        cancel.disabled = proceed.disabled = true;
        try {
          const { archive } = await request("restart", { confirmed:true });
          warning.textContent = tr("原文件已保留在 ","Your previous files are stored in ") + archive;
          cancel.remove();
          proceed.textContent = tr("打开新文章库","Open new library");
          proceed.onclick = () => location.reload();
          proceed.disabled = false;
        } catch {
          warning.textContent = tr("未能完成重建。请检查存储空间和文件权限后重试。","Could not rebuild the library. Check disk space and permissions and retry.");
          cancel.disabled = false;
        }
      };
      confirm.append(warning,cancel,proceed);
      confirm.addEventListener("cancel", event => { if (cancel.disabled) event.preventDefault(); });
      confirm.onclose = () => confirm.remove();
      document.body.append(confirm);
      confirm.showModal();
      cancel.focus();
    };
  };
  document.querySelector("main").inert = true;
  start().catch(window.storageUnavailable);
})();
