// 用法：node tests/preview-pan/run.mjs [--label before] [--inject-css file] [--exe file]
// 有失败项时退出码为 1。产物写入 target/preview-pan/<label>/。
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { title, article } from "./fixture.mjs";

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, "../..");
const arg = (name, fallback) => { const i = process.argv.indexOf("--" + name); return i < 0 ? fallback : process.argv[i + 1]; };
const label = arg("label", "current");
const injected = arg("inject-css") ? fs.readFileSync(arg("inject-css"), "utf8") : "";
const exe = resolve(arg("exe", resolve(root, "target/claude-ui/release/yujie-reader.exe")));
const edgePath = process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const out = resolve(root, "target/preview-pan", label);
const work = resolve(out, "run-" + Date.now());
fs.mkdirSync(work, { recursive: true });
// 单独复制程序，导出目录不会与用户正在使用的实例混在一起。
const appPath = resolve(work, "preview-pan-app.exe");
fs.copyFileSync(exe, appPath);

const VIEWS = [
  { name: "normal", w: 1440, h: 940 }, { name: "focus", w: 1440, h: 940, focus: true },
  { name: "focus-dpr1.5", w: 1280, h: 800, focus: true, dpr: 1.5 },
  { name: "narrow", w: 480, h: 800 }, { name: "narrow-focus", w: 480, h: 800, focus: true },
];
const ZOOMS = [95, 100, 145, 150, 200, "fit"];
const results = { label, startedAt: new Date().toISOString(), cases: [], checks: [], observations: [], assets: {} };
const check = (view, name, ok, detail) => results.checks.push({ view, name, ok: !!ok, detail });

let app, edge, ws;
const pending = new Map(); let nextId = 0;
const send = (method, params = {}, sessionId) => new Promise((ok, fail) => {
  const id = ++nextId;
  const timer = setTimeout(() => { pending.delete(id); fail(Error("超时 " + method)); }, 30000);
  pending.set(id, { ok, fail, timer });
  ws.send(JSON.stringify({ id, method, params, sessionId }));
});

async function runView(view, url) {
  const { browserContextId } = await send("Target.createBrowserContext");
  const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const cdp = (m, p) => send(m, p, sessionId);
  const js = async expression => {
    const r = await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw Error(view.name + ": " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  };
  const until = async (expr, what) => {
    for (let i = 0; i < 150; i++) { if (await js(expr)) return; await sleep(100); }
    throw Error(view.name + ": 等待超时 " + what);
  };
  await cdp("Page.enable");
  await cdp("Emulation.setFocusEmulationEnabled", { enabled: true });
  const size = (w, h) => cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: view.dpr || 1, mobile: false });
  await size(view.w, view.h);
  await cdp("Page.addScriptToEvaluateOnNewDocument", { source: 'window.addEventListener("reader-storage-ready",()=>readerStore.setItem("yujie-tour-done-v1","1"))' });
  await cdp("Page.navigate", { url });
  await until('document.readyState==="complete" && typeof state!=="undefined" && !!state.editorTools && $("#grade").options.length>0', "启动");
  await js(fs.readFileSync(resolve(here, "probe.js"), "utf8"));
  if (injected) {
    // 页面 CSP 会拦截 <style>，可构造样式表不受影响。读回规则数，避免注入失败却当成已验证。
    const rules = await js(`{const s=new CSSStyleSheet();s.replaceSync(${JSON.stringify(injected)});document.adoptedStyleSheets=[s];s.cssRules.length}`);
    if (!rules) throw Error("候选样式没有生效");
  }
  await js(`{for (const [id,v] of ${JSON.stringify([["#title", title], ["#article", article]])}) {
    $(id).value=v; $(id).dispatchEvent(new Event("input")); } true}`);
  await sleep(500); // 超过预览的 320 毫秒防抖
  await until('state.previewState==="ready" && !state.previewBusy && $$(".sheet-frame").length>1 && !!$(".preview-zh")', "预览");
  await js("document.fonts.ready.then(()=>true)");
  if (view.focus) await js("togglePreviewFocus(true);true");
  const settle = async () => { await sleep(120); await js("__pan.frame().then(()=>true)"); };
  const top = () => js('$("#previewCanvas").scrollTop=0;$("#previewCanvas").scrollIntoView({block:"center"});true');
  const shot = async name => fs.writeFileSync(resolve(out, name + ".png"), Buffer.from((await cdp("Page.captureScreenshot", { format: "png" })).data, "base64"));

  for (const orientation of ["portrait", "landscape"]) {
    await js(`$("#orientation").value="${orientation}";$("#orientation").dispatchEvent(new Event("change"));true`);
    await settle();
    let baseline, basePayload, pdfBase;
    for (const zoom of [100, ...ZOOMS.filter(z => z !== 100)]) {
      await js(zoom === "fit" ? "fitPreviewWidth();true" : `setPreviewZoom(${zoom});true`);
      await settle(); await top();
      const signature = await js("__pan.signature()"), payload = await js("__pan.payload()");
      if (zoom === 100) { baseline = signature; basePayload = payload; }
      else check(view.name, `${orientation} ${zoom} 换行分页与 100% 一致`, signature === baseline && payload === basePayload);
      for (const side of ["left", "right"]) {
        await js(`__pan.slider("${side}").then(()=>true)`);
        const m = await js(`__pan.measure("${side}")`);
        results.cases.push({ view: view.name, orientation, zoom, ...m });
        if (zoom === 145 && orientation === "portrait") await shot(`${view.name}-145-${side}`);
      }
      if (zoom === 145) {
        await js("reflowPreview();true"); await settle();
        check(view.name, `${orientation} 145 下重新排版仍一致`, await js("__pan.signature()") === baseline);
      }
      if (view.name === "normal" && [100, 145, 200].includes(zoom)) {
        const pdf = Buffer.from((await cdp("Page.printToPDF", { preferCSSPageSize: true, printBackground: true })).data, "base64").toString("latin1");
        const info = { pages: pdf.match(/\/Type\s*\/Page\b/g)?.length, box: pdf.match(/MediaBox[^\n]+/)?.[0],
          hash: createHash("sha256").update(pdf.replace(/\/(CreationDate|ModDate) ?\([^)]*\)/g, "").replace(/\/ID ?\[[^\]]*\]/g, "")).digest("hex").slice(0, 16) };
        if (zoom === 100) { pdfBase = info; check(view.name, `${orientation} 打印页数等于预览页数`, info.pages === await js('$$(".sheet-frame").length'), info); }
        else check(view.name, `${orientation} ${zoom} 打印与 100% 一致`, JSON.stringify(info) === JSON.stringify(pdfBase), info);
      }
    }
  }

  // 交互：真实鼠标与滚轮输入，A4 纵向 145%。
  await js('$("#orientation").value="portrait";$("#orientation").dispatchEvent(new Event("change"));setPreviewZoom(145);true');
  await settle(); await top();
  const verdict = async (name, side) => {
    await settle();
    const m = await js(`__pan.measure("${side}")`);
    const reached = side === "right" ? m.scrollLeft >= m.limit - 1 : m.scrollLeft <= 1;
    check(view.name, `${name}：能到${side === "right" ? "右" : "左"}端`, reached, { scrollLeft: m.scrollLeft, limit: m.limit });
    check(view.name, `${name}：${side === "right" ? "右" : "左"}端文字完整`, !m.errors.length, { errors: m.errors, worst: m.worst, sample: m.sample });
  };
  const mouse = (type, x, y, extra = {}) => cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, ...extra });
  const box = sel => js(`(()=>{const r=$("${sel}").getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()`);
  const drag = async (x1, y1, x2, y2) => {
    await mouse("mousePressed", x1, y1, { buttons: 1 });
    for (let i = 1; i <= 6; i++) await mouse("mouseMoved", x1 + (x2 - x1) * i / 6, y1 + (y2 - y1) * i / 6, { buttons: 1 });
    await mouse("mouseReleased", x2, y2);
  };
  // 窄窗口下画布可能远高于屏幕，取屏幕内且位于纸张上的点。
  const paperY = () => js(`(()=>{const c=$("#previewCanvas").getBoundingClientRect(),x=c.x+c.width/2;
    const a=Math.max(0,c.y),b=Math.min(innerHeight,c.bottom);
    for(let d=0;d<(b-a)/2;d+=10)for(const y of [(a+b)/2-d,(a+b)/2+d])
      if([.2,.5,.8].every(k=>document.elementFromPoint(c.x+c.width*k,y)?.closest(".sheet-frame")))return y;
    throw Error("屏幕内没有纸张")})()`);
  const inView = sel => js(`$("${sel}").scrollIntoView({block:"center"});true`);

  for (const [side, sel] of [["right", "#panRight"], ["left", "#panLeft"]]) {
    await inView(sel);
    for (let i = 0; i < 60 && !await js(`$("${sel}").disabled`); i++) {
      const b = await box(sel);
      await mouse("mousePressed", b.x + b.w / 2, b.y + b.h / 2, { buttons: 1 });
      await mouse("mouseReleased", b.x + b.w / 2, b.y + b.h / 2);
      await js("__pan.frame().then(()=>true)");
    }
    await top(); await verdict("箭头", side);
  }
  await inView("#panSlider");
  for (const side of ["right", "left"]) {
    const b = await box("#panSlider"), y = b.y + b.h / 2, thumb = b.w * 0.18 / 2;
    const [from, to] = side === "right" ? [b.x + thumb, b.x + b.w + 5] : [b.x + b.w - thumb, b.x - 5];
    await drag(from, y, to, y);
    await top(); await verdict("拖动滑块", side); await inView("#panSlider");
  }
  await top();
  for (const side of ["right", "left"]) {
    for (let i = 0; i < 12; i++) {
      const b = await box("#previewCanvas"), y = await paperY(), a = b.x + b.w * 0.2, z = b.x + b.w * 0.8;
      await (side === "right" ? drag(z, y, a, y) : drag(a, y, z, y));
    }
    await verdict("拖动纸张", side);
  }
  for (const side of ["right", "left"]) {
    const b = await box("#previewCanvas"), y = await paperY();
    for (let i = 0; i < 12; i++) await mouse("mouseWheel", b.x + b.w / 2, y, { button: "none", modifiers: 8, deltaX: 0, deltaY: side === "right" ? 200 : -200 });
    await sleep(300); await verdict("Shift+滚轮", side);
  }
  // 只记录，不计入通过与否：滑动栏是否在屏幕内，跳页是否有效。
  results.observations.push({ view: view.name, ...await js(`(async()=>{
    const c=$("#previewCanvas"),s=$("#panSlider"),j=$("#jumpPage"); window.scrollTo(0,0); c.scrollTop=0; c.scrollIntoView({block:"start"});
    await __pan.frame(); const o={canvasHeight:Math.round(c.clientHeight),viewport:innerHeight,sliderTop:Math.round(s.getBoundingClientRect().top)};
    o.sliderOnScreen=o.sliderTop<innerHeight; const before=$$(".sheet-frame")[2].getBoundingClientRect().top;
    j.value=3; j.dispatchEvent(new Event("change")); await __pan.frame();
    o.page3TopBefore=Math.round(before); o.page3TopAfter=Math.round($$(".sheet-frame")[2].getBoundingClientRect().top); return o})()`) });
  await top();
  // 停在右端时切换全屏、改变窗口，仍应处于右端且文字完整。
  await js('__pan.slider("right").then(()=>true)');
  await js(`togglePreviewFocus(${!view.focus});true`); await settle(); await top(); await verdict("切换全屏", "right");
  await js(`togglePreviewFocus(${!!view.focus});true`); await settle(); await top(); await verdict("切回原视图", "right");
  await size(view.w === 480 ? 700 : 1100, view.h); await sleep(200); await top(); await verdict("调整窗口", "right");
  await size(view.w, view.h); await sleep(200); await top(); await verdict("恢复窗口", "right");
  await send("Target.closeTarget", { targetId });
}

const started = Date.now();
try {
  app = spawn(appPath, ["--no-open"], { cwd: work, windowsHide: true, env: { ...process.env, YUJIE_DATA_DIR: resolve(work, "data") } });
  const url = await Promise.race([
    new Promise(r => { let s = ""; app.stdout.on("data", d => { s += d; const m = s.match(/http:\/\/\S+\/#\w+/); if (m) r(m[0]); }); }),
    sleep(15000).then(() => { throw Error("本地服务未输出地址"); }),
  ]);
  for (const file of ["app.js", "styles.css", "pagination.js"]) {
    const served = Buffer.from(await (await fetch(new URL(file, url))).arrayBuffer());
    results.assets[file] = { sha256: createHash("sha256").update(served).digest("hex").slice(0, 16),
      matchesSource: served.equals(fs.readFileSync(resolve(root, "assets/web", file))) };
  }
  const profile = resolve(work, "edge-profile");
  edge = spawn(edgePath, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run",
    "--disable-background-networking", "--disable-sync", "about:blank"], { windowsHide: true, stdio: "ignore" });
  const portFile = resolve(profile, "DevToolsActivePort");
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
  await sleep(200);
  const [port, path] = fs.readFileSync(portFile, "utf8").trim().split("\n");
  ws = new WebSocket(`ws://127.0.0.1:${port}${path.trim()}`);
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = fail; });
  ws.onmessage = e => {
    const d = JSON.parse(e.data), p = pending.get(d.id);
    if (!p) return;
    pending.delete(d.id); clearTimeout(p.timer);
    d.error ? p.fail(Error(d.error.message)) : p.ok(d.result);
  };
  results.browser = (await send("Browser.getVersion")).product;
  const settled = await Promise.allSettled(VIEWS.map(v => runView(v, url)));
  settled.forEach((r, i) => { if (r.status === "rejected") check(VIEWS[i].name, "测试脚本执行", false, String(r.reason?.stack || r.reason)); });
} finally {
  if (ws?.readyState === 1) { await send("Browser.close").catch(() => {}); ws.close(); }
  edge?.kill(); app?.kill();
  // 只删除本次运行自己创建的目录（程序副本与临时浏览器配置）。
  await sleep(500);
  try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }
  catch (e) { console.log("临时目录未清理：" + work, e.code); }
}
results.seconds = (Date.now() - started) / 1000;
fs.writeFileSync(resolve(out, "results.json"), JSON.stringify(results, null, 1));
const badCases = results.cases.filter(c => c.errors.length), badChecks = results.checks.filter(c => !c.ok);
console.log(`[${label}] ${results.browser} ${results.seconds}s`, JSON.stringify(results.assets));
console.log(`边界 ${results.cases.length - badCases.length}/${results.cases.length} 通过，交互与一致性 ${results.checks.length - badChecks.length}/${results.checks.length} 通过`);
for (const c of badCases) console.log("失败", c.view, c.orientation, c.zoom, c.side, c.errors.join(","), "偏移", c.offset, "裁切", c.cutRight, "文字", c.clippedRuns + "/" + c.totalRuns);
for (const c of badChecks) console.log("失败", c.view, c.name, JSON.stringify(c.detail)?.slice(0, 400));
for (const o of results.observations) console.log("观察", JSON.stringify(o));
console.log("正文超出页边距的文字段", Math.max(0, ...results.cases.map(c => c.contentOverflow)));
process.exitCode = badCases.length || badChecks.length ? 1 : 0;
