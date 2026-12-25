(() => {
  "use strict";

  const DRAFT_KEY = "cijing-editor-draft-v2";
  const HISTORY_KEY = "cijing-editor-history-v2";
  const MAX_UNDO = 100;
  const HISTORY_INTERVAL = 45_000;
  const AUTOSAVE_DELAY = 700;
  const FIELD_IDS = [
    "title",
    "grade",
    "layoutPreset",
    "englishSize",
    "ipaSize",
    "zhSize",
    "lineHeight",
    "wordSpacing",
    "pageSize",
    "orientation",
    "fontScale",
    "marginPreset",
    "marginTop",
    "marginRight",
    "marginBottom",
    "marginLeft",
    "customPageWidth",
    "customPageHeight",
  ];
  const editorState = {
    article: null,
    options: {},
    undoStack: [],
    redoStack: [],
    lastUndoAt: 0,
    draftTimer: null,
    lastHistoryAt: 0,
    // While the tour shows its sample, nothing is written.
    paused: false,
    // Identifies the article in the history, through every edit of its title and text.
    doc: "",
    // The example as loaded. Until it is edited, it is not worth keeping.
    sample: null,
  };

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => Array.from(document.querySelectorAll(selector));
  const t = (key, fallback, variables) => {
    const translated = window.YujieI18n?.t?.(key, variables);
    return translated && translated !== key ? translated : fallback;
  };

  function countWords(text) {
    return text.match(/[A-Za-z]+(?:[-'][A-Za-z]+)*/g)?.length || 0;
  }

  function updateStats() {
    const text = editorState.article.value.replace(/^\s*\[\[分页\]\]\s*$/gm, "\n");
    const words = countWords(text);
    const sentences = text
      .split(/[.!?]+(?:["')\]]+)?/)
      .map((part) => part.trim())
      .filter((part) => /[A-Za-z]/.test(part)).length;
    const paragraphs = text
      .split(/\n+/)
      .map((part) => part.trim())
      .filter(Boolean).length;
    const minutes = words ? Math.max(1, Math.ceil(words / 180)) : 0;
    $("#textStats").textContent = t(
      "editor.stats",
      `${words} 词 · ${sentences} 句 · ${paragraphs} 段 · ${minutes} 分钟`,
      { words, sentences, paragraphs, minutes },
    );
  }

  function pushUndo(value = editorState.article.value) {
    if (editorState.undoStack.at(-1) === value) return;
    editorState.undoStack.push(value);
    if (editorState.undoStack.length > MAX_UNDO) editorState.undoStack.shift();
    editorState.redoStack.length = 0;
  }

  function dispatchArticleInput() {
    editorState.article.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function setText(value, options = {}) {
    const next = String(value ?? "");
    if (next === editorState.article.value) return;
    if (options.record !== false) pushUndo();
    editorState.article.value = next;
    dispatchArticleInput();
  }

  function undo() {
    const previous = editorState.undoStack.pop();
    if (previous === undefined) return;
    editorState.redoStack.push(editorState.article.value);
    editorState.article.value = previous;
    dispatchArticleInput();
    editorState.article.focus();
    editorState.article.setSelectionRange(previous.length, previous.length);
  }

  function redo() {
    const next = editorState.redoStack.pop();
    if (next === undefined) return;
    editorState.undoStack.push(editorState.article.value);
    editorState.article.value = next;
    dispatchArticleInput();
    editorState.article.focus();
    editorState.article.setSelectionRange(next.length, next.length);
  }

  function articleInput() {
    updateStats();
    scheduleDraftSave();
  }

  function articleBeforeInput(event) {
    if (event.inputType?.startsWith("history")) return;
    const now = Date.now();
    const immediate =
      event.inputType?.includes("Paste") ||
      event.inputType?.includes("Drop") ||
      event.inputType?.startsWith("delete");
    const { selectionStart, selectionEnd, value } = editorState.article;
    // Replacing or deleting nearly the whole article, however short, keeps the old one first.
    if (value.trim().length > 10 && selectionEnd - selectionStart > value.trim().length * 0.8) {
      try {
        captureHistory("替换前");
      } catch (error) {
        console.warn("Could not keep the replaced article", error.name);
      }
    }
    if (immediate || now - editorState.lastUndoAt > 650) {
      pushUndo();
      editorState.lastUndoAt = now;
    }
  }

  function findWordRange(position, preferredRange = null) {
    const text = editorState.article.value;
    if (preferredRange && preferredRange.end > preferredRange.start) {
      const selected = text.slice(preferredRange.start, preferredRange.end);
      const match = /[A-Za-z]+(?:[-'][A-Za-z]+)*/.exec(selected);
      if (match) {
        return {
          start: preferredRange.start + match.index,
          end: preferredRange.start + match.index + match[0].length,
        };
      }
    }
    const regex = /[A-Za-z]+(?:[-'][A-Za-z]+)*/g;
    let match;
    while ((match = regex.exec(text))) {
      const start = match.index;
      const end = start + match[0].length;
      if (position >= start && position <= end) return { start, end };
    }
    return null;
  }

  function openDialog(dialog) {
    if (!dialog.open) dialog.showModal();
  }

  async function lookupWord(word) {
    const response = await fetch("/api/dictionary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        word,
        targetLanguage: "zh-Hans",
      }),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "词典查询失败");
    return data;
  }

  const pronunciationCache = new Map();
  const bilingual = (zh, en) => window.YujieI18n?.getLocale() === "en" ? en : zh;
  let dictionaryRequest = 0;
  let playing;
  let playbackId = 0;

  async function originalRecording(item) {
    if (!item.sourceUrl?.startsWith("https://commons.wikimedia.org/")) return;
    const id = new URL(item.sourceUrl).searchParams.get("curid");
    if (!id || !/^\d+$/.test(id)) return;
    const response = await fetch("https://commons.wikimedia.org/w/api.php?action=query&pageids=" +
      id + "&prop=imageinfo&iiprop=url&format=json&origin=*", {
        credentials: "omit", signal: AbortSignal.timeout(4500),
      });
    if (!response.ok) return;
    const file = (await response.json()).query?.pages?.[id]?.imageinfo?.[0]?.url;
    if (file?.startsWith("https://upload.wikimedia.org/wikipedia/commons/")) return file;
  }

  function stopRecording() {
    playbackId++;
    playing?.pause();
  }


  async function fetchPronunciations(word, signal) {
    const key = word.toLowerCase();
    if (pronunciationCache.has(key)) return pronunciationCache.get(key);
    const result = { uk: {}, us: {} };
    const encoded = encodeURIComponent(key);
    const get = async url => {
      const response = await fetch(url, { signal, referrerPolicy: "no-referrer", credentials: "omit" });
      if (!response.ok) throw new Error(String(response.status));
      return response.json();
    };
    try {
      const entries = await get("https://api.dictionaryapi.dev/api/v2/entries/en/" + encoded);
      for (const item of entries.flatMap(entry => entry.phonetics || [])) {
        const match = /^https:\/\/api\.dictionaryapi\.dev\/media\/pronunciations\/en\/[^/?#]+-(uk|us)(?:-\d+)?\.mp3$/i.exec(item.audio);
        if (!match) continue;
        const accent = match[1].toLowerCase();
        if (!result[accent].audio || (!result[accent].text && item.text)) result[accent] = item;
      }
    } catch {
      if (signal.aborted) return result;
    }
    if (!result.uk.text || !result.us.text) {
      try {
        const data = await get("https://freedictionaryapi.com/api/v1/entries/en/" + encoded);
        for (const item of data.entries.flatMap(entry => entry.pronunciations || [])) {
          if (item.type !== "ipa" || !item.text?.startsWith("/")) continue;
          const tags = item.tags || [];
          if (tags.includes("UK") || tags.includes("Received Pronunciation")) result.uk.text ||= item.text;
          if (tags.includes("US") || tags.includes("General American")) result.us.text ||= item.text;
        }
      } catch { /* Keep any available recordings and the local dictionary. */ }
    }
    if (result.uk.audio && result.us.audio) {
      if (pronunciationCache.size >= 200) pronunciationCache.delete(pronunciationCache.keys().next().value);
      pronunciationCache.set(key, result);
    }
    return result;
  }

  // Speech made on this computer, for words that have no recording.
  async function speechStatus(word, action = "check", warm = false) {
    try {
      const response = await fetch("/api/speech/" + action, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ word, warm }),
      });
      if (response.ok) return await response.json();
    } catch { /* Recordings still work. */ }
    return { state: "failed", uk: false, us: false };
  }

  async function playSpeech(word, accent, play) {
    stopRecording();
    const id = playbackId;
    const label = play.textContent;
    const reset = () => { play.textContent = label; };
    play.textContent = bilingual("生成中…", "Preparing…");
    try {
      const response = await fetch("/api/speech", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ word, accent }),
      });
      if (!response.ok) throw new Error((await response.json()).error);
      const url = URL.createObjectURL(await response.blob());
      if (id !== playbackId) {
        URL.revokeObjectURL(url);
        return reset();
      }
      const audio = playing = new Audio(url);
      audio.onended = audio.onpause = () => { URL.revokeObjectURL(url); reset(); };
      await audio.play();
      play.textContent = bilingual("播放中…", "Playing…");
    } catch (error) {
      reset();
      if (id === playbackId) window.showToast?.(bilingual(error.message || "合成语音播放失败", "The AI voice did not play. Close some programs and try again."));
    }
  }

  // Shows the buttons for words without a recording, and offers the download once.
  function showSpeech(word, request, status, rows, box) {
    if (request !== dictionaryRequest) return;
    box.replaceChildren();
    const usable = rows.filter(({ accent }) => status[accent]);
    if (!usable.length) return;
    if (status.state === "ready") {
      for (const { accent, play } of usable) {
        play.disabled = false;
        play.textContent = bilingual("▶ 合成语音", "▶ AI voice");
        play.onclick = () => playSpeech(word, accent, play);
      }
      box.textContent = bilingual("没有真人录音时，由本机 AI 合成语音。", "Without a recording, an AI voice on this computer speaks the word.");
      return;
    }
    const note = document.createElement("small");
    box.append(note);
    if (status.state === "downloading") {
      note.textContent = status.percent >= 100
        ? bilingual("正在校验语音文件…", "Checking the voice files…")
        : bilingual(`正在下载 AI 语音 ${status.percent}%`, `Downloading the AI voice: ${status.percent}%`);
      setTimeout(async () => {
        if (request !== dictionaryRequest || $("#dictionaryPopover").hidden) return;
        showSpeech(word, request, await speechStatus(word, "check", true), rows, box);
      }, 800);
      return;
    }
    note.textContent = status.error || bilingual("没有录音的单词可以用 AI 语音朗读，在本机运行。", "An AI voice on this computer can speak words without a recording.");
    const download = document.createElement("button");
    download.type = "button";
    download.className = "button small";
    download.textContent = bilingual("下载 AI 语音（约 122 MB）", "Download AI voice (about 122 MB)");
    download.onclick = async () => {
      download.disabled = true;
      showSpeech(word, request, await speechStatus(word, "download"), rows, box);
      window.watchSpeech?.();
    };
    box.append(download);
  }

  let onlineLookup;
  async function showPronunciations(word, request) {
    stopRecording();
    onlineLookup?.abort();
    const root = $("#onlinePronunciation");
    root.replaceChildren();
    if (!/^[a-z]+(?:['-][a-z]+)*$/i.test(word) || word.length > 80) return;
    root.textContent = bilingual("正在查询英美发音…", "Looking up UK and US pronunciations…");
    const controller = onlineLookup = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    const result = await fetchPronunciations(word, controller.signal);
    clearTimeout(timer);
    if (request !== dictionaryRequest) return;
    root.replaceChildren();
    const silent = [];
    for (const accent of ["uk", "us"]) {
      const item = result[accent];
      const row = document.createElement("div");
      row.className = "accent-row";
      const label = document.createElement("strong");
      label.textContent = accent === "uk" ? bilingual("英式", "UK") : bilingual("美式", "US");
      const ipa = document.createElement("span");
      ipa.textContent = item.text || "—";
      const play = document.createElement("button");
      play.type = "button";
      play.className = "button small";
      play.disabled = !item.audio;
      play.textContent = item.audio ? bilingual("▶ 播放", "▶ Play") : bilingual("暂无录音", "No audio");
      if (!item.audio) silent.push({ accent, play });
      else play.addEventListener("click", async () => {
        stopRecording();
        const id = playbackId;
        play.textContent = bilingual("加载中…", "Loading…");
        const reset = () => { play.textContent = bilingual("▶ 播放", "▶ Play"); };
        item.original ||= await originalRecording(item).catch(() => null);
        if (id !== playbackId) return reset();
        for (const url of [item.original, item.audio].filter(Boolean)) {
          const audio = playing = new Audio(url);
          audio.onended = audio.onpause = reset;
          audio.onerror = () => { if (playing === audio) play.textContent = bilingual("重试", "Retry"); };
          try {
            await audio.play();
            if (id === playbackId) play.textContent = bilingual("播放中…", "Playing…");
            return;
          } catch {
            if (id !== playbackId) return reset();
          }
        }
        play.textContent = bilingual("重试", "Retry");
      });
      row.append(label, ipa, play);
      root.append(row);
      if (item.sourceUrl?.startsWith("https://commons.wikimedia.org/")) {
        const link = document.createElement("a");
        link.href = item.sourceUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = "Wikimedia Commons · " + (item.license?.name || accent.toUpperCase());
        root.append(link);
      }
    }
    const note = document.createElement("small");
    note.textContent = Object.values(result).some(item => item.audio || item.text)
      ? "DictionaryAPI.dev · Wiktionary / FreeDictionaryAPI.com"
      : bilingual("在线发音暂不可用，请检查网络或换一个单词。", "No online pronunciation. Check your connection or try another word.");
    if (silent.length) {
      const box = document.createElement("div");
      box.className = "speech-note";
      root.append(box);
      speechStatus(word, "check", true).then(status => showSpeech(word, request, status, silent, box));
    }
    root.append(note);
  }

  async function showDictionary(word, x, y, inContext = "") {
    const request = ++dictionaryRequest;
    showPronunciations(word, request);
    const popover = $("#dictionaryPopover");
    $("#dictionaryWord").textContent = word;
    $("#dictionaryIpa").textContent = "";
    $("#dictionaryDefinition").textContent = t("dictionary.loading", "正在查询本地词典…");
    $("#dictionaryContext").hidden = !inContext;
    $("#dictionaryContext").textContent = bilingual("文中：", "Here: ") + inContext;
    $("#dictionaryForms").textContent = "";
    popover.hidden = false;
    const width = 330;
    popover.style.left = `${Math.max(12, Math.min(window.innerWidth - width - 12, x))}px`;
    popover.style.top = `${Math.max(12, Math.min(window.innerHeight - 430, y))}px`;
    try {
      const data = await lookupWord(word);
      if (request !== dictionaryRequest) return;
      $("#dictionaryIpa").textContent = data.ipa || "";
      $("#dictionaryDefinition").textContent = data.found
        ? data.senses || data.definition || t("dictionary.noDefinition", "当前目标语暂无释义")
        : t("dictionary.notFound", "内置词典暂未收录这个词。");
      $("#dictionaryForms").textContent = data.forms?.length
        ? bilingual("可能原形：", "Possible base form: ") + data.forms.join(bilingual("、", ", "))
        : "";
    } catch (error) {
      if (request !== dictionaryRequest) return;
      $("#dictionaryDefinition").textContent =
        error.message || t("dictionary.failed", "词典查询失败");
    }
  }

  function contextDictionary(event) {
    const position = editorState.article.selectionStart;
    const preferred = {
      start: editorState.article.selectionStart,
      end: editorState.article.selectionEnd,
    };
    const range = findWordRange(position, preferred);
    if (!range) return;
    event.preventDefault();
    editorState.article.setSelectionRange(range.start, range.end);
    showDictionary(
      editorState.article.value.slice(range.start, range.end),
      event.clientX,
      event.clientY,
    );
  }

  function cleanArticleText(text) {
    const lines = text
      .replace(/\r\n?/g, "\n")
      .replace(/\u00a0/g, " ")
      .replace(/\t/g, "    ")
      .split("\n")
      .map((line) => line.trim().replace(/[ \t]{2,}/g, " "));
    const normalized = [];
    lines.forEach((line) => {
      if (!line && !normalized.at(-1)) return;
      const previous = normalized.at(-1);
      if (
        line &&
        previous &&
        !/[.!?;:”“"')\]]$/.test(previous) &&
        (/^[a-z]/.test(line) || previous.endsWith("-"))
      ) {
        normalized[normalized.length - 1] = previous.endsWith("-")
          ? `${previous.slice(0, -1)}${line}`
          : `${previous} ${line}`;
      } else {
        normalized.push(line);
      }
    });
    return normalized.join("\n").trim();
  }

  function smartQuotes(text) {
    let doubleOpen = true;
    let singleOpen = true;
    return Array.from(text)
      .map((character, index, chars) => {
        if (character === "\n") {
          doubleOpen = true;
          singleOpen = true;
          return character;
        }
        if (character === '"') {
          const output = doubleOpen ? "“" : "”";
          doubleOpen = !doubleOpen;
          return output;
        }
        if (character === "'") {
          const previous = chars[index - 1] || "";
          const next = chars[index + 1] || "";
          if (/[A-Za-z]/.test(previous) && /[A-Za-z]/.test(next)) return "'";
          const output = singleOpen ? "‘" : "’";
          singleOpen = !singleOpen;
          return output;
        }
        return character;
      })
      .join("");
  }

  function normalizeEnglishText(text) {
    let result = smartQuotes(text);
    result = result
      .replace(/[ \t]+([,.;:!?])/g, "$1")
      .replace(/([,;:!?])(?=[A-Za-z])/g, "$1 ")
      .replace(/([.!?]["”’)]*\s+)([a-z])/g, (_, prefix, letter) =>
        `${prefix}${letter.toUpperCase()}`,
      )
      .replace(/(^|\n)(\s*)([a-z])/g, (_, prefix, spaces, letter) =>
        `${prefix}${spaces}${letter.toUpperCase()}`,
      );
    return result;
  }

  function transformArticle(transform, label) {
    const current = editorState.article.value;
    const next = transform(current);
    if (next === current) {
      editorState.options.showToast?.("当前文本无需调整");
      return;
    }
    captureHistory(`${label}前`);
    setText(next);
    editorState.options.showToast?.(`${label}完成`);
  }

  function openFind() {
    $("#findPanel").hidden = false;
    const selected = editorState.article.value.slice(
      editorState.article.selectionStart,
      editorState.article.selectionEnd,
    );
    if (selected && !selected.includes("\n")) $("#findText").value = selected;
    $("#findText").focus();
    $("#findText").select();
    updateFindStatus();
  }

  function findMatches() {
    const query = $("#findText").value;
    if (!query) return [];
    const source = $("#findCaseSensitive").checked
      ? editorState.article.value
      : editorState.article.value.toLowerCase();
    const needle = $("#findCaseSensitive").checked ? query : query.toLowerCase();
    const matches = [];
    let index = 0;
    while ((index = source.indexOf(needle, index)) >= 0) {
      matches.push(index);
      index += Math.max(1, needle.length);
    }
    return matches;
  }

  function updateFindStatus() {
    const query = $("#findText").value;
    $("#findStatus").textContent = query ? bilingual(`共 ${findMatches().length} 处`, `${findMatches().length} matches`) : "";
  }

  function findNext() {
    const query = $("#findText").value;
    if (!query) return;
    const matches = findMatches();
    if (!matches.length) {
      $("#findStatus").textContent = bilingual("未找到", "No matches");
      return;
    }
    const after = editorState.article.selectionEnd;
    const start = matches.find((index) => index >= after) ?? matches[0];
    editorState.article.focus();
    editorState.article.setSelectionRange(start, start + query.length);
    $("#findStatus").textContent = bilingual("第 ", "") + `${matches.indexOf(start) + 1} / ${matches.length}` + bilingual(" 处", "");
  }

  function replaceCurrent() {
    const query = $("#findText").value;
    if (!query) return;
    const start = editorState.article.selectionStart;
    const end = editorState.article.selectionEnd;
    const selected = editorState.article.value.slice(start, end);
    const matches = $("#findCaseSensitive").checked
      ? selected === query
      : selected.toLowerCase() === query.toLowerCase();
    if (!matches) {
      findNext();
      return;
    }
    pushUndo();
    editorState.article.setRangeText($("#replaceText").value, start, end, "select");
    dispatchArticleInput();
    findNext();
  }

  function replaceAll() {
    const query = $("#findText").value;
    if (!query) return;
    const flags = $("#findCaseSensitive").checked ? "g" : "gi";
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
    const matches = editorState.article.value.match(pattern)?.length || 0;
    if (!matches) {
      $("#findStatus").textContent = bilingual("未找到", "No matches");
      return;
    }
    captureHistory("全部替换前");
    setText(editorState.article.value.replace(pattern, () => $("#replaceText").value));
    $("#findStatus").textContent = bilingual(`已替换 ${matches} 处`, `${matches} replaced`);
  }

  function collectDraft() {
    const fields = {};
    FIELD_IDS.forEach((id) => {
      const element = $(`#${id}`);
      if (!element) return;
      fields[id] = element.type === "checkbox" ? element.checked : element.value;
    });
    return {
      version: 2,
      updatedAt: Date.now(),
      article: editorState.article.value,
      fields,
      doc: editorState.doc,
      sample: isSample() || undefined,
    };
  }

  function isSample() {
    const { sample, article } = editorState;
    return Boolean(sample) && article.value === sample.text && $("#title").value === sample.title;
  }

  // The next text belongs to another article than the last one.
  function newArticle(sample = null) {
    editorState.doc = window.YujieHistory.newId();
    editorState.sample = sample;
  }

  /** Throws when the history cannot be written, so that callers never drop the article. */
  function captureHistory(reason = "自动版本", draft = collectDraft()) {
    if (editorState.paused) return;
    const doc = window.YujieHistory.capture(reason, draft);
    if (!doc) return;
    if (draft.doc === editorState.doc) editorState.doc = doc;
    editorState.lastHistoryAt = Date.now();
  }

  // localStorage can reach its own quota while IndexedDB still has space.
  // Keep one emergency snapshot. A failed primary save still blocks the tour.
  let recoveryDb;
  let recoveryDraft;

  function recoveryTransaction(mode, action) {
    return new Promise((resolve, reject) => {
      const tx = recoveryDb.transaction("draft", mode, { durability: "strict" });
      const request = action(tx.objectStore("draft"));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  }

  async function readRecovery() {
    recoveryDb = await new Promise((resolve, reject) => {
      const request = indexedDB.open("yujie-draft-recovery", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("draft");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    recoveryDraft = await recoveryTransaction("readonly", store => store.get("latest"));
    return recoveryDraft;
  }

  async function discardRecovery() {
    clearTimeout(editorState.draftTimer);
    editorState.paused = true;
    recoveryDraft = null;
    // A readwrite transaction on the same store queues behind any pending save.
    if (recoveryDb) await recoveryTransaction("readwrite", store => store.delete("latest"));
  }

  function saveDraft() {
    clearTimeout(editorState.draftTimer);
    if (editorState.paused) return true;
    const draft = collectDraft();
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
      if (recoveryDraft) {
        recoveryDraft = null;
        recoveryTransaction("readwrite", store => store.delete("latest"))
          .catch(error => console.warn("Recovery cleanup failed", error));
      }
      const status = $("#draftStatus");
      status.className = "saved";
      const time =
        window.YujieI18n?.formatTime?.(Date.now()) ||
        new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      status.textContent = t("editor.autoSaved", `已自动保存 ${time}`, { time });
      if (Date.now() - editorState.lastHistoryAt > HISTORY_INTERVAL) {
        try {
          captureHistory();
        } catch (error) {
          console.warn("Draft saved, history update failed", error.name);
        }
      }
      return true;
    } catch {
      $("#draftStatus").className = "";
      $("#draftStatus").textContent = t("editor.saveFailed", "草稿保存失败");
      if (recoveryDb) {
        recoveryDraft = draft;
        recoveryTransaction("readwrite", store => store.put(draft, "latest"))
          .then(() => {
            if (recoveryDraft === draft && !$("#draftStatus").className) {
              $("#draftStatus").textContent = bilingual("草稿保存失败，已创建应急副本", "Draft save failed. Recovery copy saved.");
            }
          })
          .catch(error => {
            console.warn("Recovery save failed", error);
            if (recoveryDraft !== draft) return;
            editorState.options.showToast?.(bilingual("应急副本保存失败，请复制文章后再关闭", "Recovery failed. Copy your article before closing."));
          });
      }
      return false;
    }
  }

  function scheduleDraftSave() {
    const status = $("#draftStatus");
    status.className = "saving";
    status.textContent = t("editor.saving", "正在保存…");
    clearTimeout(editorState.draftTimer);
    editorState.draftTimer = setTimeout(saveDraft, AUTOSAVE_DELAY);
  }

  function applyDraft(draft) {
    if (!draft || typeof draft !== "object") return false;
    FIELD_IDS.forEach((id) => {
      const element = $(`#${id}`);
      if (!element || draft.fields?.[id] === undefined) return;
      if (element.type === "checkbox") {
        element.checked = Boolean(draft.fields[id]);
      } else {
        element.value = String(draft.fields[id]);
      }
    });
    editorState.article.value = String(draft.article || "");
    newArticle();
    if (draft.doc) editorState.doc = draft.doc;
    editorState.undoStack.length = 0;
    editorState.redoStack.length = 0;
    updateStats();
    $("#draftStatus").className = "saved";
    $("#draftStatus").textContent = t("editor.restored", "已恢复草稿");
    editorState.options.onRestore?.();
    return true;
  }

  // Manual annotations were removed. Keep one untouched copy of data written by
  // earlier versions, because saving a draft no longer writes those fields.
  function backupManualAnnotations() {
    for (const key of [DRAFT_KEY, HISTORY_KEY]) {
      const raw = localStorage.getItem(key);
      const backup = key + "-before-annotation-removal";
      if (!raw || localStorage.getItem(backup) !== null) continue;
      if (!/"annotations":\[\{|"customWords":"[^"]/.test(raw)) continue;
      try {
        localStorage.setItem(backup, raw);
      } catch (error) {
        console.warn("Could not back up earlier annotations", error.name);
      }
    }
  }

  // The app opens blank, so that nobody else sees the last article. It moves to the history,
  // and the settings stay.
  async function openBlank() {
    const recovery = await readRecovery().catch(error => console.warn("Recovery unavailable", error));
    let draft;
    try {
      draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
    } catch {
      console.warn("Could not read draft");
    }
    if (recovery && (!draft || recovery.updatedAt >= (draft.updatedAt || 0))) draft = recovery;
    try {
      backupManualAnnotations();
    } catch (error) {
      console.warn("Legacy storage unavailable", error);
    }
    if (!draft || typeof draft !== "object") return { restored: false, allowTour: true };
    const hadText = !draft.sample && Boolean(draft.article?.trim() || draft.fields?.title?.trim());
    try {
      captureHistory("上次的文章", draft);
    } catch (error) {
      // Showing the article is better than losing it.
      console.warn("Could not move the last article to the history", error.name);
      applyDraft(draft);
      $("#draftStatus").className = "";
      $("#draftStatus").textContent = bilingual("历史保存失败，已保留原文章", "History save failed. Your article is still open.");
      return { restored: true, allowTour: false };
    }
    applyDraft({ ...draft, doc: "", article: "", fields: { ...draft.fields, title: "" } });
    const saved = saveDraft();
    if (saved && hadText) {
      $("#draftStatus").className = "";
      $("#draftStatus").textContent = bilingual("上次的文章在“历史”中", "Your last article is in History");
    }
    return { restored: true, allowTour: saved };
  }

  // Shows another article without touching the undo steps or the saved draft.
  function swapArticle({ title, text }, paused) {
    const previous = { title: $("#title").value, text: editorState.article.value };
    clearTimeout(editorState.draftTimer);
    editorState.paused = paused;
    $("#title").value = title;
    editorState.article.value = text;
    updateStats();
    return previous;
  }

  function openHistory() {
    if ($("#exportMenu").open) $("#exportMenu").close();
    if (document.querySelector("dialog[open]")) return;
    saveDraft();
    try {
      captureHistory();
    } catch (error) {
      console.warn("Could not add the current article to the history", error.name);
    }
    $("#dictionaryPopover").hidden = true;
    window.YujieHistory.show();
  }

  function openFromHistory(draft, doc) {
    captureHistory("打开其他文章前");
    applyDraft({ ...draft, doc });
    saveDraft();
    editorState.options.showToast?.(bilingual("已打开文章", "Article opened"));
  }

  function toolbarAction(event) {
    const action = event.currentTarget.dataset.editorAction;
    if (action === "undo") undo();
    if (action === "redo") redo();
    if (action === "find") openFind();
    if (action === "history") openHistory();
  }

  function keyboardShortcuts(event) {
    const modifier = event.ctrlKey || event.metaKey;
    if (!modifier) return;
    const key = event.key.toLowerCase();
    if (key === "z" && !event.shiftKey) {
      event.preventDefault();
      undo();
    } else if (key === "y" || (key === "z" && event.shiftKey)) {
      event.preventDefault();
      redo();
    } else if (key === "f") {
      event.preventDefault();
      openFind();
    } else if (key === "s") {
      event.preventDefault();
      if (saveDraft()) editorState.options.showToast?.("草稿已保存");
    }
  }

  function wireEditorEvents() {
    $("#tidyArticle").onchange = event => {
      const action = event.target.value;
      event.target.value = "";
      if (action === "break") editorState.options.insertBreak?.();
      if (action === "cleanup") transformArticle(cleanArticleText, bilingual("格式清理", "Clean formatting"));
      if (action === "normalize") transformArticle(normalizeEnglishText, bilingual("英文规范", "Normalize English"));
    };
    $("#previewCanvas").addEventListener("click", event => {
      if (window.getSelection()?.toString()) return;
      const base = event.target.closest(".preview-token")?.querySelector(".preview-base")
        || event.target.closest(".preview-base");
      const gloss = base?.closest(".preview-token")?.querySelector(".preview-zh")?.textContent;
      if (base) showDictionary(base.textContent, event.clientX, event.clientY, gloss);
    });
    editorState.article.addEventListener("beforeinput", articleBeforeInput);
    editorState.article.addEventListener("input", articleInput);
    editorState.article.addEventListener("contextmenu", contextDictionary);
    document.addEventListener("keydown", keyboardShortcuts);

    $$("[data-editor-action]").forEach((button) =>
      button.addEventListener("click", toolbarAction),
    );
    $("#findText").addEventListener("input", updateFindStatus);
    $("#findText").addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        findNext();
      }
      if (event.key === "Escape") $("#findPanel").hidden = true;
    });
    $("#findNextBtn").addEventListener("click", findNext);
    $("#replaceBtn").addEventListener("click", replaceCurrent);
    $("#replaceAllBtn").addEventListener("click", replaceAll);
    $("#findCloseBtn").addEventListener("click", () => {
      $("#findPanel").hidden = true;
      editorState.article.focus();
    });

    $$("[data-dialog-close]").forEach((button) => {
      button.addEventListener("click", () => button.closest("dialog")?.close());
    });

    $("#dictionaryCloseBtn").addEventListener("click", () => {
      stopRecording();
      $("#dictionaryPopover").hidden = true;
    });
    document.addEventListener("pointerdown", (event) => {
      const popover = $("#dictionaryPopover");
      if (!popover.hidden && !popover.contains(event.target)) {
        stopRecording();
        popover.hidden = true;
      }
    });

    FIELD_IDS.forEach((id) => {
      const element = $(`#${id}`);
      if (!element || element === editorState.article) return;
      element.addEventListener("input", scheduleDraftSave);
      element.addEventListener("change", scheduleDraftSave);
    });

  }

  function init(options = {}) {
    editorState.options = options;
    editorState.article = $("#article");
    newArticle();
    window.YujieHistory.init({
      open: openFromHistory,
      currentDoc: () => editorState.doc,
      current: collectDraft,
      modelReady: () => !editorState.paused && Boolean(options.modelReady?.()),
    });
    wireEditorEvents();
    updateStats();
    return {
      setText,
      undo,
      redo,
      saveNow: saveDraft,
      discardRecovery,
      openBlank,
      swapArticle,
      captureHistory,
      newArticle,
      isSample,
      beforeDestructive(reason = "修改前") {
        captureHistory(reason);
      },
      notifyFieldsChanged: scheduleDraftSave,
      refreshLocale() {
        updateStats();
        const draftStatus = $("#draftStatus");
        if (draftStatus.classList.contains("saving")) {
          draftStatus.textContent = t("editor.saving", "正在保存…");
        } else if (draftStatus.classList.contains("saved")) {
          const time =
            window.YujieI18n?.formatTime?.(Date.now()) ||
            new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
          draftStatus.textContent = t("editor.autoSaved", `已自动保存 ${time}`, { time });
        } else {
          draftStatus.textContent = t("editor.waiting", "等待编辑");
        }
      },
    };
  }

  window.CijingEditorTools = { init };
})();
