// 更新按钮测试：无新版、有新版、断网、文件损坏、保存失败、有对话框打开、更新后记录保留。会短暂弹出窗口。
// 用法：node tests/installer/update.mjs。本机服务器代替 GitHub，不访问网络，不要与其他窗口测试同时运行。
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { launch, children } from "../preview-pan/desktop/app.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), built = path.join(root, "target/claude-ui"), run = promisify(execFile);
const work = path.join(root, "target/update-test", String(Date.now())), app = path.join(work, "更新 测试"), data = path.join(work, "data"), reader = path.join(app, "yujie-reader.exe");
const results = [], check = (n, ok, d) => { results.push(!!ok); console.log(ok ? "通过" : "失败", n, ok ? "" : JSON.stringify(d)?.slice(0, 500) ?? ""); };
const setup = fs.readFileSync(path.join(built, "dist", fs.readdirSync(path.join(built, "dist")).find(f => f.endsWith("-setup.exe"))));
const version = fs.readFileSync(path.join(root, "Cargo.toml"), "utf8").match(/^version = "(.+)"/m)[1], NEW = "9.9.9";
let offered = version, broken = false, down = false, slow = 0; const asked = [];
const server = http.createServer(async (q, r) => {
  asked.push(q.url); if (down) { r.writeHead(503); return r.end(); }
  if (q.url === "/latest") { r.writeHead(200, { "Content-Type": "application/json" }); return r.end(JSON.stringify({ tag_name: "v" + offered, name: "语界精读", assets: [{ name: "SHA256SUMS.txt", size: 1, digest: "sha256:" + "0".repeat(64), browser_download_url: "x" }, { name: `yujie-reader-v${offered}-setup.exe`, uploader: { login: "a" }, size: setup.length, digest: "sha256:" + createHash("sha256").update(setup).digest("hex"), browser_download_url: "x" }], body: "## 更新内容\r\n- **历史**页面改进 " + "长".repeat(9000) }, null, 2)); }
  if (q.url === `/download/v${NEW}/yujie-reader-v${NEW}-setup.exe`) { const body = Buffer.from(setup); if (broken) body[5000] ^= 255; r.writeHead(200, { "Content-Length": body.length }); for (let at = 0; at < body.length; at += 2 ** 20) { r.write(body.subarray(at, at + 2 ** 20)); if (slow) await sleep(slow); } return r.end(); }
  r.writeHead(404); r.end();
}).listen(0, "127.0.0.1"); await new Promise(r => server.once("listening", r));
const env = { YUJIE_DATA_DIR: data, YUJIE_SETUP_TEST: work, YUJIE_UPDATE_TEST: `http://127.0.0.1:${server.address().port}` };
const names = async a => (await a.ui()).items.map(i => i.name);
const see = async (a, pattern, seconds = 15) => { let seen = []; for (const t = Date.now(); Date.now() - t < seconds * 1000;) { seen = await names(a).catch(() => []); if (seen.some(n => pattern.test(n))) return seen; await sleep(200); } throw Error(`没有出现 ${pattern}：${seen}`); };
const running = async () => JSON.parse((await run("powershell.exe", ["-NoProfile", "-Command", `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | ? { $_.ExecutablePath -like '*update-test*' } | % { @{id=[int]$_.ProcessId;path=$_.ExecutablePath} })`])).stdout || "[]");
const clear = () => run("reg.exe", ["delete", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\YujieReaderTest", "/f"]).catch(() => {});
const type = text => `$("#article").value=${JSON.stringify(text)};$("#article").dispatchEvent(new Event("input",{bubbles:true}));true`;
fs.mkdirSync(path.join(app, "ai"), { recursive: true }); fs.writeFileSync(path.join(app, "ai/keep.txt"), "model");
for (const f of ["yujie-reader.exe", "uninstall.exe"]) fs.copyFileSync(path.join(built, "payload", f), path.join(app, f)); fs.writeFileSync(path.join(app, "THIRD_PARTY_NOTICES.md"), "OLD");
fs.mkdirSync(path.join(data, "update"), { recursive: true }); fs.writeFileSync(path.join(data, "update/yujie-reader-v2.0.0-setup.exe"), "old");
await clear();
try {
  const a = await launch(reader, app, [], env); await a.until("state.draftReady"); let seen = await see(a, /^检查更新$/);
  check("设置面板显示版本号，启动时不自动联网", seen.some(n => n.includes(version)) && !asked.length, { seen, asked });
  await a.ui("invoke", { Name: "检查更新" }); await see(a, /已是最新版本/); check("没有新版时提示已是最新", true);
  down = true; await a.ui("invoke", { Name: "检查更新" }); seen = await see(a, /暂时无法检查更新/); check("连不上时有说明，并可打开下载页面", seen.includes("打开下载页面"), seen); down = false;
  offered = "1.9.9"; await a.ui("invoke", { Name: "检查更新" }); await see(a, /已是最新版本/); check("不会降级到旧版本", true);
  offered = NEW; broken = true; await a.ui("invoke", { Name: "检查更新" }); seen = await see(a, /^立即更新$/); check("显示新版本号和更新内容", seen.some(n => n.includes("有新版本 " + NEW)) && seen.some(n => n.includes("历史页面改进")), seen); await sleep(500); const all = await a.ui(), box = all.items.find(i => i.name === "立即更新"); check("“立即更新”按钮自动滚动到可见位置", box.y >= all.web[1] && box.y + box.h <= all.web[3], { box, web: all.web }); await a.ui("shot", { Path: path.join(work, "available.png") });
  await a.ui("invoke", { Name: "立即更新" }); await see(a, /下载没有完成/); check("文件损坏时不安装，旧版继续可用", a.child.exitCode === null && fs.readFileSync(path.join(app, "THIRD_PARTY_NOTICES.md"), "utf8") === "OLD" && !fs.readdirSync(path.join(data, "update")).some(f => f.includes(NEW)), fs.readdirSync(path.join(data, "update"))); broken = false;
  await a.js(type("UNSAVED article")); await a.js('window.__set=Storage.prototype.setItem;Storage.prototype.setItem=function(){throw new DOMException("full","QuotaExceededError")};true');
  await a.ui("invoke", { Name: "检查更新" }); await see(a, /^立即更新$/); await a.ui("invoke", { Name: "立即更新" }); await see(a, /已取消更新/); await sleep(2500);
  check("文章保存失败时不更新，软件和文章都还在", a.child.exitCode === null && (await a.js('$("#article").value')) === "UNSAVED article" && fs.readFileSync(path.join(app, "THIRD_PARTY_NOTICES.md"), "utf8") === "OLD");
  await a.js('Storage.prototype.setItem=window.__set;$("#saveFailureDialog").close();true'); await sleep(300);
  await a.js(type("KEPT article. MARK")); await a.js('$("#grade").value="P1";$("#grade").dispatchEvent(new Event("change",{bubbles:true}));true');
  // 更新正在等保存结果时，用户选择放弃修改并关闭：软件退出，但不能启动安装程序。
  const other = path.join(work, "discard"), otherApp = path.join(other, "app"); fs.mkdirSync(otherApp, { recursive: true }); fs.copyFileSync(path.join(built, "payload/yujie-reader.exe"), path.join(otherApp, "yujie-reader.exe"));
  const discards = async () => {
    const b = await launch(path.join(otherApp, "yujie-reader.exe"), otherApp, [], { ...env, YUJIE_DATA_DIR: path.join(other, "data") }); await b.until("state.draftReady");
    await b.js('window.flushDraftForClose=()=>{window.ipc.postMessage("close:discard");window.ipc.postMessage("close:saved")};true');
    await b.ui("invoke", { Name: "检查更新" }); await see(b, /^立即更新$/); await b.ui("invoke", { Name: "立即更新" });
    await Promise.race([b.exited, sleep(20000)]); const code = b.child.exitCode; await sleep(2500);
    check("等待保存时放弃修改，软件正常退出，不启动安装程序", code === 0 && !(await running()).some(p => p.path.includes("setup")), { code, running: await running() });
  };
  slow = 120; await a.ui("invoke", { Name: "检查更新" }); await see(a, /^立即更新$/); await a.ui("invoke", { Name: "立即更新" }); await see(a, /正在下载/); await a.ui("shot", { Path: path.join(work, "download.png") });
  await a.js('$("#newArticleDialog").showModal();true'); await see(a, /正在保存并更新/); await sleep(1500); check("有对话框打开时先等待，不会突然退出", a.child.exitCode === null);
  await a.js(type("KEPT article. MARK typed while downloading")); const old = fs.statSync(reader).mtimeMs; await a.js('$("#newArticleDialog").close();true');
  await Promise.race([a.exited, sleep(8000)]); check("保存后旧版自动退出", a.child.exitCode === 0, a.child.exitCode);
  let again = []; for (let n = 0; n < 60 && !again.length; n++) { await sleep(400); again = (await running()).filter(p => p.path.endsWith("yujie-reader.exe")); }
  check("更新后自动重新打开", again.length === 1, again); check("程序文件已替换", fs.statSync(reader).mtimeMs > old && fs.readFileSync(path.join(app, "THIRD_PARTY_NOTICES.md"), "utf8") === fs.readFileSync(path.join(built, "payload/THIRD_PARTY_NOTICES.md"), "utf8") && !fs.readdirSync(app).some(f => f.endsWith(".new")), fs.readdirSync(app));
  let tab; for (let n = 0; n < 80 && !tab; n++) { await sleep(200); tab = await fetch(`http://127.0.0.1:${a.port}/json`).then(r => r.json()).then(t => t.find(x => x.url.startsWith("http://127.0.0.1"))).catch(() => null); }
  const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r); await sleep(1500);
  const value = await new Promise(r => { ws.onmessage = e => r(JSON.parse(e.data).result.result.value); ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { returnByValue: true, expression: '({article:$("#article").value,history:JSON.parse(localStorage["cijing-editor-history-v2"]||"[]").map(h=>h.draft.article),grade:$("#grade").value,tour:$("#tour").open})' } })); }); ws.close();
  check("更新后是空白页，最后输入的文章在历史中，年级保留，不再弹引导", value.article === "" && value.history[0] === "KEPT article. MARK typed while downloading" && value.grade === "P1" && !value.tour, value);
  check("模型文件夹没有改动", fs.readFileSync(path.join(app, "ai/keep.txt"), "utf8") === "model" && fs.readdirSync(path.join(app, "ai")).length === 1);
  check("不会补建已删除的桌面快捷方式", !fs.existsSync(path.join(work, "desktop/语界精读.lnk")) && fs.existsSync(path.join(work, "programs/语界精读.lnk")));
  await sleep(4500); check("旧的安装包已清理", !fs.existsSync(path.join(data, "update/yujie-reader-v2.0.0-setup.exe")), fs.readdirSync(path.join(data, "update")));
  check("安装程序已退出", !(await running()).some(p => p.path.endsWith("-setup.exe")));
  for (const p of await running()) try { process.kill(p.id); } catch { } await sleep(800); slow = 0; await discards();
} catch (e) { check("步骤出错", false, String(e.stderr || e.stack)); }
finally { for (const c of children) c.kill(); for (const p of await running()) try { process.kill(p.id); } catch { } await clear(); server.close(); }
console.log("截图保留在", work); console.log(`更新 ${results.filter(Boolean).length}/${results.length} 通过`); process.exit(results.every(Boolean) ? 0 : 1);
