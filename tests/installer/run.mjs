// 安装程序测试：安装、停止和继续下载、带入旧草稿、单窗口、运行中更新、卸载。会短暂弹出窗口并真实下载模型（约 1.5 GB）。
// 用法：node tests/installer/run.mjs [--setup <安装包>] [--drafts <旧的 *.exe.WebView2 文件夹>] [--no-download]
// 快捷方式写入测试文件夹，注册表项使用单独的名称，不影响已安装的软件。
import fs from "node:fs";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { launch } from "../preview-pan/desktop/app.mjs";
const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, "../.."), arg = n => { const i = process.argv.indexOf(n); return i < 0 ? null : process.argv[i + 1]; };
const dist = path.join(root, "target/claude-ui/dist"), setup = path.resolve(root, arg("--setup") || path.join(dist, fs.readdirSync(dist).find(f => f.endsWith("-setup.exe"))));
const work = path.join(root, "target/installer-test", String(Date.now())), app = path.join(work, "安装 测试"), data = path.join(work, "data");
fs.mkdirSync(app, { recursive: true });
const env = { ...process.env, YUJIE_SETUP_TEST: work, YUJIE_DATA_DIR: data }, script = path.join(root, "tests/preview-pan/desktop/uia.ps1"), results = [];
const check = (name, ok, detail) => { results.push(!!ok); console.log(ok ? "通过" : "失败", name, ok ? "" : JSON.stringify(detail)?.slice(0, 900) ?? ""); };
const run = promisify(execFile);
const ui = async (pid, op = "list", opt = {}) => JSON.parse((await run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-TargetPid", String(pid), "-Op", op, ...Object.entries(opt).flatMap(([k, v]) => ["-" + k, String(v)])], { encoding: "utf8", maxBuffer: 1 << 24 })).stdout.trim());
const names = async pid => (await ui(pid)).items.map(i => i.name);
const waitFor = async (pid, pattern, seconds = 20) => { let seen; for (let t = Date.now(); Date.now() - t < seconds * 1000;) { seen = await names(pid).catch(() => []); if (seen.some(n => pattern.test(n))) return seen; await sleep(300); } throw Error(`没有出现 ${pattern}：${seen}`); };
const press = (pid, Name, Path) => ui(pid, "invoke", Path ? { Name, Path } : { Name });
const registry = async () => (await run("reg.exe", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\YujieReaderTest"]).catch(() => ({ stdout: "" }))).stdout;
// 上次测试中断时可能留下记录，会让安装程序选中旧的测试文件夹。
const clear = () => run("reg.exe", ["delete", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\YujieReaderTest", "/f"]).catch(() => {});
const started = [], open = async () => { const c = spawn(setup, [], { env, stdio: "ignore" }); started.push(c); await waitFor(c.pid, /^(下一步|Next)$/); if ((await names(c.pid)).includes("Next")) await press(c.pid, "中文"); return c; };
const ended = child => child.exitCode !== null ? child.exitCode : Promise.race([new Promise(r => child.once("exit", r)), sleep(8000)]);
const uninstallers = async () => JSON.parse((await run("powershell.exe", ["-NoProfile", "-Command", "ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter \"Name='uninstall.exe'\" | ? { $_.CommandLine -like '*installer-test*' } | % { [int]$_.ProcessId })"])).stdout || "[]");
const uninstall = async deleteData => {
  spawn(path.join(app, "uninstall.exe"), [], { env, stdio: "ignore" }); let pid; for (let n = 0; n < 30 && !pid; n++) { await sleep(300); pid = (await uninstallers())[0]; }
  await waitFor(pid, /^卸载$/); await ui(pid, "shot", { Path: path.join(work, "uninstall.png") });
  if (deleteData) await press(pid, "同时删除我的文章、历史和设置（无法恢复）");
  return pid;
};
await clear();
try {
  if (arg("--drafts")) fs.cpSync(path.join(arg("--drafts"), "EBWebView/Default/Local Storage"), path.join(app, "yujie-reader-old.exe.WebView2/EBWebView/Default/Local Storage"), { recursive: true });
  fs.writeFileSync(path.join(app, "我的笔记.txt"), "x");
  const download = !process.argv.includes("--no-download");
  let c = await open(); await ui(c.pid, "shot", { Path: path.join(work, "1-folder.png") });
  await press(c.pid, "下一步"); await waitFor(c.pid, /^安装$/); await ui(c.pid, "shot", { Path: path.join(work, "2-model.png") });
  if (!download) await press(c.pid, "暂不安装，只用内置词典");
  await press(c.pid, "安装");
  if (download) {
    await waitFor(c.pid, /正在下载模型/); await sleep(9000); const seen = await names(c.pid); await ui(c.pid, "shot", { Path: path.join(work, "3-download.png") });
    check("显示下载进度", seen.some(n => /GB \/ 1\.5 GB/.test(n)), seen);
    await press(c.pid, "停止下载"); await waitFor(c.pid, /^重试$/); const part = path.join(app, "ai/Hy-MT3-1.8B-Q4_K_M.gguf.part"), had = fs.existsSync(part) ? fs.statSync(part).size : 0;
    check("可以停止下载", had > 0, had); await press(c.pid, "重试"); const t = Date.now(); await waitFor(c.pid, /^安装完成$/, 600); console.log("继续下载用时", Math.round((Date.now() - t) / 1000), "s，之前已有", Math.round(had / 1e6), "MB");
    check("模型和许可已就位", fs.statSync(path.join(app, "ai/Hy-MT3-1.8B-Q4_K_M.gguf")).size === 1348432160 && fs.existsSync(path.join(app, "ai/llama/llama-server.exe")) && fs.existsSync(path.join(app, "ai/HY-MT-LICENSE.txt")), fs.readdirSync(path.join(app, "ai")));
    check("AI 语音和许可已就位", fs.statSync(path.join(app, "ai/kokoro-v1.0-int8.onnx")).size === 114202993 && ["onnxruntime.dll", "KOKORO-LICENSE.txt", "SPEECH-NOTICE.txt"].every(f => fs.existsSync(path.join(app, "ai", f))), fs.readdirSync(path.join(app, "ai")));
  } else await waitFor(c.pid, /^安装完成$/);
  await ui(c.pid, "shot", { Path: path.join(work, "4-done.png") }); await press(c.pid, "关闭"); check("安装程序正常退出", await ended(c) === 0);
  const hash = f => createHash("sha256").update(fs.readFileSync(f)).digest("hex"), reader = path.join(app, "yujie-reader.exe");
  check("安装的程序与构建一致", hash(reader) === hash(path.join(root, "target/claude-ui/release/yujie-reader.exe")));
  const target = (await run("powershell.exe", ["-NoProfile", "-Command", `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $a=New-Object -ComObject Shell.Application; foreach($d in 'desktop','programs'){$a.Namespace('${work}\\'+$d).ParseName('语界精读.lnk').GetLink.Path}`])).stdout.trim().split(/\r?\n/);
  check("桌面和开始菜单快捷方式指向程序", target.length === 2 && target.every(t => t.toLowerCase() === reader.toLowerCase()), target);
  const reg = await registry(); check("出现在已安装的应用中", reg.split(/\s+/).includes(fs.readFileSync(path.join(root, "installer/Cargo.toml"), "utf8").match(/^version = "(.+)"/m)[1]) && /uninstall\.exe/.test(reg), reg);

  let a = await launch(reader, app, [], { YUJIE_DATA_DIR: data }); await sleep(800);
  const history = 'JSON.parse(localStorage["cijing-editor-history-v2"]||"[]")[0]?.draft.article', length = await a.js(history + ".length||0"); check("打开时空白", (await a.js('$("#article").value')) === ""); if (arg("--drafts")) check("首次打开把旧草稿带入历史", length > 0, length); console.log("旧文章长度", length);
  check("草稿存到固定位置，程序旁不新建文件夹", fs.existsSync(path.join(data, "WebView2/EBWebView/Default/Local Storage")) && !fs.existsSync(reader + ".WebView2"));
  await a.js('(()=>{const e=$("#article");e.value="The bank of the river was covered in grass. MARK";e.dispatchEvent(new Event("input",{bubbles:true}));$("#grade").value="P1";$("#grade").dispatchEvent(new Event("change",{bubbles:true}));})()');
  if (download) { await a.until('contextStatus?.state==="ready"&&!contextShown', "模型处理", 300); for (let n = 0; n < 60 && !fs.existsSync(path.join(data, "glosses-hy-mt3.tsv")); n++) await sleep(500); await sleep(600); const g = await a.js('[...$$("#previewCanvas .preview-token")].find(t=>t.querySelector(".preview-base").textContent==="bank").querySelector(".preview-zh").textContent.trim()'); check("中文和空格路径下模型可用", /岸/.test(g) && fs.existsSync(path.join(data, "glosses-hy-mt3.tsv")), g); }
  const second = spawn(reader, [], { cwd: app, env, stdio: "ignore" }); started.push(second); check("再次打开时只保留一个窗口", await ended(second) === 0 && a.child.exitCode === null);
  c = await open(); await press(c.pid, "下一步"); await waitFor(c.pid, /^安装$/); if (!download) await press(c.pid, "暂不安装，只用内置词典"); await press(c.pid, "安装"); const busy = await waitFor(c.pid, /正在运行/); check("程序运行时更新会提示先关闭", busy.includes("重试"), busy); await ui(c.pid, "shot", { Path: path.join(work, "5-in-use.png") });
  let pid = await uninstall(false); await press(pid, "卸载"); await waitFor(pid, /正在运行/); check("程序运行时不会卸载", fs.existsSync(reader) && fs.existsSync(path.join(app, "THIRD_PARTY_NOTICES.md"))); await press(pid, "取消");
  await a.close(); await sleep(500); await press(c.pid, "重试"); await waitFor(c.pid, /^安装完成$/, 30); check("关闭后重试，更新成功且不重新下载", !fs.readdirSync(app).some(f => f.endsWith(".new")), fs.readdirSync(app)); await press(c.pid, "关闭"); await ended(c);
  a = await launch(reader, app, [], { YUJIE_DATA_DIR: data }); await sleep(800); check("更新后草稿还在", (await a.js(history)).endsWith("MARK")); await a.close(); await sleep(500);
  pid = await uninstall(false); await press(pid, "卸载"); const done = await waitFor(pid, /^语界精读已卸载$/); check("卸载说明文章仍保留", done.some(n => /仍保存在这台电脑/.test(n)), done); await press(pid, "关闭");
  const left = fs.readdirSync(app).sort(); check("卸载只删除自己的文件", left.includes("我的笔记.txt") && left.every(f => f === "我的笔记.txt" || f.endsWith(".WebView2")), left);
  check("快捷方式和应用记录已删除", !fs.readdirSync(path.join(work, "desktop")).length && !fs.readdirSync(path.join(work, "programs")).length && !(await registry())); check("默认保留文章", fs.existsSync(path.join(data, "WebView2")));
  c = await open(); await press(c.pid, "下一步"); await waitFor(c.pid, /^安装$/); await press(c.pid, "暂不安装，只用内置词典"); await press(c.pid, "安装"); await waitFor(c.pid, /^安装完成$/); await press(c.pid, "关闭"); await ended(c); check("可以不装模型", !fs.existsSync(path.join(app, "ai")));
  pid = await uninstall(true); await press(pid, "卸载"); await waitFor(pid, /^语界精读已卸载$/); check("勾选后才删除文章", !fs.existsSync(data)); await press(pid, "关闭");
} catch (e) { check("步骤出错", false, String(e.stderr || e.stack)); }
finally { for (const c of started) if (c.exitCode === null) c.kill(); for (const p of await uninstallers()) process.kill(p); await clear(); }
console.log("截图保留在", work); console.log(`安装程序 ${results.filter(Boolean).length}/${results.length} 通过`); process.exit(results.every(Boolean) ? 0 : 1);
