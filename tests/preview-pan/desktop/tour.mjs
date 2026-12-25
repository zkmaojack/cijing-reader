// 首次打开的操作引导和空白启动。会短暂弹出测试窗口，截图写入 target/preview-pan/desktop/tour-*。
// 用法：node tests/preview-pan/desktop/tour.mjs [--exe <exe>]
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { launch, children } from "./app.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const at = process.argv.indexOf("--exe");
const exe = path.resolve(root, at < 0 ? "target/claude-ui/release/yujie-reader.exe" : process.argv[at + 1]);
const out = path.join(root, "target/preview-pan/desktop");
const STEPS = 15;
const results = [];
const check = (name, ok, detail) => {
  results.push(!!ok);
  console.log(ok ? "通过" : "失败", name, ok ? "" : JSON.stringify(detail)?.slice(0, 600) ?? "");
};
const prepare = name => {
  const dir = path.join(out, `tour-${name}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(exe, path.join(dir, "yj-test.exe"));
  return dir;
};
const start = dir => launch(path.join(dir, "yj-test.exe"), dir, [], { TOUR: "1" });
const next = async a => {
  const was = await a.js('$("#tourCount").textContent');
  await a.js('$("#tourNext").click();true');
  await a.until(`$("#tourCount").textContent!==${JSON.stringify(was)}||!$("#tour").open`, "下一步");
};
const stored = a => a.js("JSON.stringify(localStorage)");
const article = a => a.js('$("#article").value');

async function newUser() {
  const dir = prepare("new");
  let a = await start(dir);
  await a.until('$("#tour").open', "引导打开");
  check("第一次打开显示引导，编辑区空白", (await article(a)) === "" && (await a.js('$("#title").value')) === "");
  const steps = [];
  for (let n = 1; n <= STEPS; n++) {
    if (n > 1) await next(a);
    if (n === 5) await a.until('state.previewState==="ready"&&!state.previewBusy&&$$("#previewCanvas .preview-zh").length>5', "示例预览", 200);
    await sleep(350);
    steps.push(await a.js(`(()=>{const c=$("#tourCard").getBoundingClientRect(),r=$("#tourRing");return {count:$("#tourCount").textContent,native:state.tour,ring:!r.classList.contains("none"),inside:c.left>=0&&c.top>=0&&c.right<=innerWidth&&c.bottom<=innerHeight}})()`));
    await a.ui("shot", { Path: path.join(dir, String(n).padStart(2, "0") + ".png") });
    if (n === 11) await a.js('desktopSet("lineHeight","2.6");true');
  }
  check("15 步都能到达，卡片在窗口内", steps.every((s, n) => s.count === `${n + 1} / ${STEPS}` && s.inside), steps);
  check("网页内的步骤都标出了位置", steps.slice(1, 12).every(s => s.ring), steps);
  check("设置和操作栏步骤通知原生界面", steps.map(s => s.native).filter(Boolean).join() === "reading,layout,paper,app,history,actions", steps.map(s => s.native));
  check("引导期间没有保存示例文章", !(await stored(a)).includes("777-300ER"));
  await next(a);
  await a.until('!$("#tour").open', "引导结束");
  await sleep(1100);
  check("引导结束后恢复空白，保留引导中调整的设置", (await article(a)) === "" && (await a.js('$("#lineHeight").value')) === "2.6" && (await a.js('!!$(".preview-empty-state")')) && !(await stored(a)).includes("777-300ER"), await stored(a));
  await a.ui("shot", { Path: path.join(dir, "16.png") });

  await a.js('$("#article").value="MY-OWN article about turtles.";$("#title").value="Mine";$("#article").dispatchEvent(new Event("input",{bubbles:true}));true');
  await sleep(900);
  await a.ui("invoke", { Name: "引导" });
  await a.until('$("#tour").open', "重新打开引导");
  await next(a);
  check("重新观看时显示示例文章", (await article(a)).includes("777-300ER"));
  await a.js('$("#tourSkip").click();true');
  await sleep(900);
  check("跳过后还原自己的文章", (await article(a)) === "MY-OWN article about turtles." && (await a.js('$("#title").value')) === "Mine", await article(a));
  await a.ui("invoke", { Name: "引导" });
  await a.until('$("#tour").open', "再次打开引导");
  await next(a);
  check("引导中关闭窗口正常退出", (await a.close()) === 0);
  await sleep(500);

  a = await start(dir);
  await sleep(900);
  const all = await stored(a);
  check("再次打开：空白，不自动引导，自己的文章在历史里", (await article(a)) === "" && !(await a.js('$("#tour").open')) && all.includes("MY-OWN") && !all.includes("777-300ER"), all);
  check("提示上次的文章在历史中", /历史/.test(await a.js('$("#draftStatus").textContent')), await a.js('$("#draftStatus").textContent'));
  await a.js('$("[data-editor-action=history]").click();$("#historyList .button").click();true');
  check("可以从历史恢复", (await article(a)).startsWith("MY-OWN"));
  await a.close();
}

async function smallEnglish() {
  const dir = prepare("small"), a = await start(dir);
  await a.until('$("#tour").open', "引导打开");
  await a.js('YujieI18n.setLocale("en");true');
  const dpi = (await a.ui()).dpi / 96;
  await a.ui("size", { W: Math.round(500 * dpi), H: Math.round(560 * dpi) });
  const bad = [];
  for (let n = 1; n <= STEPS; n++) {
    if (n > 1) await next(a);
    await sleep(500);
    const s = await a.js(`(()=>{const c=$("#tourCard").getBoundingClientRect();return {text:$("#tourText").textContent,ok:c.left>=0&&c.top>=0&&c.right<=innerWidth+1&&c.bottom<=innerHeight+1}})()`);
    if (!s.ok || /[一-龥]/.test(s.text)) bad.push([n, s]);
    await a.ui("shot", { Path: path.join(dir, String(n).padStart(2, "0") + ".png") });
  }
  check("英文小窗口每一步都完整显示", !bad.length, bad);
  await a.js('$("#tour").close();true');
  await a.close();
}

try {
  for (const r of await Promise.allSettled([newUser(), smallEnglish()]))
    if (r.status === "rejected") check("步骤出错", false, String(r.reason.stderr || r.reason.stack));
} finally {
  for (const c of children) c.kill();
}
console.log(`引导 ${results.filter(Boolean).length}/${results.length} 通过`);
process.exitCode = results.every(Boolean) ? 0 : 1;
