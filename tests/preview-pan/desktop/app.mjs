// 启动程序副本并连接它的 WebView2。副本使用自己的数据目录，不影响用户正在使用的实例。
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import net from "node:net";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
const script = resolve(dirname(fileURLToPath(import.meta.url)), "uia.ps1");
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
export const children = new Set();
// 首次启动会打开操作引导。除非 env.TOUR 有值，否则先关掉它。
export async function launch(exe, cwd, args = [], env = {}) {
  const port = await freePort(), t0 = Date.now();
  const child = spawn(exe, args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, YUJIE_DATA_DIR: resolve(cwd, "data"), ...env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` } });
  children.add(child); child.on("exit", () => children.delete(child));
  const app = { child, port, err: "" }; child.stderr.on("data", d => app.err += d);
  let tab;
  for (let n = 0; n < 100 && !tab; n++) { await sleep(150); tab = await fetch(`http://127.0.0.1:${port}/json`).then(r => r.json()).then(t => t.find(x => x.url.startsWith("http://127.0.0.1"))).catch(() => null); }
  if (!tab) throw Error("WebView2 未启动 " + app.err);
  const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  let id = 0; const wait = new Map();
  ws.onmessage = e => { const d = JSON.parse(e.data); if (wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id); } };
  app.cdp = (method, params = {}) => new Promise((ok, no) => { const n = ++id; const t = setTimeout(() => no(Error("超时 " + method)), 25000); wait.set(n, d => { clearTimeout(t); d.error ? no(Error(d.error.message)) : ok(d.result); }); ws.send(JSON.stringify({ id: n, method, params })); });
  app.js = async expression => { const r = await app.cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  app.until = async (expr, what = expr, tries = 100) => { for (let n = 0; n < tries; n++) { if (await app.js(expr)) return true; await sleep(100); } throw Error("等待超时：" + what); };
  if (env.EXPECT_STORAGE_ERROR) {
    await app.until('/文章库无法读取|Could not open or migrate/.test(document.querySelector("dialog[open]")?.textContent)', "存储错误提示");
  } else {
    await app.until('typeof state!=="undefined"&&!!state.draftReady', "启动");
    if (!env.TOUR) await app.js('(async()=>{for(let n=0;n<30&&!(window.readerStore || localStorage).getItem("yujie-tour-done-v1");n++){$("#tour")?.close();await new Promise(r=>setTimeout(r,100))}})()');
  }
  app.ui = async (op = "list", opt = {}) => JSON.parse((await promisify(execFile)("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, "-TargetPid", String(child.pid), "-Op", op,
    ...Object.entries(opt).flatMap(([k, v]) => ["-" + k, String(v)])], { encoding: "utf8", maxBuffer: 1 << 24 })).stdout.trim());
  app.readyMs = Date.now() - t0; app.url = tab.url;
  app.exited = new Promise(r => child.once("exit", r));
  app.close = async () => { if (child.exitCode === null) { await app.ui("close"); await Promise.race([app.exited, sleep(6000)]); } ws.close(); return child.exitCode; };
  return app;
}
