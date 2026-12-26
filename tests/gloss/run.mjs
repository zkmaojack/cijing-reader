// 释义准确率：把例句作为一篇文章交给程序，检查指定单词显示的释义。
// 用法：node tests/gloss/run.mjs [--exe <exe>] [--ai] [--verbose]
// --ai 使用 target/local-ai/ai 中的本机模型，不加时只测本地词典。
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, "../..");
const option = name => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1]; };
const exe = path.resolve(root, option("--exe") || "target/claude-ui/release/yujie-reader.exe"), ai = process.argv.includes("--ai");
const cases = fs.readFileSync(path.join(here, "cases.tsv"), "utf8").split(/\r?\n/)
  .filter(line => line && !line.startsWith("#")).map(line => line.split("\t"));
const data = path.join(root, "target/local-ai");
const cache = path.join(data, "glosses-hy-mt3.tsv");
if (ai && fs.existsSync(cache)) fs.renameSync(cache, path.join(data, `old-glosses-${Date.now()}.tsv`)); // 每次从头测

const app = spawn(exe, ["--no-open"], { cwd: path.join(root, "target"), windowsHide: true, env: { ...process.env, YUJIE_DATA_DIR: ai ? data : path.join(root, "target/no-data") } });
try {
  const link = await new Promise((resolve, reject) => {
    let out = "";
    const read = chunk => { out += chunk; const m = out.match(/http:\/\/127\.0\.0\.1:\d+\/#\w+/); if (m) resolve(m[0]); };
    app.stdout.on("data", read); app.stderr.on("data", read);
    setTimeout(() => reject(new Error("程序没有输出地址：" + out)), 15000).unref();
  });
  const url = new URL(link).origin;
  const headers = { Origin: url, "X-Yujie-Token": new URL(link).hash.slice(1) };
  const preview = async () => (await fetch(url + "/api/preview", { method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ article: cases.map(c => c[3]).join("\n"), title: "", grade: "P1", targetLanguage: "zh-Hans", annotateUnknown: true, contextGloss: ai }) })).json();
  let result = await preview();
  if (ai) {
    const started = performance.now(), pending = result.contextPending;
    for (;;) { await sleep(500); const s = await (await fetch(url + "/api/context", {headers})).json(); if (!["starting", "working"].includes(s.state)) { console.log("模型状态", s.state, s.error); break; } }
    result = await preview();
    console.log(`模型处理 ${pending} 个词，用时 ${((performance.now() - started) / 1000).toFixed(1)} s，剩余 ${result.contextPending}`);
  }
  const strip = html => html.replace(/<[^>]+>/g, "").trim(), total = {};
  const lines = result.html.split('<p class="preview-line">').slice(1);
  cases.forEach(([group, word, accept, sentence], index) => {
    const tokens = lines[index].split(/class="preview-token/).slice(1).map(part => ({
      base: strip((part.match(/preview-base"[^>]*>(.*?)<\/span>/s) || [])[1] || ""),
      zh: strip((part.match(/preview-zh"[^>]*>(.*?)<\/span>/s) || [])[1] || "") }));
    const hit = tokens.find(token => token.base.toLowerCase() === word);
    const t = total[group] ||= { right: 0, wrong: 0, skipped: 0 };
    const kind = !hit ? "skipped" : new RegExp(accept).test(hit.zh) ? "right" : "wrong";
    t[kind]++;
    if (kind !== "right") console.log(kind, group, word, hit?.zh ?? "", "|", sentence);
    else if (process.argv.includes("--verbose")) console.log(kind, tokens.map(x => x.base + ":" + x.zh).join(" "));
  });
  for (const [group, t] of Object.entries(total)) console.log(group, `正确 ${t.right}/${t.right + t.wrong}`, `未标注 ${t.skipped}`);
} finally { app.kill(); }
