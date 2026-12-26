// The history page. One row stands for one article, with its earlier versions folded below.
// Opening an article takes one click. Titles, topic words and the search by meaning come from
// the model on this computer; without it, the first line is the title and the search only
// compares text.
(() => {
  "use strict";
  const HISTORY_KEY = "cijing-editor-history-v2";
  const NOTES_KEY = "yujie-history-notes-v1";
  const BACKUP_KEYS = ["cijing-editor-draft-v2", HISTORY_KEY].map(key => key + "-before-annotation-removal");
  const MAX_ARTICLES = 30;
  const MAX_VERSIONS = 5;
  // The history shares its space with the draft, which must always fit.
  const MAX_CHARS = 2_500_000;
  const AUTOMATIC = "自动版本";
  const SHORT_PAUSE = 12_000;
  const LONG_PAUSE = 10 * 60_000;

  const find = selector => document.querySelector(selector);
  const tr = (zh, en) => window.YujieI18n?.getLocale() === "en" ? en : zh;
  const plain = text => String(text || "").replace(/\[\[分页\]\]/g, " ").replace(/\s+/g, " ").trim();
  const bodyOf = entry => entry.draft?.article || "";
  const titleOf = entry => entry.draft?.fields?.title?.trim() || "";
  const countWords = text => text.match(/[A-Za-z]+(?:[-'][A-Za-z]+)*/g)?.length || 0;
  const firstLine = text => plain(text.split("\n").find(line => plain(line))).slice(0, 80);
  const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  // Versions saved before 2.0.1 have no article id. Their title or first line groups them.
  const docOf = entry => entry.doc || "t:" + (titleOf(entry) || firstLine(bodyOf(entry)));
  const signature = draft => JSON.stringify([draft.article, draft.fields?.title]);

  let hooks;

  function readList(key, fallback) {
    try {
      const value = JSON.parse(readerStore.getItem(key) || "null");
      return Array.isArray(value) === Array.isArray(fallback) && value ? value : fallback;
    } catch {
      return fallback;
    }
  }
  const read = () => readList(HISTORY_KEY, []).filter(entry => entry?.draft && typeof entry.draft === "object");
  const readNotes = () => readList(NOTES_KEY, {});

  function writeNotes(notes) {
    const docs = new Set(read().map(docOf));
    try {
      readerStore.setItem(NOTES_KEY, JSON.stringify(Object.fromEntries(Object.entries(notes).filter(([doc]) => docs.has(doc)))));
    } catch (error) {
      console.warn("Could not save history titles", error.name);
    }
  }

  function trim(list) {
    // Only new versions use the rolling budget. Keep migrated versions in place.
    const recent = new Set(trimRecent(list.filter(entry => !entry.migrated)));
    return list.filter(entry => entry.migrated || recent.has(entry));
  }

  function trimRecent(list) {
    const kept = [], groups = new Map();
    for (const entry of list) {
      const doc = docOf(entry);
      if (!groups.has(doc) && groups.size >= MAX_ARTICLES) continue;
      groups.set(doc, [...groups.get(doc) || [], entry]);
      kept.push(entry);
    }
    // Automatic versions make room first, so the text from before a replacement stays longer.
    for (const versions of groups.values()) {
      const counted = versions.filter(entry => entry.doc);
      while (counted.length > MAX_VERSIONS) {
        const automatic = counted.findLastIndex((entry, at) => at > 0 && entry.reason === AUTOMATIC);
        const [gone] = counted.splice(automatic > 0 ? automatic : counted.length - 1, 1);
        kept.splice(kept.indexOf(gone), 1);
      }
    }
    const sizes = kept.map(entry => JSON.stringify(entry).length);
    let total = sizes.reduce((sum, size) => sum + size, 0);
    // Earlier versions go first, then the oldest articles. The newest entry always stays.
    for (const whole of [false, true]) {
      for (let i = kept.length - 1; i > 0 && total > MAX_CHARS; i--) {
        const newest = kept.findIndex(entry => docOf(entry) === docOf(kept[i])) === i;
        if (newest && !whole) continue;
        total -= sizes[i];
        kept.splice(i, 1);
        sizes.splice(i, 1);
      }
    }
    return kept;
  }

  const wordsOf = text => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];

  // Pasting another article over the current one starts a new row.
  function unrelated(before, after) {
    const long = text => new Set(text.toLowerCase().match(/[a-z]{4,}/g) || []);
    let a = long(before), b = long(after);
    // Short texts have too few long words to judge by, so every word counts.
    if (Math.min(a.size, b.size) < 12) [a, b] = [new Set(wordsOf(before)), new Set(wordsOf(after))];
    const small = Math.min(a.size, b.size);
    if (small < 3) return false;
    let shared = 0;
    for (const word of a) if (b.has(word)) shared++;
    return shared / small < 0.3;
  }

  // Whether nearly everything in the earlier version is still there, so that it may be replaced.
  function contains(after, before) {
    const text = draft => (draft.fields?.title || "") + "\n" + (draft.article || "");
    const left = new Map(), words = wordsOf(text(before));
    for (const word of wordsOf(text(after))) left.set(word, (left.get(word) || 0) + 1);
    let lost = 0;
    for (const word of words) {
      if (left.get(word)) left.set(word, left.get(word) - 1);
      else lost++;
    }
    // A word that was still being typed does not count as lost.
    return lost <= Math.max(words.length > 3 ? 1 : 0, words.length * 0.1) || plain(text(after)).startsWith(plain(text(before)));
  }

  /** Saves a version and returns the id of its article, or null when there is nothing to save. */
  function capture(reason, draft) {
    if (draft.sample || (!draft.article?.trim() && !draft.fields?.title?.trim())) return null;
    const list = read(), mark = signature(draft), now = draft.updatedAt || Date.now();
    let doc = draft.doc || docOf({ draft });
    const newest = list.findIndex(item => docOf(item) === doc);
    let same = list.findIndex(item => docOf(item) === doc && signature(item.draft) === mark);
    if (same < 0 && newest < 0) {
      // The same article pasted again joins its row, but only while that row ends with this text.
      const twin = list.findIndex(item => signature(item.draft) === mark);
      if (twin >= 0 && list.findIndex(item => docOf(item) === docOf(list[twin])) === twin) same = twin;
    }
    let entry;
    if (same >= 0) {
      [entry] = list.splice(same, 1);
      // Text about to be replaced must not stay an automatic version, which a later one may replace.
      const keep = reason !== AUTOMATIC && entry.reason === AUTOMATIC ? reason : entry.reason;
      if (same === 0 && keep === entry.reason) return docOf(entry);
      entry = { ...entry, doc: docOf(entry), timestamp: now, reason: keep };
    } else {
      let since = now;
      if (newest >= 0) {
        const last = list[newest], written = list.find(item => docOf(item) === doc && bodyOf(item).trim());
        if (written && unrelated(bodyOf(written), draft.article || "")) doc = newId();
        // Automatic versions within the same few minutes replace each other while nothing is lost.
        else if (!last.migrated && reason === AUTOMATIC && last.reason === AUTOMATIC && now - last.since < 5 * 60_000 && contains(draft, last.draft)) [{ since }] = list.splice(newest, 1);
      }
      entry = { id: newId(), timestamp: now, since, reason, doc, draft };
    }
    readerStore.setItem(HISTORY_KEY, JSON.stringify(trim([entry, ...list])));
    return docOf(entry);
  }

  // ---- Titles, topic words and search by meaning ----

  let working = false, pausedUntil = 0, timer = 0, lastInput = 0;

  async function ask(kind, text) {
    const response = await fetch("/api/article-info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, text }),
    });
    const data = await response.json();
    if (!data.ok) throw new Error(data.state);
    return data.text;
  }

  function hash(text) {
    let value = 0;
    for (const ch of text.slice(0, 1600)) value = (value * 31 + ch.charCodeAt(0)) | 0;
    return value;
  }

  // What the model still has to write for this article.
  function missing(entry, notes, current) {
    const text = plain(bodyOf(entry)), note = notes[docOf(entry)] || {};
    if (countWords(text) < 12) return null;
    const stale = note.hash !== hash(text);
    // The open article still changes. It gets one title now, and a new one after it is closed.
    if (stale && note.hash !== undefined && docOf(entry) === current) return null;
    const known = stale ? {} : note;
    const kinds = [["title", "title"], ["topics", "topics"], ["translation", "zh"]]
      .filter(([, field]) => known[field] === undefined && !(field === "title" && titleOf(entry)));
    return kinds.length ? { entry, text, kinds, stale } : null;
  }

  function schedule(delay = SHORT_PAUSE) {
    clearTimeout(timer);
    timer = setTimeout(describeNext, delay);
  }

  async function describeNext() {
    schedule();
    const open = find("#historyDialog").open;
    if (working || Date.now() < pausedUntil || !hooks.modelReady() || (!open && Date.now() - lastInput < 10_000)) return;
    const notes = readNotes(), current = hooks.currentDoc();
    const seen = new Set();
    let next = null;
    for (const entry of read()) {
      if (seen.has(docOf(entry))) continue;
      seen.add(docOf(entry));
      if ((next = missing(entry, notes, current))) break;
    }
    if (!next) return;
    working = true;
    const doc = docOf(next.entry);
    try {
      for (const [kind, field] of next.kinds) {
        if (!read().some(entry => docOf(entry) === doc)) break;
        const answer = await ask(kind, next.text);
        // Read again: the article may have been deleted or renamed meanwhile.
        const latest = readNotes(), old = latest[doc] || {};
        const base = next.stale && old.hash !== hash(next.text) ? { name: old.name } : old;
        latest[doc] = { ...base, hash: hash(next.text), [field]: answer };
        writeNotes(latest);
      }
      if (find("#historyDialog").open) refresh();
      schedule(open ? 50 : 1500);
    } catch (error) {
      // The article was deleted while the model worked on it. The next one can follow.
      if (error.message === "forgotten") return;
      pausedUntil = Date.now() + LONG_PAUSE;
      console.warn("History titles paused", error.message);
    } finally {
      working = false;
    }
  }

  const COMMON = new Set("the and for with from that this are was were about into not you your his her its has have had can will".split(" "));
  const stem = word => word.toLowerCase().replace(/(ing|ed|es|s)$/, "");
  const englishWords = text => new Set((text.match(/[A-Za-z]{3,}/g) || []).filter(word => !COMMON.has(word.toLowerCase())).map(stem));
  const pairs = text => {
    const result = new Set();
    for (const run of text.replace(/[的了和在是我]/g, " ").match(/[一-龥]{2,}/g) || []) for (let i = 1; i < run.length; i++) result.add(run.slice(i - 1, i + 1));
    return result;
  };
  // The part of the search that each article contains. Words found in fewer articles count more.
  function shares(wanted, given) {
    const weights = Array.from(wanted, item => [item, 1 / (given.filter(set => set.has(item)).length || 1)]);
    const total = weights.reduce((sum, [, weight]) => sum + weight, 0) || 1;
    return given.map(set => weights.reduce((sum, [item, weight]) => sum + (set.has(item) ? weight : 0), 0) / total);
  }

  /** The articles that fit a search by meaning, best first. */
  function similar(query, english, list) {
    const chinese = shares(pairs(query), list.map(({ entry, note }) => pairs([note.name, note.title, note.topics, note.zh, titleOf(entry)].join(" "))));
    const words = shares(englishWords(english), list.map(({ entry }) => englishWords(titleOf(entry) + " " + bodyOf(entry))));
    const ranked = list.map((article, i) => [chinese[i] + words[i], article.doc]).sort((a, b) => b[0] - a[0]);
    return ranked.filter(([score]) => score >= 0.25 && score >= ranked[0][0] * 0.6).slice(0, 5).map(([, doc]) => doc);
  }

  // ---- The page ----

  let query = "", related = { query: "", docs: [], state: "" }, opened = new Set(), renaming = "", removed = null, clearing = false;
  let searchTimer = 0, searchId = 0;

  function articles() {
    const notes = readNotes(), groups = new Map();
    for (const entry of read()) {
      const doc = docOf(entry);
      if (groups.has(doc)) groups.get(doc).versions.push(entry);
      else groups.set(doc, { doc, entry, versions: [entry], note: notes[doc] || {} });
    }
    return Array.from(groups.values());
  }

  const nameOf = ({ entry, note }) => note.name || titleOf(entry) || note.title || firstLine(bodyOf(entry)) || tr("未命名文章", "Untitled article");

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(className, text, action, label) {
    const node = element("button", "button " + className, text);
    node.type = "button";
    if (label) {
      node.title = label;
      node.setAttribute("aria-label", label);
    }
    node.addEventListener("click", action);
    return node;
  }

  const locale = () => tr("zh-CN", "en-US");
  const clock = time => new Date(time).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  function dayOf(time) {
    const midnight = new Date().setHours(0, 0, 0, 0);
    if (time >= midnight) return tr("今天", "Today");
    // Not a fixed 24 hours, because clocks may change.
    if (time >= new Date(midnight - 1).setHours(0, 0, 0, 0)) return tr("昨天", "Yesterday");
    return tr("更早", "Earlier");
  }
  function when(time) {
    const date = new Date(time);
    if (dayOf(time) !== tr("更早", "Earlier")) return clock(time);
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString(locale(), { year: sameYear ? undefined : "numeric", month: "short", day: "numeric" });
  }

  const terms = () => query.toLowerCase().split(/\s+/).filter(Boolean);
  function matches({ entry, versions, note }) {
    const text = [note.name, note.title, note.topics, ...versions.flatMap(item => [titleOf(item), plain(bodyOf(item))])].join("\n").toLowerCase();
    return terms().every(term => text.includes(term));
  }

  // The part of the article around the first match, or its topic words, or its beginning.
  function summary({ entry, note }) {
    const text = plain(bodyOf(entry)), node = element("span", "history-summary");
    const term = terms().find(item => text.toLowerCase().includes(item));
    if (term) {
      const at = text.toLowerCase().indexOf(term), from = Math.max(0, at - 24);
      node.append((from ? "…" : "") + text.slice(from, at), element("mark", "", text.slice(at, at + term.length)), text.slice(at + term.length, at + 120));
    } else {
      const first = firstLine(bodyOf(entry));
      // Without a title, the row already begins with the first line.
      const rest = !note.name && !titleOf(entry) && !note.title && text.length > first.length ? "…" + text.slice(first.length).trim() : text;
      node.textContent = note.topics || rest.slice(0, 160) || tr("空白草稿", "Blank draft");
    }
    return node;
  }

  function open(entry) {
    try {
      hooks.open(entry.draft, docOf(entry));
    } catch (error) {
      console.warn("Could not keep the current article", error.name);
      return say(tr("当前文章没有保存成功，所以没有打开其他文章。请先复制当前文章。", "The current article could not be saved, so nothing was opened. Copy it first."));
    }
    find("#historyDialog").close();
  }

  function rename(article, value) {
    renaming = "";
    if (value !== null) {
      const notes = readNotes();
      notes[article.doc] = { ...notes[article.doc], name: value.trim() || undefined };
      writeNotes(notes);
    }
    refresh();
    find("#historySearch").focus();
  }

  function row(article, current) {
    const { doc, entry, versions } = article, name = nameOf(article), node = element("article", "history-item");
    node.dataset.doc = doc;
    if (renaming === doc) {
      const input = element("input");
      input.type = "text";
      input.maxLength = 80;
      input.value = name;
      input.setAttribute("aria-label", tr("名称", "Name"));
      input.addEventListener("keydown", event => {
        if (event.key === "Enter" && !event.isComposing) rename(article, input.value);
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          rename(article, null);
        }
      });
      node.append(input, button("small primary", tr("保存", "Save"), () => rename(article, input.value)),
        button("small", tr("取消", "Cancel"), () => rename(article, null)));
      node.classList.add("renaming");
      setTimeout(() => input.select());
      return node;
    }
    const main = button("ghost history-open", "", () => open(entry));
    const top = element("span", "history-title");
    top.append(element("strong", "", name));
    if (current) top.append(element("em", "", tr("正在编辑", "Open now")));
    main.append(top, summary(article),
      element("small", "", when(entry.timestamp) + " · " + countWords(bodyOf(entry)) + tr(" 词", " words")));
    const tools = element("div", "history-tools");
    if (versions.length > 1) {
      const more = button("small ghost", tr(`${versions.length} 个版本`, `${versions.length} versions`), () => {
        if (!opened.delete(doc)) opened.add(doc);
        refresh();
      });
      more.setAttribute("aria-expanded", String(opened.has(doc)));
      tools.append(more);
    }
    tools.append(button("small ghost", tr("改名", "Rename"), () => {
      renaming = doc;
      refresh();
    }));
    if (!current) tools.append(button("small ghost", tr("删除", "Delete"), () => remove([article])));
    node.append(main, tools);
    if (opened.has(doc) && versions.length > 1) {
      const list = element("div", "history-versions");
      for (const version of versions) {
        list.append(button("small ghost", [new Date(version.timestamp).toLocaleString(locale(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
          window.YujieI18n?.t?.(version.reason || AUTOMATIC) || version.reason, countWords(bodyOf(version)) + tr(" 词", " words")].join(" · "), () => open(version)));
      }
      node.append(list);
    }
    return node;
  }

  function say(text, action, run) {
    const bar = find("#historyNotice");
    bar.replaceChildren(element("span", "", text));
    if (action) bar.append(button("small", action, run));
    bar.hidden = false;
  }

  // Saved definitions contain sentences. Only those of the articles that are left may stay, so
  // sentences that were rewritten before a version was saved go as well.
  function forgetSentences() {
    const whole = draft => plain(draft.fields?.title) + "\n" + plain(draft.article);
    const keep = whole(hooks.current());
    fetch("/api/article-info/forget", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keep }) })
      .then(response => { if (!response.ok) throw new Error(response.status); })
      .catch(error => console.warn("Could not clear saved definitions", error));
  }

  function remove(gone, all = false) {
    const docs = new Set(gone.map(article => article.doc));
    const notes = readNotes();
    removed = {
      entries: gone.flatMap(article => article.versions),
      notes: Object.fromEntries(Object.entries(notes).filter(([doc]) => docs.has(doc))),
      backups: all ? BACKUP_KEYS.map(key => [key, readerStore.getItem(key)]).filter(([, value]) => value !== null) : [],
    };
    const changes = {
      [HISTORY_KEY]: JSON.stringify(read().filter(entry => !docs.has(docOf(entry)))),
      [NOTES_KEY]: JSON.stringify(Object.fromEntries(Object.entries(notes).filter(([doc]) => !docs.has(doc)))),
    };
    removed.backups.forEach(([key]) => { changes[key] = null; });
    try {
      readerStore.change(changes, all);
    } catch {
      removed = null;
      say(tr("删除失败，请检查存储空间后重试。", "Could not delete. Check storage and retry."));
      return;
    }
    forgetSentences();
    say(all ? tr(`已删除 ${gone.length} 篇文章。关闭历史后无法撤销。`, `${gone.length} articles deleted. You can undo until you close History.`)
      : tr("已删除。关闭历史后无法撤销。", "Deleted. You can undo until you close History."), tr("撤销", "Undo"), restore);
    refresh();
  }

  function restore() {
    const { entries, notes, backups } = removed;
    try {
      readerStore.setItem(HISTORY_KEY, JSON.stringify([...read(), ...entries].sort((a, b) => b.timestamp - a.timestamp)));
      backups.forEach(([key, value]) => readerStore.setItem(key, value));
    } catch (error) {
      console.warn("Undo failed", error.name);
      return say(tr("存储空间不足，暂时无法撤销。", "Not enough storage to undo."), tr("重试", "Retry"), restore);
    }
    writeNotes({ ...notes, ...readNotes() });
    removed = null;
    find("#historyNotice").hidden = true;
    refresh();
  }

  function refresh() {
    const list = find("#historyList"), current = hooks.currentDoc(), all = articles(), scroll = list.scrollTop;
    const literal = query ? all.filter(matches) : all;
    const shown = [];
    const add = (heading, group) => {
      if (!group.length) return;
      shown.push(element("h4", "", heading), ...group.map(article => row(article, article.doc === current)));
    };
    if (query) {
      add(tr(`找到 ${literal.length} 篇`, `${literal.length} found`), literal);
      const near = related.query === query ? related.docs.map(doc => all.find(article => article.doc === doc))
        .filter(article => article && !literal.includes(article)) : [];
      add(tr("意思相近", "Similar meaning"), near);
      const note = related.query !== query ? "" : related.state === "busy" ? tr("正在按意思查找…", "Searching by meaning…")
        : related.state === "off" ? tr("本机模型不可用，只比较了文字。", "The local model is not available, so only the text was compared.") : "";
      if (note) shown.push(element("p", "hint", note));
      else if (!shown.length) shown.push(element("p", "history-empty", tr("没有找到相关文章。", "No matching articles.")));
    } else {
      for (const day of [tr("今天", "Today"), tr("昨天", "Yesterday"), tr("更早", "Earlier")]) {
        add(day, all.filter(article => dayOf(article.entry.timestamp) === day));
      }
      if (!all.length) shown.push(element("p", "history-empty", tr("还没有文章。粘贴并编辑后会自动保存到这里。", "No articles yet. They are saved here as you edit.")));
    }
    list.replaceChildren(...shown);
    list.scrollTop = scroll;
    const deletable = all.filter(article => article.doc !== current), clear = find("#historyClear");
    clear.hidden = !deletable.length;
    clear.textContent = clearing ? tr(`确定删除 ${deletable.length} 篇？`, `Delete all ${deletable.length}?`) : tr("清空全部历史", "Clear history");
    clear.classList.toggle("danger", clearing);
  }

  async function searchByMeaning() {
    const id = ++searchId, text = query;
    related = { query: text, docs: [], state: "busy" };
    let english = text, state = "";
    if (/[一-龥]/.test(text)) {
      english = "";
      if (hooks.modelReady()) {
        refresh();
        english = await ask("search", text).catch(() => { state = "off"; return ""; });
      } else state = "off";
    }
    if (id !== searchId) return;
    const docs = similar(text, english, articles());
    related = { query: text, docs, state };
    refresh();
  }

  function show() {
    query = renaming = "";
    opened = new Set();
    removed = null;
    clearing = false;
    find("#historySearch").value = "";
    find("#historyNotice").hidden = true;
    find("#historyDialog").showModal();
    refresh();
    find("#historyList").scrollTop = 0;
    find("#historySearch").focus();
    schedule(600);
  }

  function init(options) {
    hooks = options;
    const search = find("#historySearch");
    search.addEventListener("input", () => {
      query = search.value.trim();
      renaming = "";
      clearTimeout(searchTimer);
      searchId++;
      refresh();
      find("#historyList").scrollTop = 0;
      if (query.length > 1) searchTimer = setTimeout(searchByMeaning, 350);
    });
    search.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        if (query) find("#historyList .history-open")?.click();
      }
    });
    find("#historyClear").addEventListener("click", () => {
      if (!clearing) {
        clearing = true;
        return refresh();
      }
      clearing = false;
      const current = hooks.currentDoc();
      remove(articles().filter(article => article.doc !== current), true);
    });
    find("#historyClear").addEventListener("blur", () => {
      if (!clearing) return;
      clearing = false;
      // After the click that moved the focus, so its target is still in place.
      setTimeout(() => { if (find("#historyDialog").open) refresh(); }, 200);
    });
    find("#historyDialog").addEventListener("close", () => {
      removed = null;
      searchId++;
      find("#historyList").replaceChildren();
    });
    find("#article").addEventListener("input", () => { lastInput = Date.now(); });
    schedule();
  }

  window.YujieHistory = { init, show, capture, newId, readNotes, similar, articles,
    /** The last search that also compared meanings. */
    searched: () => related.state === "busy" ? "" : related.query };
})();
