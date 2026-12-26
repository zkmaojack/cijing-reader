// Normalize each old origin separately, before Rust parses nested JSON strings.
// Escaped lone UTF-16 units remain recoverable in the quarantined source.
(() => {
  const DRAFT = "cijing-editor-draft-v2", HISTORY = "cijing-editor-history-v2";
  const NOTES = "yujie-history-notes-v1";
  const record = x => !!x && typeof x === "object" && !Array.isArray(x);
  const well = value => value.toWellFormed ? value.toWellFormed() : value.replace(/[\ud800-\udfff]/gu, "\ufffd");
  const encode = data => JSON.stringify(data, (_, value) => typeof value === "string" ? well(value) : value);
  function normalize(key, raw) {
    if (raw == null) return raw;
    if ([DRAFT,HISTORY,NOTES].includes(key) && /\\ud[89a-f]/i.test(raw)) return encode(JSON.parse(raw));
    return well(raw);
  }

  function merge(origins) {
    const items = Object.create(null), notes = Object.create(null), rejected = [];
    const entries = [], records = new Map(), ids = new Set(), docs = new Set();
    for (const [port, source] of origins) {
      const prefix = "legacy-" + port + "-";
      const mapped = new Map();
      function docId(doc) {
        if (!doc || typeof doc !== "string") return "";
        if (!mapped.has(doc)) {
          let id = doc;
          while (docs.has(id)) id = prefix + id;
          docs.add(id);
          mapped.set(doc,id);
        }
        return mapped.get(doc);
      }
      function preserve(key, raw) {
        // Store a JSON-encoded string so even invalid UTF-16 round-trips.
        rejected.push(JSON.stringify({port, key, raw}));
      }
      function read(key, valid, fallback) {
        const raw = source[key];
        if (raw == null) return fallback;
        try {
          const parsed = JSON.parse(raw);
          if (valid(parsed)) {
            const cleaned = encode(parsed);
            if (cleaned !== JSON.stringify(parsed)) preserve(key, raw);
            return JSON.parse(cleaned);
          }
        } catch { /* Keep the original separately. */ }
        preserve(key, raw);
        return fallback;
      }
      function draftOK(draft) {
        return record(draft) && typeof draft.article === "string" &&
          (draft.fields == null || (record(draft.fields) && typeof (draft.fields.title ?? "") === "string"));
      }
      function add(entry) {
        const d = entry.draft;
        const original = entry.doc || d.doc;
        const identity = JSON.stringify([entry.id, original, entry.timestamp, d.article, d.fields?.title]);
        if (records.has(identity)) {
          if (original && !mapped.has(original)) mapped.set(original, records.get(identity));
          return;
        }
        const doc = docId(original);
        records.set(identity,doc);
        if (doc) entry.doc = d.doc = doc;
        let id = String(entry.id || prefix + entries.length);
        while (ids.has(id)) id = prefix + id;
        entry.id = id;
        entry.migrated = true;
        ids.add(id);
        entries.push(entry);
      }
      for (const entry of read(HISTORY, Array.isArray, [])) {
        if (record(entry) && draftOK(entry.draft)) add(entry);
        else preserve(HISTORY, entry);
      }
      const draft = read(DRAFT, draftOK, null);
      const recovery = read("recovery", draftOK, null);
      const last = recovery && (!draft || recovery.updatedAt >= (draft.updatedAt || 0)) ? recovery : draft;
      if (last) {
        // Retain the primary port's formatting without restoring text into the editor.
        items[DRAFT] ??= encode({...last, article:"", doc:"", fields:{...last.fields, title:""}});
        if (!last.sample && (last.article.trim() || last.fields?.title?.trim())) {
          const doc = docId(last.doc) || prefix + "draft";
          const existing = entries.find(e => e.doc === doc && e.draft.article === last.article &&
            (e.draft.fields?.title || "") === (last.fields?.title || ""));
          if (!existing) {
            const timestamp = last.updatedAt || Date.now();
            add({id:prefix+"draft", doc:last.doc || doc, draft:last, timestamp, since:timestamp, reason:"上次的文章"});
          }
        }
      }
      for (const [doc, note] of Object.entries(read(NOTES, record, {}))) {
        if (record(note) && ["name","title","topics","zh"].every(k => note[k] == null || typeof note[k] === "string")) {
          notes[docId(doc)] ??= note;
        } else preserve(NOTES, {doc,note});
      }
      for (const [key, value] of Object.entries(source)) {
        if (![DRAFT,HISTORY,NOTES,"recovery"].includes(key)) {
          if (key.endsWith("-before-annotation-removal") && key in items && items[key] !== value) preserve(key,value);
          items[key] ??= well(value);
        }
      }
    }
    if (entries.length) items[HISTORY] = encode(entries.sort((a,b) => b.timestamp - a.timestamp));
    if (Object.keys(notes).length) items[NOTES] = encode(notes);
    return {items, rejected};
  }
  window.readerMigration = { merge, normalize, encode };
})();
