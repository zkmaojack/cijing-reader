// 用法：node tests/preview-pan/ui-audit.mjs [--exe file] [--shots]
// 在各种窗口大小、语言、深浅色和弹窗状态下检查控件重叠、贴边、出界和文字被截断。
// 桌面程序的网页区（host）与浏览器模式（browser）都检查。有问题时退出码为 1。
import { spawn } from "node:child_process";
import fs from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { title, article } from "./fixture.mjs";
const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, "../..");
const i = process.argv.indexOf("--exe"), shots = process.argv.includes("--shots");
const exe = resolve(i < 0 ? resolve(root, "target/claude-ui/release/yujie-reader.exe") : process.argv[i + 1]);
const out = resolve(root, "target/preview-pan/ui-audit"), work = resolve(out, "run-" + Date.now());
fs.mkdirSync(work, { recursive: true });
const appPath = resolve(work, "ui-audit-app.exe"); fs.copyFileSync(exe, appPath);
// host 的宽高是网页区的大小，已扣除原生操作栏和设置面板。
const SIZES = { host: [[970, 767], [1150, 850], [712, 700], [760, 640], [640, 700], [444, 660], [444, 245]], browser: [[1440, 900], [1260, 820], [1000, 700], [700, 900], [460, 700]] };
const audit = `(()=>{
  const dialog=document.querySelector("dialog[open]"), scope=dialog||document.body, bad=[], W=document.documentElement.clientWidth, H=innerHeight;
  const float=".dictionary-popover,#dictionaryPopover,#resultCard,#toast,#paragraphTools";
  const seen=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>1&&r.height>1&&s.visibility!=="hidden"&&s.opacity!=="0"&&!e.closest("[hidden]")&&(e.checkVisibility?.()??true)};
  const own=e=>[...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim());
  const all=[...scope.querySelectorAll("*")].filter(e=>!e.closest("#previewCanvas,option,svg")&&(e.matches("button,input,select,textarea,summary")||own(e))&&seen(e)&&(dialog||!e.closest("dialog")));
  const name=e=>(e.id?"#"+e.id:e.tagName.toLowerCase())+"“"+(e.innerText||e.value||e.placeholder||"").trim().slice(0,18)+"”";
  const root=e=>e.closest(float);
  // 滚动容器内被裁掉的部分不算可见。
  const rect=e=>{let r=e.getBoundingClientRect(),b={l:r.left,t:r.top,r:r.right,b:r.bottom};for(let p=e.parentElement;p&&p!==document.body;p=p.parentElement){const s=getComputedStyle(p);if(s.overflowY!=="visible"||s.overflowX!=="visible"){const q=p.getBoundingClientRect();b={l:Math.max(b.l,q.left),t:Math.max(b.t,q.top),r:Math.min(b.r,q.right),b:Math.min(b.b,q.bottom)}}}return b};
  const box=new Map(all.map(e=>[e,rect(e)]));
  for(let a=0;a<all.length;a++){const x=all[a],p=box.get(x);if(p.r-p.l<1||p.b-p.t<1)continue;
    if(p.l<-1||p.r>W+1)bad.push("出界 "+name(x));
    if((root(x)||dialog)&&(p.t<-1||p.b>H+1))bad.push("超出屏幕 "+name(x));
    // 历史列表的正文摘要有意用省略号。
    if(!x.matches("textarea,#historyList strong,.history-summary,.history-title,#tourCard")&&x.scrollWidth>x.clientWidth+1&&x.clientWidth>0&&getComputedStyle(x).display!=="inline")bad.push("文字截断 "+name(x));
    for(let b=a+1;b<all.length;b++){const y=all[b],q=box.get(y);if(x.contains(y)||y.contains(x)||root(x)!==root(y)||q.r-q.l<1||q.b-q.t<1)continue;
      const dx=Math.min(p.r,q.r)-Math.max(p.l,q.l),dy=Math.min(p.b,q.b)-Math.max(p.t,q.t);
      if(dx>1&&dy>1)bad.push("重叠 "+name(x)+" 与 "+name(y));
      else if(x.matches("button,input,select,textarea")&&y.matches("button,input,select,textarea")&&((dx>4&&dy>-3)||(dy>4&&dx>-3)))bad.push("贴边 "+name(x)+" 与 "+name(y));}}
  if(document.documentElement.scrollWidth>W+1)bad.push("页面出现横向滚动");
  return [...new Set(bad)]})()`;
const setText = (t, a) => `for(const [id,v] of ${JSON.stringify([["#title", t], ["#article", a]])}){$(id).value=v;$(id).dispatchEvent(new Event("input",{bubbles:true}))}true`;
const STATES = {
  "空白": ["true", "true"],
  "正文": [setText(title, article), "true"],
  "查找": ['$("#findPanel").hidden&&$("#findToggleBtn, #findBtn")?.click();$("#findPanel").hidden=false;true', '$("#findPanel").hidden=true;true'],
  "导出菜单": ['$("#exportBtn").click();true', '$("#exportMenu").close();true'],
  "历史": ['state.editorTools.saveNow();state.editorTools.captureHistory();$("[data-editor-action=history]").click();true', 'document.querySelector("dialog[open]")?.close();true'],
  "历史操作": [`{const d=t=>({article:t,fields:{title:"A very long article title that does not fit into one row of the history page at all"},updatedAt:Date.now()});for(const t of ["one","one two"])YujieHistory.capture("清空前",{...d(t),doc:"a"});YujieHistory.capture("清空前",{...d("three"),doc:"b"});$("#historyBtn").click();const more=$("#historyList .history-tools [aria-expanded]");more.click();const items=()=>$$("#historyList .history-item:not(.renaming)");[...items().at(-1).querySelectorAll(".history-tools .button")].find(b=>/改名|Rename/.test(b.textContent)).click();[...items()[0].querySelectorAll(".history-tools .button")].at(-1).click();$("#historyClear").click()}true`, 'document.querySelector("dialog[open]")?.close();true'],
  "历史搜索": ['$("#historyBtn").click();$("#historySearch").value="lighthouse";$("#historySearch").dispatchEvent(new Event("input"));true', 'document.querySelector("dialog[open]")?.close();true'],
  "新建确认": ['$("#clearBtn").click();true', 'document.querySelector("dialog[open]")?.close();true'],
  "保存失败": ['$("#saveFailureDialog").showModal();true', 'document.querySelector("dialog[open]")?.close();true'],
  "查词": ['{const w=[...$$("#previewCanvas .preview-base")].find(e=>/lighthouse/.test(e.textContent));w.dispatchEvent(new MouseEvent("click",{bubbles:true,clientX:innerWidth-40,clientY:innerHeight-60}))}true', '$("#dictionaryPopover").hidden=true;true'],
  "导出完成": ['$("#resultTitle").textContent="PDF";$("#resultMeta").textContent="C:/Users/someone/Documents/A very long folder name/Another folder/Preview Pan Regression.pdf";$("#resultCard").hidden=false;true', '$("#resultCard").hidden=true;true'],
  "段落工具": ['(async()=>{const l=$$("#previewCanvas .preview-line[data-start]")[3];l.scrollIntoView({block:"center"});await new Promise(r=>setTimeout(r,120));$("#paragraphTools").hidden=true;l.dispatchEvent(new PointerEvent("pointerover",{bubbles:true}));if($("#paragraphTools").hidden)throw Error("段落工具没有出现");return true})()', "true"],
  "自定义纸张": ['for(const [i,v] of [["#pageSize","custom"],["#marginPreset","custom"],["#layoutPreset","custom"]]){$(i).value=v;$(i).dispatchEvent(new Event("input",{bubbles:true}));$(i).dispatchEvent(new Event("change",{bubbles:true}))}true', '$("#resetLayout").click();true'],
  ...Object.fromEntries(Array.from({ length: 15 }, (_, n) => [`引导 ${n + 1}`, [`(async()=>{if(!$("#tour").open)YujieTour.open();$("#tourNext").focus();for(let k=0;k<40&&!$("#tourCount").textContent.startsWith("${n + 1} ");k++){$("#tourNext").click();await new Promise(r=>setTimeout(r,120))}if(!$("#tourCount").textContent.startsWith("${n + 1} "))throw Error("引导没有到达这一步");return true})()`, n === 14 ? '$("#tour").close();true' : "true"]])),
  "全屏预览": ["togglePreviewFocus(true);true", "togglePreviewFocus(false);true"],
};
let app, edge, ws; const pending = new Map(); let nextId = 0;
const send = (method, params = {}, sessionId) => new Promise((ok, fail) => { const id = ++nextId, timer = setTimeout(() => fail(Error("超时 " + method)), 30000); pending.set(id, { ok, fail, timer }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
const problems = []; let states = 0;
async function run(mode, english, dark, url) {
  const { browserContextId } = await send("Target.createBrowserContext");
  const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (m, p) => send(m, p, sessionId);
  const js = async expression => { const r = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  await cdp("Page.enable"); await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  if (mode === "host") await cdp("Page.addScriptToEvaluateOnNewDocument", { source: "window.__CPUI_HOST__=true;window.ipc={postMessage(){}};" });
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: 'window.addEventListener("reader-storage-ready",()=>readerStore.setItem("yujie-tour-done-v1","1"))' });
  await cdp("Page.navigate", { url });
  for (let n = 0; n < 150 && !await js('typeof state!=="undefined"&&!!state.draftReady'); n++) await sleep(100);
  await js(`YujieI18n.setLocale("${english ? "en" : "zh-Hans"}");applyTheme("${dark ? "dark" : "light"}");true`);
  const tag = `${mode} ${english ? "英" : "中"}${dark ? "深" : "浅"}`;
  for (const [name, [enter, leave]] of Object.entries(STATES)) {
    try { await js(enter); } catch (e) { problems.push(`${tag} ${name}：脚本失败 ${String(e.message).slice(0, 200)}`); continue; }
    await sleep(name === "正文" ? 1500 : 250);
    for (const [w, h] of SIZES[mode]) {
      await cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false }); await sleep(90);
      if (name === "查词" || name === "段落工具") { await js(enter); await sleep(name === "查词" && w === SIZES[mode][0][0] ? 1500 : 60); }
      states++;
      for (const b of await js(audit)) problems.push(`${tag} ${name} ${w}x${h}：${b}`);
      if (shots && (english === dark)) fs.writeFileSync(resolve(out, `${mode}-${english ? "en-dark" : "zh-light"}-${name}-${w}.png`), Buffer.from((await cdp("Page.captureScreenshot", { format: "png" })).data, "base64"));
    }
    await js(leave).catch(() => {});
  }
  await send("Target.closeTarget", { targetId });
}
const started = Date.now();
try {
  app = spawn(appPath, ["--no-open"], { cwd: work, windowsHide: true, env: { ...process.env, YUJIE_DATA_DIR: resolve(work, "data") } });
  const url = await Promise.race([new Promise(r => { let s = ""; app.stdout.on("data", d => { s += d; const m = s.match(/http:\/\/\S+\/#\w+/); if (m) r(m[0]); }); }), sleep(15000).then(() => { throw Error("本地服务未输出地址"); })]);
  const profile = resolve(work, "edge-profile");
  edge = spawn(process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--disable-background-networking", "--disable-sync", "about:blank"], { windowsHide: true, stdio: "ignore" });
  const portFile = resolve(profile, "DevToolsActivePort"); for (let n = 0; n < 100 && !fs.existsSync(portFile); n++) await sleep(100); await sleep(200);
  const [port, path] = fs.readFileSync(portFile, "utf8").trim().split("\n");
  ws = new WebSocket(`ws://127.0.0.1:${port}${path.trim()}`); await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  ws.onmessage = e => { const d = JSON.parse(e.data), p = pending.get(d.id); if (!p) return; pending.delete(d.id); clearTimeout(p.timer); d.error ? p.fail(Error(d.error.message)) : p.ok(d.result); };
  const jobs = []; for (const mode of ["host", "browser"]) for (const english of [false, true]) for (const dark of [false, true]) jobs.push(run(mode, english, dark, url));
  for (const r of await Promise.allSettled(jobs)) if (r.status === "rejected") problems.push("测试脚本失败 " + String(r.reason?.stack || r.reason).slice(0, 400));
} finally {
  if (ws?.readyState === 1) { await send("Browser.close").catch(() => {}); ws.close(); }
  edge?.kill(); app?.kill(); await sleep(500);
  console.log("运行目录保留在 " + work);
}
fs.writeFileSync(resolve(out, "results.json"), JSON.stringify({ states, problems }, null, 1));
console.log(`检查 ${states} 个界面状态，问题 ${problems.length} 个，用时 ${(Date.now() - started) / 1000}s`);
const groups = new Map(); for (const p of problems) { const k = p.split("：").slice(1).join("："); groups.set(k, [...(groups.get(k) || []), p.split("：")[0]]); }
for (const [k, v] of groups) console.log(`${v.length} 次  ${k}  例：${v.slice(0, 3).join(" / ")}`);
process.exitCode = problems.length ? 1 : 0;
