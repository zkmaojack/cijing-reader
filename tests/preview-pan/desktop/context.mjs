// 结合文章选释义：开关、进度、导出、缓存、内存不足、关闭后不残留进程，以及真实下载和断点续传。
// 用法：node tests/preview-pan/desktop/context.mjs [--exe <exe>] [--download]。需要 target/local-ai/ai 里已有模型；--download 会下载约 1.4 GB。
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { launch, children } from "./app.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.."), arg = n => { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1]; };
const exe = path.resolve(root, arg("--exe") || "target/claude-ui/release/yujie-reader.exe"), ready = path.join(root, "target/local-ai/ai");
const results = [], check = (name, ok, detail) => { results.push(ok); console.log(ok ? "通过" : "失败", name, ok ? "" : JSON.stringify(detail)); };
const text = "The bank of the river was covered in grass.\nThey had to address the problem before winter.\nHe sat on the bank and fished.";
const servers = dir => Number(execFileSync("powershell.exe", ["-NoProfile", "-Command", `@(Get-Process llama-server -EA SilentlyContinue | ? { $_.Path -like '${dir.replaceAll("/", "\\")}*' }).Count`]).toString().trim());
const prepare = (name, withModel) => {
  const dir = path.join(root, "target/preview-pan/desktop", `run-context-${name}-${Date.now()}`); fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(exe, path.join(dir, "yj-test.exe"));
  if (withModel) { fs.mkdirSync(path.join(dir, "ai")); for (const f of fs.readdirSync(ready).filter(f => f.endsWith(".gguf"))) fs.linkSync(path.join(ready, f), path.join(dir, "ai", f)); fs.cpSync(path.join(ready, "llama"), path.join(dir, "ai/llama"), { recursive: true }); }
  return dir;
};
const type = (a, value) => a.js(`(()=>{const e=$("#article");e.value=${JSON.stringify(value)};e.dispatchEvent(new Event("input",{bubbles:true}));$("#grade").value="P1";$("#grade").dispatchEvent(new Event("change",{bubbles:true}));})()`);
const gloss = (a, word, n = 0) => a.js(`[...$$("#previewCanvas .preview-token")].filter(t=>t.querySelector(".preview-base").textContent==="${word}")[${n}]?.querySelector(".preview-zh")?.textContent.trim()`);
const texts = async a => (await a.ui()).items.map(x => x.name);

async function installed() {
  const dir = prepare("ready", true); let a = await launch(path.join(dir, "yj-test.exe"), dir);
  await type(a, text); await a.until('$$("#previewCanvas .preview-token").length>5'); const t0 = Date.now();
  await a.until('contextStatus?.state==="working"', "开始处理", 300);
  check("处理时原生面板显示进度", (await texts(a)).some(x => /还剩 \d+ 个词|由本机模型/.test(x)), await texts(a));
  await a.until('contextStatus?.state==="ready"&&!contextShown', "处理完成", 300); await sleep(500);
  console.log("短文用时", Date.now() - t0, "ms");
  const g = [await gloss(a, "bank"), await gloss(a, "address"), await gloss(a, "sat"), await gloss(a, "bank", 1)];
  check("预览自动换成句中的意思", /岸/.test(g[0]) && /处理|解决/.test(g[1]) && /坐/.test(g[2]) && /岸/.test(g[3]), g);
  await a.js('(()=>{const b=[...$$("#previewCanvas .preview-base")].find(x=>x.textContent==="bank");b.dispatchEvent(new MouseEvent("click",{bubbles:true,clientX:300,clientY:300}))})()');
  await a.until('$("#dictionaryDefinition").textContent.includes("银行")');
  const pop = await a.js('$("#dictionaryContext").textContent+"|"+$("#dictionaryDefinition").textContent'); check("查词显示文中意思和全部义项", /文中：.*岸/.test(pop) && pop.includes("堤"), pop);
  for (const format of ["docx", "pdf"]) { const r = JSON.parse(await a.js(`fetch("/api/generate-${format}",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(requestPayload($("#article").value.trim()))}).then(r=>r.text())`)); check(`${format} 使用同一份释义`, r.ok && r.contextPending === 0, r); }
  await a.ui("invoke", { Name: "结合文章选释义" }).catch(() => a.ui("keys", { Name: "结合文章选释义", Path: "32" })); await a.until('!$("#contextGloss").checked'); await sleep(1200);
  check("关闭开关后只用本地词典", (await a.js('$("#contextNote").textContent')) === "只使用本地词典。" && (await gloss(a, "address")) === "解决", [await gloss(a, "address")]);
  check("运行中只有一个模型进程", servers(dir) === 1, servers(dir));
  await a.close(); await sleep(400); check("关闭后模型进程已退出", servers(dir) === 0, servers(dir));
  a = await launch(path.join(dir, "yj-test.exe"), dir); await type(a, text); await a.until('state.previewState==="ready"'); check("记住开关状态", !(await a.js('$("#contextGloss").checked')));
  await a.js('desktopSet("contextGloss","true")'); await sleep(1500); check("重新打开直接用已保存的结果", /岸/.test(await gloss(a, "bank")) && servers(dir) === 0, [await gloss(a, "bank"), servers(dir)]);
  await type(a, "The dog began to bark at the stranger."); await a.until('contextStatus?.state==="working"||contextStatus?.state==="ready"&&!contextShown', "再次启动", 300);
  for (let n = 0; n < 50 && !servers(dir); n++) await sleep(100);
  a.child.kill("SIGKILL"); await sleep(1500); check("程序被强行结束后模型进程也退出", servers(dir) === 0, servers(dir));
}
async function lowMemory() {
  const dir = prepare("memory", true), a = await launch(path.join(dir, "yj-test.exe"), dir, [], { YUJIE_AI_MIN_FREE_MB: "9999999" });
  await type(a, text); await a.until('contextStatus?.state==="low-memory"', "内存不足提示", 100); await sleep(300);
  check("内存不足时用本地词典并提示", /内存不足/.test(await a.js('$("#contextNote").textContent')) && /岸/.test(await gloss(a, "bank")) && servers(dir) === 0, await gloss(a, "bank")); await a.close();
}
async function download() {
  const dir = prepare("download", false); let a = await launch(path.join(dir, "yj-test.exe"), dir); await type(a, text); await sleep(900);
  check("没有模型时显示下载按钮，释义仍可用", (await texts(a)).includes("下载模型") && /岸/.test(await gloss(a, "bank")), await texts(a));
  if (!process.argv.includes("--download")) return a.close();
  const t0 = Date.now(); await a.ui("invoke", { Name: "下载模型" }); await a.until('contextStatus?.state==="downloading"&&contextStatus.percent>=5', "下载进度", 1500);
  check("面板显示下载进度", (await texts(a)).some(x => /正在下载模型 \d+%/.test(x)), await texts(a));
  await a.close(); await sleep(500); const part = path.join(dir, "ai/Hy-MT3-1.8B-Q4_K_M.gguf.part"), had = fs.statSync(part).size; await sleep(700); check("关闭程序会停止下载", fs.statSync(part).size === had, had);
  a = await launch(path.join(dir, "yj-test.exe"), dir); await a.until('!$("#contextDownload").hidden'); await type(a, text); await a.js('$("#contextDownload").click()'); await sleep(1500); check("继续下载而不是重新开始", fs.statSync(part).size >= had, had);
  await a.until('contextStatus?.state!=="downloading"', "下载完成", 2400); console.log("下载结果", await a.js("JSON.stringify(contextStatus)"), Math.round((Date.now() - t0) / 1000), "s");
  await a.until('contextStatus?.state==="ready"&&!contextShown&&!state.previewBusy', "下载后自动处理", 400); await sleep(1000);
  check("下载后自动更新释义", /处理|解决/.test(await gloss(a, "address")) && fs.existsSync(path.join(dir, "data/glosses-hy-mt3.tsv")), await gloss(a, "address")); check("附带模型许可", fs.existsSync(path.join(dir, "ai/HY-MT-LICENSE.txt"))); await a.close();
}
try { for (const r of await Promise.allSettled([installed(), lowMemory(), download()])) if (r.status === "rejected") check("步骤出错", false, String(r.reason.stderr || r.reason.stack).slice(0, 600)); }
finally { for (const c of children) c.kill(); }
console.log(`结合文章选释义 ${results.filter(Boolean).length}/${results.length} 通过`); process.exitCode = results.every(Boolean) ? 0 : 1;
