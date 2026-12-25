// Runs only in the old WebView2 origin, directly or as an intercepted child frame.
(() => {
  const keys = [
    "cijing-editor-draft-v2", "cijing-editor-history-v2", "yujie-history-notes-v1",
    "cijing-editor-draft-v2-before-annotation-removal", "cijing-editor-history-v2-before-annotation-removal",
    "cijing-theme", "cijing-preview-zoom-v1", "cijing-pane-layout-v2", "yujie-context-gloss",
    "yujie-ui-locale-v1", "yujie-tour-done-v1",
  ];
  async function legacy(clear) {
    const items = {};
    for (const key of keys) {
      const value = localStorage.getItem(key);
      if (value !== null) items[key] = value;
    }
    const name = "yujie-draft-recovery";
    if (!indexedDB.databases || (await indexedDB.databases()).some(db => db.name === name)) {
      const recovery = await new Promise((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains("draft")) {
            db.close();
            resolve(null);
            return;
          }
          const tx = db.transaction("draft", clear ? "readwrite" : "readonly");
          const store = tx.objectStore("draft");
          const result = clear ? store.delete("latest") : store.get("latest");
          tx.oncomplete = () => resolve(result.result);
          tx.onabort = () => reject(tx.error);
          db.close();
        };
      });
      const draft = clear ? null : JSON.parse(items[keys[0]] || "null");
      if (recovery && (!draft || recovery.updatedAt >= (draft.updatedAt || 0))) items[keys[0]] = JSON.stringify(recovery);
    }
    if (clear) for (const key of keys) localStorage.removeItem(key);
    return items;
  }
  if (window === parent) {
    window.readOldProfile = legacy;
  } else {
    window.addEventListener("message", async event => {
      if (event.source !== parent || event.origin !== window.readerParent) return;
      try {
        const items = await legacy(event.data === "clear");
        parent.postMessage({ items }, event.origin);
      } catch {
        parent.postMessage({ failed: true }, event.origin);
      }
    });
  }
})();
