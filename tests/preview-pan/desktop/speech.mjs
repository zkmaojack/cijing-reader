// 没有录音的单词由本机 AI 语音朗读：真人录音优先、标明合成语音、两种口音分开、断网可用、进程退出。
// 用法：node tests/preview-pan/desktop/speech.mjs [--exe <exe>] [--only usual|broken|download] [--idle]
// 需要 target/claude-ui/ai-speech 中有语音模型和 onnxruntime.dll。--idle 另等约 100 秒。download 只在指定时运行，真实下载约 122 MB。全程静音。
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { launch, children } from "./app.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.."), arg = n => { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1]; };
const exe = path.resolve(root, arg("--exe") || "target/claude-ui/release/yujie-reader.exe"), ready = path.join(root, "target/claude-ui/ai-speech");
const results = [], check = (name, ok, detail) => { results.push(Boolean(ok)); console.log(ok ? "通过" : "失败", name, ok ? "" : JSON.stringify(detail)); };
const MODEL = "kokoro-v1.0-int8.onnx", LIBRARY = "onnxruntime.dll";
const prepare = (name, files) => {
  const dir = path.join(root, "target/preview-pan/desktop", `run-speech-${name}-${Date.now()}`); fs.mkdirSync(path.join(dir, "ai"), { recursive: true });
  fs.copyFileSync(exe, path.join(dir, "yj-test.exe"));
  for (const f of files) fs.linkSync(path.join(ready, f), path.join(dir, "ai", f));
  return dir;
};
const workers = dir => Number(execFileSync("powershell.exe", ["-NoProfile", "-Command", `@(Get-CimInstance Win32_Process -Filter "Name='yj-test.exe'" | ? { $_.CommandLine -like '*--speech-worker*' -and $_.ExecutablePath -like '${dir.replaceAll("/", "\\")}*' }).Count`]).toString().trim());
// 在线词典换成固定结果：schedule 只有美式录音，其余单词没有。offline 时全部失败。
const open = async (dir, words) => {
  const a = await launch(path.join(dir, "yj-test.exe"), dir);
  await a.js(`(()=>{window.offline=false;window.played=[];const real=window.fetch;window.fetch=(url,o)=>{url=String(url);
    if(!url.startsWith("https://"))return real(url,o);if(window.offline)return Promise.reject(new TypeError("offline"));
    if(url.includes("dictionaryapi.dev")&&url.endsWith("/schedule"))return Promise.resolve(new Response(JSON.stringify([{phonetics:[{text:"/x/",audio:"https://api.dictionaryapi.dev/media/pronunciations/en/schedule-us.mp3"}]}])));
    return Promise.resolve(new Response("{}",{status:404}))};
    const A=window.Audio;window.Audio=function(u){const x=new A(u);x.muted=true;const e={url:u,state:"new"};window.played.push(e);x.addEventListener("ended",()=>{e.state="ended";e.seconds=x.duration});return x}})()`);
  await a.js(`(()=>{const e=$("#article");e.value=${JSON.stringify(words)};e.dispatchEvent(new Event("input",{bubbles:true}))})()`);
  await a.until('$$("#previewCanvas .preview-base").length>2', "预览");
  return a;
};
const rows = a => a.js('[...$$("#onlinePronunciation .accent-row")].map(r=>{const b=r.querySelector("button");return b.textContent+(b.disabled?"(禁用)":"")})');
const look = async (a, word) => {
  await a.js(`(()=>{const b=[...$$("#previewCanvas .preview-base")].find(x=>x.textContent===${JSON.stringify(word)});b.dispatchEvent(new MouseEvent("click",{bubbles:true,clientX:300,clientY:300}))})()`);
  await a.until('$$("#onlinePronunciation .accent-row").length===2', "发音结果"); await sleep(500); return rows(a);
};
const press = (a, n) => a.js(`$$("#onlinePronunciation .accent-row button")[${n}].click()`);
const ended = async a => { const t = Date.now(); await a.until('played.at(-1)?.state==="ended"', "播放结束", 200); return [await a.js("played.at(-1)"), Date.now() - t]; };
const say = (word, accent) => `fetch("/api/speech",{method:"POST",body:JSON.stringify({word:"${word}",accent:"${accent}"})})`;
const TEXT = "The schedule was shapeless and qzxvbn.\nThe closest teacher helps.";

async function usual() {
  const dir = prepare("ready", [MODEL, LIBRARY]); let a = await open(dir, TEXT);
  for (const route of ["speech","speech/check","speech/download"]) {
    const r = await fetch(new URL("/api/"+route, a.url), {method:"POST", headers:{Origin:new URL(a.url).origin}, body:"{}"});
    check("缺少会话令牌时拒绝 "+route, r.status === 403);
  }
  check("打开软件不启动语音进程", workers(dir) === 0);
  let r = await look(a, "schedule");
  check("美式用真人录音，英式用合成语音并标明", r[1] === "▶ 播放" && r[0] === "▶ 合成语音", r);
  check("窗口说明合成语音的来源", (await a.js('$(".speech-note").textContent')).includes("由本机 AI 合成语音"));
  await press(a, 1); await sleep(300); check("点美式播放真人录音", (await a.js("played.at(-1).url")).includes("schedule-us.mp3"), await a.js("played"));
  await press(a, 0); await a.until('played.at(-1).url.startsWith("blob:")', "合成语音", 200); let [p] = await ended(a);
  check("英式合成语音播放完整", p.seconds > 0.4 && p.seconds < 3, p);
  check("读完后按钮恢复", (await rows(a))[0] === "▶ 合成语音", await rows(a));
  await a.cdp("Page.captureScreenshot").then(s => fs.writeFileSync(path.join(dir, "popover.png"), Buffer.from(s.data, "base64"))); console.log("截图", path.join(dir, "popover.png"));
  r = await look(a, "shapeless"); check("两种录音都没有时，都用合成语音", r.every(x => x === "▶ 合成语音"), r);
  const differ = await a.js(`(async()=>{const g=async x=>new Uint8Array(await(await x).arrayBuffer());const u=await g(${say("schedule", "uk")}),s=await g(${say("schedule", "us")});return [u.length,s.length,u.length===s.length&&u.every((x,i)=>x===s[i])]})()`);
  check("英式和美式是不同的声音", differ[0] > 10000 && differ[1] > 10000 && !differ[2], differ);
  r = await look(a, "qzxvbn"); check("拿不准读音的词不播放", r.every(x => x === "暂无录音(禁用)"), r);
  const refused = await a.js(`${say("qzxvbn", "uk")}.then(async r=>[r.status,(await r.json()).error])`); check("接口也拒绝拿不准的词", refused[0] === 500 && /可靠读音/.test(refused[1]), refused);
  await a.js("window.offline=true"); r = await look(a, "helps"); check("断网时可用合成语音", r.every(x => x === "▶ 合成语音"), r);
  const before = await a.js("played.length"); await press(a, 0); await a.until(`played.length>${before}`, "断网播放", 200); [p] = await ended(a); check("断网时能播放", p.seconds > 0.3, p);
  check("只有一个语音进程", workers(dir) === 1, workers(dir));
  check("设置面板显示语音已就绪", (await a.ui()).items.some(x => /由本机 AI 语音朗读/.test(x.name)));
  if (process.argv.includes("--idle")) { await sleep(98000); check("空闲约 90 秒后语音进程退出", workers(dir) === 0, workers(dir)); check("退出后再次朗读会重新启动", (await a.js(`${say("closest", "uk")}.then(r=>r.status)`)) === 200 && workers(dir) === 1); }
  a.child.kill("SIGKILL"); await sleep(1500); check("程序被强行结束后语音进程也退出", workers(dir) === 0, workers(dir));
  a = await open(dir, TEXT); check("重新打开后仍能朗读", (await a.js(`${say("shapeless", "uk")}.then(r=>r.status)`)) === 200); await a.close(); await sleep(500); check("正常关闭后语音进程退出", workers(dir) === 0, workers(dir));
  const kept = fs.readdirSync(path.join(dir, "data")).filter(f => /speech|wav/i.test(f)); check("不在磁盘留下查过的单词", !kept.length, kept);
}

async function broken() {
  const dir = prepare("broken", [MODEL]); fs.writeFileSync(path.join(dir, "ai", LIBRARY), "not a library");
  const a = await open(dir, TEXT); await look(a, "shapeless"); await press(a, 0); await a.until('$("#toast").classList.contains("show")', "提示", 450);
  check("组件损坏时提示并恢复按钮", (await rows(a))[0] === "▶ 合成语音" && (await a.js('$("#toast").textContent')).length > 0, [await rows(a), await a.js('$("#toast").textContent')]);
  await a.close();
}

async function download() {
  const dir = prepare("download", []), ai = path.join(dir, "ai"); let a = await open(dir, TEXT);
  const r = await look(a, "shapeless"); check("没下载时不能播放，并提供下载", r.every(x => /暂无录音/.test(x)) && /122 MB/.test(await a.js('$(".speech-note button")?.textContent||""')), r);
  check("设置面板也提供下载", (await a.ui()).items.some(x => x.name === "下载 AI 语音"));
  await a.js('$(".speech-note button").click()'); const part = path.join(ai, MODEL + ".part"), size = f => fs.existsSync(f) ? fs.statSync(f).size : 0;
  for (let n = 0; n < 900 && size(part) < 8e6; n++) await sleep(100);
  const note = await a.js('$(".speech-note").textContent'); check("下载时显示进度", /正在下载 AI 语音 \d+%/.test(note), note);
  a.child.kill("SIGKILL"); await sleep(1200); const had = size(part); check("强行退出时保留已下载的部分", had >= 8e6 && !fs.existsSync(path.join(ai, MODEL)), had);
  a = await open(dir, TEXT); await look(a, "shapeless"); const t = Date.now(); await a.js('$(".speech-note button").click()'); await sleep(1500); check("从中断处继续", size(part) >= had || fs.existsSync(path.join(ai, MODEL)), [had, size(part)]);
  await a.until('$$("#onlinePronunciation .accent-row button")[0].textContent==="▶ 合成语音"', "下载完成", 3000); console.log("继续下载用时", Math.round((Date.now() - t) / 1000), "s");
  await press(a, 0); const [p] = await ended(a); check("下载完成后不用重启就能播放", p.seconds > 0.4, p);
  check("没有残留的临时文件，许可文件已保存", !fs.readdirSync(ai).some(f => /part|bz2/.test(f)) && fs.existsSync(path.join(ai, "KOKORO-LICENSE.txt")) && fs.existsSync(path.join(ai, "SPEECH-NOTICE.txt")), fs.readdirSync(ai));
  await a.close();
}

const only = arg("--only");
try {
  if (!only || only === "usual") await usual();
  if (!only || only === "broken") await broken();
  if (only === "download") await download();
} catch (e) { check("测试中断：" + e.message, false); } finally { for (const c of children) c.kill(); }
console.log(`AI 语音 ${results.filter(Boolean).length}/${results.length}`); process.exit(results.every(Boolean) ? 0 : 1);
