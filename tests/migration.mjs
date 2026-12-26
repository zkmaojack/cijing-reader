// Pure conversion tests: no WebView, user files or network.
import assert from "node:assert/strict";
globalThis.window = {};
await import("../assets/web/migration.js");
const { merge, normalize, encode } = window.readerMigration;
const H = "cijing-editor-history-v2", D = "cijing-editor-draft-v2", N = "yujie-history-notes-v1";
const record = article => ({id:"same",doc:"doc",timestamp:100,draft:{article,doc:"doc",fields:{title:"Example"}}});
const first = record("A finch on the fence.");
const other = record("A hawk above the field.");
const source = (entry,name,theme) => ({
  [H]:JSON.stringify([entry]), [N]:JSON.stringify({doc:{name}}), "cijing-theme":theme,
});
const data = merge([
  [8765,source(first,"Finch","dark")],
  [8766,source(other,"Hawk","light")],
  [8767,source(first,"Duplicate","light")],
  [8794,{[D]:JSON.stringify({article:"A fox by the gate.",updatedAt:400})}],
]);
const history = JSON.parse(data.items[H]), notes = JSON.parse(data.items[N]);
assert.equal(data.items["cijing-theme"],"dark");
assert.equal(history.length,3);
assert.equal(new Set(history.map(e=>e.id)).size,3);
assert.equal(history[0].draft.article,"A fox by the gate.");
assert.equal(notes[history[1].doc].name,"Finch");
assert.equal(notes[history[2].doc].name,"Hawk");
console.log("PASS duplicate records, conflicting ids, port priority, port 8794 draft");
const invalid = {id:"bad",draft:{fields:{title:"No body"}}};
const broken = JSON.stringify([first,invalid,record("A \ud83d and a 🐦.")]);
const mixed = merge([[8765,{[H]:broken,[N]:"[",[D]:"{oops",recovery:JSON.stringify({article:"A recovered note."})}]]);
assert.equal(mixed.items[N],undefined);
assert.equal(JSON.parse(mixed.items[H]).length,3);
const originals=mixed.rejected.map(item=>JSON.parse(item).raw);
assert.ok(originals.includes(broken) && originals.includes("[") && originals.includes("{oops"));
assert.ok(originals.some(r=>r.id==="bad"));
assert.ok(JSON.parse(mixed.items[H]).some(e=>e.draft.article==="A � and a 🐦."));
assert.equal(JSON.parse(normalize(D,JSON.stringify({article:"\ud83d 🐦"}))).article,"� 🐦");
assert.equal(JSON.parse(encode({draft:{article:"a\udc00b"}})).draft.article,"a�b");
console.log("PASS quarantine, mixed valid and invalid data, draft and recovery Unicode");

await import("../assets/web/history.js");
const huge = "Ferns catch the early light. ".repeat(95000);
const now = Date.now();
const large = { ...record(huge), reason:"自动版本", since:now, timestamp:now };
const imported = merge([[8765, { [H]:JSON.stringify([large,first]) }]]);
let saved = imported.items[H];
globalThis.readerStore = {
  getItem: key => key === H ? saved : null,
  setItem(key,value) { assert.equal(key,H); saved=value; },
};
const capture = window.YujieHistory.capture;
capture("自动版本",{...large.draft,article:huge+"A new leaf.",updatedAt:now+100});
capture("自动版本",{doc:"new",article:"The heron landed on a rock."});
const kept=JSON.parse(saved);
assert.ok(huge.length>2500000);
assert.deepEqual(kept.filter(e=>e.migrated).map(e=>e.draft.article),[huge,first.draft.article]);
assert.equal(kept[0].draft.doc,"new");
console.log("PASS imported versions survive automatic edits and the character limit");
