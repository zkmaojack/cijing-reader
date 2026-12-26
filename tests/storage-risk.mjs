// 统一存储的异常情况：不标准的旧数据、半个表情符号、应急副本损坏、浏览器模式、其他端口、清空后的磁盘残留。
// 用法：node tests/storage-risk.mjs [用例名…] [--old <2.0.1 exe>] [--exe <exe>]。需要 8765 空闲，请串行运行。
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { launch, children } from "./preview-pan/desktop/app.mjs";

const args = process.argv.slice(2), option = (name, value) => { const i = args.indexOf(name); return i < 0 ? value : args.splice(i, 2)[1]; };
const oldExe = option("--old", "target/store-201.exe"), newExe = option("--exe", "target/claude-ui/release/yujie-reader.exe");
const HISTORY = "cijing-editor-history-v2", NOTES = "yujie-history-notes-v1", work = fs.mkdtempSync(path.resolve("target/storage-risk-"));
const results = [], check = (name, ok, detail) => { results.push(ok); console.log(ok ? "通过" : "失败", name, ok ? "" : JSON.stringify(detail)); };
const folder = name => { const dir = path.join(work, name); fs.mkdirSync(dir); fs.copyFileSync(oldExe, path.join(dir, "old.exe")); fs.copyFileSync(newExe, path.join(dir, "new.exe")); return dir; };
const stop = async a => { await a.close(); await sleep(700); };
const entry = (article, i) => ({ id: "t" + i, timestamp: 1.7e12 + i, since: 1.7e12 + i, reason: "自动", doc: "doc" + i, draft: { article, doc: "doc" + i, updatedAt: 1.7e12, fields: { title: "" } } });
// 用 2.0.1 写入旧数据，并确认旧版自己能打开。
const seed = async (dir, history, more = "") => {
  let a = await launch(path.join(dir, "old.exe"), dir);
  await a.js(`localStorage.setItem("${HISTORY}",${JSON.stringify(JSON.stringify(history))});${more};true`); await stop(a);
};
const articles = a => a.js(`JSON.parse(readerStore.getItem("${HISTORY}")||"[]").map(e=>e.draft.article)`);
const reopen = async dir => { try { const a = await launch(path.join(dir, "new.exe"), dir); const found = await articles(a); await stop(a); return found; } catch (error) { for (const c of children) c.kill(); await sleep(800); return ["打不开：" + error.message]; } };
const has = (found, text) => found.some(article => article?.includes(text));

const cases = {
  async surrogate() {
    const dir = folder("surrogate"); await seed(dir, [entry("Good article one.", 1), entry("Broken \ud83d emoji.", 2)]);
    const found = await reopen(dir); check("旧历史含半个表情符号时仍能迁移", has(found, "Good article one."), found);
  },
  async shape() {
    const dir = folder("shape"); await seed(dir, [entry("Good article one.", 1), { id: "x", timestamp: 1, draft: { fields: { title: "T" } } }]);
    const found = await reopen(dir); check("旧历史有一条缺正文时，其余文章仍能迁移", has(found, "Good article one."), found);
  },
  async notes() {
    const dir = folder("notes"); await seed(dir, [entry("Good article one.", 1)], `localStorage.setItem("${NOTES}","[]")`);
    const found = await reopen(dir); check("标题数据损坏时文章仍能迁移", has(found, "Good article one."), found);
  },
  async typed() {
    const dir = folder("typed"), a = await launch(path.join(dir, "new.exe"), dir);
    const saved = await a.js('$("#article").value="Half emoji \\ud83d here. My long work.";state.editorTools.saveNow()'); await sleep(800); check("正文含半个表情符号时能保存", saved, await a.js('$("#draftStatus").textContent'));
    a.child.kill("SIGKILL"); await a.exited; await sleep(1000); const found = await reopen(dir); check("强行退出后能找回这篇文章", has(found, "My long work"), found);
  },
  async recovery() {
    const dir = folder("recovery"), a = await launch(path.join(dir, "new.exe"), dir); await a.js('$("#article").value="Healthy database article.";state.editorTools.saveNow()'); await stop(a);
    fs.writeFileSync(path.join(dir, "data/storage/recovery.json"), "{broken"); const found = await reopen(dir); check("只有应急副本损坏时，正常的文章库仍能打开", has(found, "Healthy database article."), found);
  },
  async browser() {
    const dir = folder("browser"); await seed(dir, [entry("Old desktop article.", 1)]);
    const server = spawn(path.join(dir, "new.exe"), ["--no-open"], { env: { ...process.env, YUJIE_DATA_DIR: path.join(dir, "data") } });
    const link = new URL(await new Promise(done => { let text = ""; server.stdout.on("data", part => { text += part; const m = text.match(/http:\S+#\w+/); if (m) done(m[0]); }); }));
    // 与 store.js 在普通浏览器中首次启动时的请求相同，那里没有旧数据。
    for (const body of [{ op: "load" }, { op: "import", items: {} }]) await fetch(link.origin + "/api/store", { method: "POST", headers: { Origin: link.origin, "X-Yujie-Token": link.hash.slice(1) }, body: JSON.stringify(body) });
    server.kill(); await sleep(800); const found = await reopen(dir); check("先用过浏览器模式，桌面版仍能迁移旧文章", has(found, "Old desktop article."), found);
  },
  async port() {
    const dir = folder("port"); await seed(dir, [entry("Article on 8765.", 1)]);
    const other = http.createServer((q, r) => r.writeHead(404).end()); await new Promise((ok, no) => other.once("error", no).listen(8765, "127.0.0.1", ok)); await seed(dir, [entry("Article on 8766.", 2)]);
    other.closeAllConnections(); await new Promise(done => other.close(done)); const found = await reopen(dir); check("8766 中的旧文章也能迁移", has(found, "Article on 8765.") && has(found, "Article on 8766."), found);
  },
  async residue() {
    const dir = folder("residue"); await seed(dir, [entry("PRIVATE-MARKER one.", 1), entry("PRIVATE-MARKER two.", 2)]);
    let a = await launch(path.join(dir, "new.exe"), dir); await a.js('$("[data-editor-action=history]").click();$("#historyClear").click();$("#historyClear").click();true'); await sleep(800); await stop(a);
    a = await launch(path.join(dir, "new.exe"), dir); await sleep(800); await stop(a);
    const left = fs.readdirSync(path.join(dir, "data"), { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => path.join(f.parentPath, f.name)).filter(f => { const bytes = fs.readFileSync(f); return ["utf8", "utf16le"].some(code => bytes.includes(Buffer.from("PRIVATE-MARKER", code))); });
    check("清空并重启后，磁盘文件中搜不到原文", !left.length, left.map(f => path.relative(dir, f)));
  },
  async many() {
    const dir = folder("many"), batch = from => Array.from({ length: 20 }, (_, i) => entry(["amber", "birch", "cedar", "delta"].map(w => w + (from + i)).join(" "), from + i));
    await seed(dir, batch(0)); const other = http.createServer((q, r) => r.writeHead(404).end()); await new Promise((ok, no) => other.once("error", no).listen(8765, "127.0.0.1", ok)); await seed(dir, batch(20));
    other.closeAllConnections(); await new Promise(done => other.close(done));
    const a = await launch(path.join(dir, "new.exe"), dir); await a.js('$("#article").value="A brand new article about lighthouse keepers.";state.editorTools.saveNow()'); await stop(a);
    const found = await reopen(dir); check("合并出 40 篇后再写一篇，旧文章没有被静默删掉", found.length === 41, found.length);
  },
  async copies() {
    const dir = folder("copies"); let a = await launch(path.join(dir, "new.exe"), dir); await a.js('$("#article").value="Healthy article.";state.editorTools.saveNow()'); await stop(a);
    fs.writeFileSync(path.join(dir, "data/storage/recovery.json"), '{"article":"PRIVATE-MARKER text');
    a = await launch(path.join(dir, "new.exe"), dir); await a.js('document.querySelectorAll("dialog[open]").forEach(d=>d.close());$("[data-editor-action=history]").click();$("#historyClear").click();$("#historyClear").click();true'); await sleep(800); await stop(a);
    a = await launch(path.join(dir, "new.exe"), dir); await sleep(800); await stop(a);
    const left = fs.readdirSync(path.join(dir, "data/storage")).filter(f => fs.readFileSync(path.join(dir, "data/storage", f)).includes("PRIVATE-MARKER")); check("清空并重启后，损坏的应急副本也已删除", !left.length, left);
  },
};
for (const [name, test] of Object.entries(cases)) if (!args.length || args.includes(name)) try { await test(); } catch (error) { check(`${name} 中断：${error.message}`, false); for (const c of children) c.kill(); await sleep(800); }
console.log(`存储异常情况 ${results.filter(Boolean).length}/${results.length}`); process.exit(results.every(Boolean) ? 0 : 1);
