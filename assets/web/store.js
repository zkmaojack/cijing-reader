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
      body: JSON.stringify({ op, ...payload }),
    });
    if (!response.ok) throw Error("Storage unavailable");
    return response.json();
  }

  // Existing edit, history and close handlers need an immediate commit result.
  function commit(changes, clear = false) {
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
  const old = "http://127.0.0.1:8765";
  function legacy(clear) {
    if (location.origin === old || !native) return window.readOldProfile(clear);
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

  async function purge() {
    await legacy(true);
    await request("cleaned");
    for (const key of Object.keys(items)) {
      if (key.endsWith("-before-annotation-removal")) delete items[key];
    }
  }
  function warn() {
    const notice = document.createElement("p");
    notice.setAttribute("role", "alert");
    notice.textContent = "旧版副本清理未完成，下次打开时会重试。";
    document.body.prepend(notice);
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
      const next = recoveryQueue.then(() => request(op, { draft }));
      recoveryQueue = next.catch(() => {});
      return next;
    }
  }

  async function start() {
    if (!/^[0-9a-f]{64}$/.test(token)) throw Error("No session");
    let snapshot = await request("load");
    if (snapshot.import) snapshot = await request("import", { items: await legacy(false) });
    Object.assign(items, snapshot.items);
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
    const dialog = document.createElement("dialog");
    dialog.addEventListener("cancel", event => event.preventDefault());
    const text = document.createElement("p");
    text.textContent = "文章库无法读取或迁移未完成。已暂停编辑，原数据不会被空白内容覆盖。请检查存储空间后重试。";
    const retry = document.createElement("button");
    retry.textContent = "重试";
    retry.onclick = () => location.reload();
    dialog.append(text, retry);
    document.body.append(dialog);
    dialog.showModal();
    try {
      const draft = await request("recover");
      if (draft) {
        const copy = document.createElement("textarea");
        copy.readOnly = true;
        copy.value = [draft.fields?.title, draft.article].join("\n");
        dialog.append(copy);
      }
    } catch { /* Never replace an unreadable recovery file. */ }
  };
  document.querySelector("main").inert = true;
  start().catch(window.storageUnavailable);
})();
