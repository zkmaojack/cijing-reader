// 用法：node tests/preview-pan/desktop/run.mjs [--exe file]
// 启动程序副本测试 CPUI 窗口：设置面板、导出保存窗口、关闭清理、草稿。会短暂出现测试窗口。
// 有失败项时退出码为 1，截图和结果写入 target/preview-pan/desktop/。
import fs from "node:fs";
import os from "node:os";
import zlib from "node:zlib";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { title, article } from "../fixture.mjs";
import { launch, children } from "./app.mjs";
const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, "../../..");
const i = process.argv.indexOf("--exe");
const exe = resolve(i < 0 ? resolve(root, "target/claude-ui/release/yujie-reader.exe") : process.argv[i + 1]);
const out = resolve(root, "target/preview-pan/desktop"), started = Date.now(), log = [];
fs.mkdirSync(out, { recursive: true });
const check = (name, ok, detail) => { log.push({ name, ok: !!ok, detail }); console.log(ok ? "通过" : "失败", name, ok && !process.argv.includes("-v") ? "" : JSON.stringify(detail) ?? ""); };
const step = async (name, f) => { try { await f(); } catch (e) { check(name, false, String(e.stderr || e.message).slice(0, 500)); } };
const folder = name => { const dir = resolve(out, `run-${name}-${Date.now()}`); fs.mkdirSync(dir, { recursive: true }); fs.copyFileSync(exe, resolve(dir, "yujie-claude-test.exe")); return dir; };
const start = dir => launch(resolve(dir, "yujie-claude-test.exe"), dir);
const fill = (t, a) => `for (const [id,v] of ${JSON.stringify([["#title", t], ["#article", a]])}) { $(id).value=v; $(id).dispatchEvent(new Event("input",{bubbles:true})); } true`;
const temp = a => resolve(os.tmpdir(), "yujie-reader-" + a.child.pid);
const list = dir => fs.existsSync(dir) ? fs.readdirSync(dir) : null;
const button = (l, name) => l.items.find(x => x.type === "Button" && x.name === name);
const press = (a, name) => { const p = a.ui("invoke", { Name: name }); p.catch(() => {}); return p; };
// 预览里实际渲染的字号（pt）、行高倍数和单词间距，不看输入框的值。
const rendered = a => a.js(`(async()=>{await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));const q=s=>getComputedStyle($("#previewCanvas .preview-token "+s)),pt=v=>Math.round(parseFloat(v)*7.5)/10,l=getComputedStyle($("#previewCanvas .preview-line:not(.preview-title)"));
  return {en:pt(l.fontSize),ipa:pt(q(".preview-ipa").fontSize),zh:pt(q(".preview-zh").fontSize),line:Math.round(parseFloat(l.lineHeight)/parseFloat(l.fontSize)*100)/100,gap:pt(l.wordSpacing)}})()`);
// 导出 PDF、导出 Word 和打印在网页菜单里，由原生的“导出”按钮打开。
const exportAs = async (a, format) => { await a.ui("invoke", { Name: "导出" }); await a.until('$("#exportMenu").open', "导出菜单"); await a.js(`$("#${format}Btn").click();true`); };
const value = (a, id) => a.js(`$("#${id}").value`);

// 取出 word/document.xml，支持未压缩和 deflate 两种条目。
function docxText(bytes) {
  for (let at = 0; (at = bytes.indexOf("PK\x03\x04", at, "latin1")) >= 0; at += 4) {
    const n = bytes.readUInt16LE(at + 26), start = at + 30 + n + bytes.readUInt16LE(at + 28);
    if (bytes.toString("utf8", at + 30, at + 30 + n) !== "word/document.xml") continue;
    const data = bytes.subarray(start, start + bytes.readUInt32LE(at + 18));
    return (bytes.readUInt16LE(at + 8) ? zlib.inflateRawSync(data) : data).toString("utf8");
  }
  return "";
}

async function exportsAndCleanup() {
  const dir = folder("export"), old = resolve(dir, "output"), target = resolve(dir, "教师 资料");
  fs.mkdirSync(old); fs.mkdirSync(target);
  fs.writeFileSync(resolve(old, "Old_Lesson_4bd5f9340001.pdf"), "x"); fs.writeFileSync(resolve(old, "我的笔记.txt"), "x");
  const a = await start(dir);
  await a.js(fill(title, article)); await a.until('state.previewState==="ready"&&!state.previewBusy&&$$(".sheet-frame").length>1', "预览");
  // 用自定义字号导出，核对导出文件与预览一致。
  const standard = await a.js('$$(".sheet-frame").length');
  await a.js('for(const [k,v] of [["layoutPreset","custom"],["englishSize","18"],["ipaSize","10"],["zhSize","11"]])desktopSet(k,v);true'); await sleep(500);
  const pages = await a.js('$$(".sheet-frame").length'); check("自定义字号改变预览页数", pages > standard, { standard, pages });
  await step("取消导出", async () => {
    const before = exportAs(a, "pdf"); const d = await a.ui("dialog"); await before;
    check("点击导出先弹出系统保存窗口", d.open && d.suggested === title + ".pdf", d);
    check("选择位置前没有生成文件", !(list(temp(a)) || []).length && list(old).length === 2, list(temp(a)));
    const l = await a.ui();
    check("等待选择时导出按钮不可点", l.items.filter(x => /导出/.test(x.name) && x.type === "Button").every(x => !x.enabled), l.items.filter(x => /导出/.test(x.name)));
    await a.ui("dialog", { W: 2 }); await a.until("!state.pdfBusy", "取消");
    check("取消后不生成文件", !(list(temp(a)) || []).length && !list(target).length, { toast: await a.js('$("#toast").textContent') });
  });
  for (const [format, name] of [["pdf", "导出 PDF"], ["docx", "导出 Word"]]) await step(name, async () => {
    const file = resolve(target, "Unit 1.2 海龟." + format);
    const p = exportAs(a, format); await a.ui("dialog", { W: 1, Path: format === "pdf" ? file.slice(0, -4) : file }); await p;
    await a.until(`!state.${format}Busy`, name, 300);
    const bytes = fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0);
    check(`${name}保存到所选文件夹`, bytes.subarray(0, format === "pdf" ? 4 : 2).toString() === (format === "pdf" ? "%PDF" : "PK"), { files: list(target), toast: await a.js('$("#toast").textContent') });
    if (format === "docx") { const xml = docxText(bytes); check("Word 使用自定义字号", ["36", "20", "22"].every(n => xml.includes(`w:sz w:val="${n}"`)), [...new Set(xml.match(/w:sz w:val="\d+"/g))]); }
    if (format === "pdf") check("PDF 页数等于预览页数", bytes.toString("latin1").match(/\/Type\s*\/Page\b/g)?.length === pages, { pages });
    check(`${name}后显示保存位置`, await a.js(`!$("#resultCard").hidden&&$("#resultMeta").textContent.includes(${JSON.stringify(file)})&&!!$("#openFolder").offsetWidth`), await a.js('$("#resultMeta").textContent'));
    check(`${name}后临时文件已删除`, !(list(temp(a)) || []).length, list(temp(a)));
  });
  await a.ui("shot", { Path: resolve(out, "export-done.png") });
  check("没有写入 output", list(old).length === 2, list(old));
  const code = await a.close();
  check("关闭后清理 output 中的导出文件，保留其他文件", code === 0 && JSON.stringify(list(old)) === '["我的笔记.txt"]', { code, left: list(old) });
  check("关闭后临时文件夹已删除", !fs.existsSync(temp(a)));
  check("用户保存的文件仍在", list(target).length === 2, list(target));
  if (a.err) check("没有错误输出", false, a.err);
  return dir;
}

async function windows() {
  const dir = folder("window"), a = await start(dir);
  await step("设置面板", async () => {
    await a.js('$("#demoBtn").click();true'); await a.until('$("#article").value.length>100', "示例"); await a.js('$("#article").value+=" Edited.";$("#article").dispatchEvent(new Event("input",{bubbles:true}));true');
    await a.ui("keys", { Name: "排版模板", Path: "32" }); await a.ui("keys", { Path: "40,13" }); await sleep(300);
    check("下拉框可选排版模板", await value(a, "layoutPreset") === "compact", await value(a, "layoutPreset"));
    await a.ui("keys", { Name: "整体字号", Path: "39,39" }); await sleep(300);
    check("滑块可调整体字号", await value(a, "fontScale") === "110", await value(a, "fontScale"));
    await a.ui("keys", { Name: "页边距", Path: "32" }); await a.ui("keys", { Path: "38,13" }); await sleep(400);
    let l = await a.ui(); check("自定义页边距显示四个输入框", await value(a, "marginPreset") === "custom" && ["上 mm", "下 mm", "左 mm", "右 mm"].every(n => l.items.some(x => x.name === n && x.type !== "Text")), [await value(a, "marginPreset"), l.items.map(x => x.type + x.name)]);
    await a.ui("shot", { Path: resolve(out, "settings-custom.png") });
    await a.ui("keys", { Name: "上 mm", Path: "38" }); await sleep(400);
    check("数字框可调上边距", await value(a, "marginTop") === "21", await value(a, "marginTop"));
    await a.ui("keys", { Name: "排版模板", Path: "32" }); await a.ui("keys", { Path: "38,13" }); await sleep(300);
    await a.js('desktopSet("fontScale","100");desktopSet("lineHeight","2.15");desktopSet("englishSize","14");desktopSet("ipaSize","9");desktopSet("zhSize","9");true');
    check("数值与模板相同时仍保持自定义", await value(a, "layoutPreset") === "custom", await value(a, "layoutPreset"));
    let was = await rendered(a);
    for (const [name, key, by] of [["行间距", "line", .1], ["英文大小", "en", 1], ["音标大小", "ipa", 1], ["释义大小", "zh", 1], ["单词间距", "gap", 1]]) {
      await a.ui("keys", { Name: name, Path: "39,39" }); await sleep(250);
      const now = await rendered(a), others = Object.keys(now).filter(k => k !== key);
      check(`自定义模式拖动${name}后预览变化`, Math.abs(now[key] - was[key] - by) < .06 && others.every(k => Math.abs(now[k] - was[k]) < .02), { was, now }); was = now;
    }
    await a.ui("keys", { Name: "整体字号", Path: "39,39" }); await sleep(250); let now = await rendered(a);
    check("自定义模式拖动整体字号后预览变化", now.en === 16.5 && now.ipa === 11 && now.zh === 11, now);
    await press(a, "恢复默认排版"); await sleep(400); now = await rendered(a);
    check("恢复默认后预览还原", now.en === 14 && now.ipa === 9 && now.zh === 9 && now.line === 2.15 && now.gap === 0, now);
    check("恢复默认排版", await value(a, "layoutPreset") === "standard" && await value(a, "marginPreset") === "20" && await value(a, "fontScale") === "100");
  });
  await step("主题和语言", async () => {
    await press(a, "深色"); await press(a, "English"); await sleep(300); const l = await a.ui();
    check("主题与语言同步到网页和原生面板", await a.js('document.documentElement.dataset.theme==="dark"&&YujieI18n.getLocale()==="en"') && button(l, "Export") && l.items.some(x => x.name === "Student grade"), l.items.map(x => x.name));
    check("英文面板没有残留中文", l.items.every(x => x.name === "中文" || !/[\u4e00-\u9fff]/.test(x.name)), l.items.filter(x => /[\u4e00-\u9fff]/.test(x.name)).map(x => x.name));
  });
  await press(a, "中文"); await a.ui("size", { W: 690, H: 780 });
  await step("窄窗口设置", async () => {
    await press(a, "设置"); const l = await a.ui("shot", { Path: resolve(out, "narrow-settings.png") });
    check("窄窗口设置占满窗口", l.items.some(x => x.type === "ComboBox") && l.web[2] === 0, l.web); await press(a, "收起设置");
    check("收起后编辑区恢复", (await a.ui()).web[2] > 0);
  });
  await a.ui("size", { W: 1890, H: 1230 });
  await step("新建确认", async () => {
    await press(a, "新建"); await sleep(300); let l = await a.ui("shot", { Path: resolve(out, "new-dialog.png") });
    check("确认框打开时原生按钮不可点", l.items.filter(x => x.type === "Button" && x.name !== "字体细节").every(x => !x.enabled), l.items.filter(x => x.enabled && x.type !== "Text").map(x => x.name));
    await a.js('$("#newArticleDialog button[autofocus]").click();true'); check("取消新建保留正文", await a.js('$("#article").value.length>100'));
    await sleep(300); await press(a, "新建"); await sleep(200); await a.js('$("#confirmNewArticle").click();true'); await sleep(300);
    check("确认新建后正文清空并进入历史", await a.js('$("#article").value===""&&JSON.stringify(readerStore).includes("fly-by-wire")'));
  });
  await a.close(); return dir;
}

async function sizes(lang) {
  const dir = folder(lang === "中文" ? "zh" : "en"), a = await start(dir);
  await a.js('$("#demoBtn").click();true'); if (lang !== "中文") { await press(a, "深色"); await press(a, "English"); }
    for (const [w, h] of [[1440, 900], [1260, 820], [1000, 760], [820, 700], [765, 700], [740, 800], [460, 520]]) await step(`窗口 ${w}`, async () => {
      const dpi = (await a.ui()).dpi / 96, l = await a.ui("size", { W: Math.round(w * dpi), H: Math.round(h * dpi), Path: resolve(out, `window-${lang === "中文" ? "zh" : "en"}-${w}.png`) });
      // 设置面板滚动后，跨过顶栏下边缘的项目有一部分被挡住，不算重叠。顶栏按钮若越过这条线，下面的数量检查会失败。
      l.items = l.items.filter(x => !(x.x >= l.web[2] - 1 && x.y < l.web[1] && x.y + x.h > l.web[1]));
      const right = l.left + l.client[0] + 16, top = l.items.filter(x => x.type === "Button" && x.y < l.web[1]), bad = [];
      for (const x of l.items) if (x.x + x.w > right) bad.push("出界 " + x.name);
      for (const x of l.items.filter(x => x.type !== "Text")) for (const y of l.items.filter(y => y.type !== "Text"))
        if (x !== y && x.x < y.x + y.w - 1 && y.x < x.x + x.w - 1 && x.y < y.y + y.h - 1 && y.y < x.y + x.h - 1 && !(x.name === y.name)) bad.push(`重叠 ${x.name} ${y.name}`);
      const panel = l.items.filter(x => x.type === "ComboBox" || x.type === "Slider");
      if (panel.some(x => x.x < l.web[2] - 1 && l.web[2] > l.web[0])) bad.push("设置面板与网页区重叠");
      check(`${lang === "中文" ? "中文" : "英文"}窗口 ${w}x${h} 无重叠出界`, !bad.length && top.length === 4, { bad, buttons: top.map(x => x.name), web: l.web });
    });
  await a.close(); return dir;
}

async function drafts(dir, a) {
  await step("旧草稿", async () => {
    await a.js(fill("Old", "MARK-OLD turtles.")); await a.js("state.editorTools.saveNow();true");
    // 模拟旧版本写入的手动标注，随后重启。
    const key = await a.js(`(()=>{const k="cijing-editor-draft-v2";const d=JSON.parse(readerStore.getItem(k));d.annotations=[{id:"n1",type:"highlight",start:0,end:8,text:"MARK-OLD"}];d.customWords="turtles=x=旧标注词";if(d.fields)d.fields.customWords=d.customWords;state.editorTools.saveNow=()=>true;window.flushDraftForClose=()=>window.ipc.postMessage("close:saved");readerStore.setItem(k,JSON.stringify(d));return k})()`);
    await sleep(900); await a.js(`(()=>{const k=${JSON.stringify(key)},d=JSON.parse(readerStore.getItem(k));d.annotations=[{id:"n1",type:"highlight",start:0,end:8,text:"MARK-OLD"}];d.customWords="turtles=x=旧标注词";readerStore.setItem(k,JSON.stringify(d));return true})()`);
    await a.close(); await sleep(400); a = await start(dir); await sleep(900);
    check("打开时空白，旧草稿进入历史，旧标注已备份", await a.js(`$("#article").value===""&&$("#title").value===""&&JSON.parse(readerStore.getItem("cijing-editor-history-v2"))[0].draft.article==="MARK-OLD turtles."&&(readerStore.getItem(${JSON.stringify(key)}+"-before-annotation-removal")||"").includes("旧标注词")&&!$("#previewCanvas").textContent.includes("旧标注词")`), { key, article: await value(a, "article"), keys: await a.js("Object.keys(readerStore.toJSON())") });
  });
  await step("立即关闭", async () => {
    // 输入后不等 700 毫秒防抖，马上向窗口投递关闭消息。
    await a.js('{const f=window.flushDraftForClose;window.flushDraftForClose=()=>{localStorage.setItem("test-at-close",$("#article").value);f()};$("#article").value="MARK-UNFLUSHED";window.__typing=setInterval(()=>{$("#article").value+=".";$("#article").dispatchEvent(new Event("input",{bubbles:true}))},100)}true');
    const code = await a.close(); await sleep(400); a = await start(dir); await a.until("state.draftReady", "草稿载入");
    const text = await a.js('JSON.parse(readerStore.getItem("cijing-editor-history-v2"))[0].draft.article'), blank = await value(a, "article") === "", typed = await a.js('localStorage.getItem("test-at-close")');
    check("输入中关闭不丢字", code === 0 && blank && typed?.length > 14 && text.startsWith(typed), { code, text, typed });
    check("关闭后不留 output", !fs.existsSync(resolve(dir, "output"))); await a.close();
  });
  return dir;
}
// 草稿按本地端口保存，所以先启动草稿测试，重启后才能拿回同一端口。
const draftDir = folder("drafts"), draftApp = await start(draftDir);
const dirs = await Promise.allSettled([drafts(draftDir, draftApp), exportsAndCleanup(), windows(), sizes("English"), sizes("中文")]);
for (const d of dirs) if (d.status === "rejected") check("测试脚本执行", false, String(d.reason?.stack || d.reason).slice(0, 500));
for (const c of children) c.kill();
await sleep(1200);
for (const d of dirs) if (d.value) console.log("运行目录保留在 " + d.value);
fs.writeFileSync(resolve(out, "results.json"), JSON.stringify(log, null, 1));
const bad = log.filter(x => !x.ok).length;
console.log(`桌面窗口 ${log.length - bad}/${log.length} 通过，用时 ${(Date.now() - started) / 1000}s`);
process.exit(bad ? 1 : 0);
