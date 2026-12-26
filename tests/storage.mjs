// Run serially with a pre-migration executable built from the 2.0.1 source.
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { launch, children } from "./preview-pan/desktop/app.mjs";

const folder = fs.mkdtempSync(path.resolve("target/storage-test-"));
const sql = statement => {
  const db = new DatabaseSync(path.join(folder,"data/storage/reader.db"), {open:true});
  try { db.exec(statement); } finally { db.close(); }
};
const expire = process.argv.includes("--expire");
const copy = (file,name) => {
  const to = path.join(folder,name);
  fs.copyFileSync(file,to);
  return to;
};
const [oldPath,newPath] = process.argv.slice(2).filter(arg => arg !== "--expire");
const previous = copy(oldPath || "target/store-201.exe","old.exe");
const current = copy(newPath || "target/claude-ui/release/yujie-reader.exe","new.exe");
let hits = 0;
const occupied = http.createServer((req,res) => {hits++; res.writeHead(404).end()});
const get = a => a.js('JSON.parse(readerStore.getItem("cijing-editor-history-v2") || "[]")');
async function start() {
  const a = await launch(current,folder);
  await a.until("state.draftReady");
  return a;
}
async function stop(a) {
  assert.equal(await a.close(),0);
  await sleep(600);
}
try {
  let a = await launch(previous,folder);
  assert.equal(new URL(a.url).port,"8765");
  await a.js('applyTheme("dark"); YujieI18n.setLocale("en").then(()=>true)');
  await a.js('$("#title").value="Garden";$("#article").value="A red robin visits our garden.";state.editorTools.saveNow();true');
  await a.js('localStorage.setItem("yujie-history-notes-v1",JSON.stringify({[JSON.parse(localStorage["cijing-editor-history-v2"])[0].doc]:{name:"Robin note"}}));$("#title").value="River";$("#article").value="Two otters swim upstream.";$("#lineHeight").value="2.6";state.editorTools.saveNow();true');
  await stop(a);
  await new Promise((ok,no)=>occupied.once("error",no).listen(8765,"127.0.0.1",ok));
  a = await start();
  assert.notEqual(new URL(a.url).port,"8765");
  const entries = await get(a);
  assert.equal(entries[0].draft.article,"Two otters swim upstream.");
  assert.equal(entries[0].draft.fields.title,"River");
  assert.ok(entries.some(e=>e.draft.article==="A red robin visits our garden."));
  assert.equal(await a.js('$("#lineHeight").value'),"2.6");
  assert.deepEqual(await a.js('[document.documentElement.dataset.theme,YujieI18n.getLocale()]'),["dark","en"]);
  assert.ok(await a.js('readerStore.getItem("yujie-history-notes-v1").includes("Robin note")'));
  assert.equal(hits,0);
  console.log("PASS occupied 8765, no traffic to owner, old draft, history, title, notes, settings");
  for (const route of ["store","speech","speech/check","speech/download"]) {
    assert.equal((await fetch(a.url+"api/"+route,{method:"POST",headers:{Origin:new URL(a.url).origin},body:"{}"})).status,403);
  }
  console.log("PASS unsigned storage and all speech requests refused");
  await a.js('readerStore.setItem("cijing-editor-history-v2",JSON.stringify(JSON.parse(readerStore.getItem("cijing-editor-history-v2")).slice(0,1)));true');
  await stop(a);
  await new Promise(ok=>occupied.close(ok));
  a=await start();
  assert.equal(new URL(a.url).port,"8765");
  assert.equal((await get(a)).length,1);
  assert.ok(await a.js('localStorage.getItem("cijing-editor-history-v2").includes("robin")'));
  console.log("PASS old copy retained but removed article not reimported");
  await stop(a);
  if (expire) sql("UPDATE migration SET completed=unixepoch()-30*86400");
  await new Promise(ok=>occupied.listen(8765,"127.0.0.1",ok));
  a=await start();
  if (!expire) {
    await a.js('$("[data-editor-action=history]").click();$("#historyClear").click();$("#historyClear").click();true');
    await a.until('readerStore.getItem("cijing-editor-history-v2")==="[]"');
  }
  await sleep(600);
  await stop(a);
  await new Promise(ok=>occupied.close(ok));
  a=await start();
  assert.equal((await get(a)).length,expire ? 1 : 0);
  assert.equal(await a.js('localStorage.getItem("cijing-editor-history-v2")'),null);
  assert.equal(hits,0);
  console.log(expire ? "PASS 30-day expiry across ports" : "PASS clear all purges old copy immediately across ports");
  sql("CREATE TRIGGER fail_draft BEFORE INSERT ON kv WHEN NEW.key='cijing-editor-draft-v2' BEGIN SELECT RAISE(ABORT,'test write failure'); END");
  await a.js('$("#article").value="One heron landed nearby.";$("#article").dispatchEvent(new Event("input",{bubbles:true}));$("#tourBtn").click();true');
  await a.until('/Recovery copy saved|应急副本/.test($("#draftStatus").textContent)');
  assert.equal(await a.js('$("#tour").open'),false);
  a.child.kill();
  await a.exited;
  await sleep(800);
  sql("DROP TRIGGER fail_draft");
  await new Promise(ok=>occupied.listen(8765,"127.0.0.1",ok));
  a=await start();
  assert.equal((await get(a))[0].draft.article,"One heron landed nearby.");
  console.log("PASS SQLite rejects write, app killed, recovery on different port");
  await stop(a);
  // Corrupt only the disposable test database. The independent copy must
  // remain readable, and a retry must not silently create an empty history.
  const storage = path.join(folder,"data","storage");
  const backup = JSON.stringify({ article:"The heron took flight.", fields:{title:"Evening"} });
  fs.writeFileSync(path.join(storage,"recovery.json"),backup);
  fs.writeFileSync(path.join(storage,"reader.db"),"damaged fixture");
  a=await launch(current,folder,[],{EXPECT_STORAGE_ERROR:"1"});
  await a.until('document.querySelector("dialog[open] textarea")?.value.includes("The heron took flight.")');
  assert.equal(await a.js('document.querySelector("main").inert'),true);
  assert.equal(fs.readFileSync(path.join(storage,"recovery.json"),"utf8"),backup);
  assert.equal(fs.readFileSync(path.join(storage,"reader.db"),"utf8"),"damaged fixture");
  console.log("PASS damaged database blocks blank editor and exposes copy without overwriting files");
  await a.cdp("Page.enable");
  await a.cdp("Emulation.setEmulatedMedia",{features:[{name:"prefers-color-scheme",value:"dark"}]});
  await a.cdp("Page.addScriptToEvaluateOnNewDocument",{
    source:'Object.defineProperty(navigator,"language",{value:"en-US"})',
  });
  await a.cdp("Page.reload");
  await a.until('document.documentElement.dataset.theme==="dark" && document.querySelector("#archiveAndRestart")?.textContent.includes("Keep damaged")');
  const checkDialog = async id => {
    const layout = await a.js(`(()=>{
      const d=document.getElementById("${id}").closest("dialog");
      const [b,c]=[...d.querySelectorAll("button")].map(n=>n.getBoundingClientRect());
      return {gap:Math.max(c.left-b.right,c.top-b.bottom), top:b.top-bElement().bottom,
        fits:d.scrollWidth<=d.clientWidth, dark:getComputedStyle(d).colorScheme==="dark",
        english:!/[一-龥]/.test(d.textContent)};
      function bElement(){return d.querySelector("button").previousElementSibling.getBoundingClientRect()}
    })()`);
    assert.ok(layout.gap>=8 && layout.top>=12 && layout.fits && layout.dark && layout.english, JSON.stringify(layout));
  };
  await checkDialog("archiveAndRestart");
  await a.js('document.querySelector("#archiveAndRestart").click();true');
  await checkDialog("confirmArchive");
  console.log("PASS English dark storage dialogs have spaced controls and no horizontal overflow");
  await a.until('!!document.querySelector("#archiveAndRestart")');
  await a.js('document.querySelector("#confirmArchive").previousElementSibling.click();true');
  await a.until('!document.querySelector("#confirmArchive")');
  assert.equal(fs.readFileSync(path.join(storage,"reader.db"),"utf8"),"damaged fixture");
  await a.js('document.querySelector("#archiveAndRestart").click();document.querySelector("#confirmArchive").click();true');
  await a.until('document.querySelector("#confirmArchive")?.parentNode?.textContent.includes("storage.damaged-")');
  const archived = fs.readdirSync(path.dirname(storage)).find(name=>name.startsWith("storage.damaged-"));
  assert.ok(archived);
  assert.equal(fs.readFileSync(path.join(storage,"..",archived,"reader.db"),"utf8"),"damaged fixture");
  assert.equal(fs.readFileSync(path.join(storage,"..",archived,"recovery.json"),"utf8"),backup);
  await a.js('document.querySelector("#confirmArchive").click();true');
  await sleep(700);
  await a.until('typeof state!=="undefined" && state.draftReady');
  assert.deepEqual(await get(a),[]);
  assert.equal(await a.js('$("#article").value'),"");
  console.log("PASS cancelling preserves files; explicit confirmation archives database and recovery and starts empty");
  await stop(a);
} finally {
  for (const child of children) child.kill();
  occupied.close();
}
