// Windows WebView2 integration test. Only terminate the isolated child we launch.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { launch, children } from "./preview-pan/desktop/app.mjs";

const dir = fs.mkdtempSync(path.resolve("target/tour-recovery-"));
const exe = path.join(dir, "review.exe");
fs.copyFileSync(process.argv[2] || "target/claude-ui/release/yujie-reader.exe", exe);
const start = () => launch(exe, dir);
const body = "Latest article.\n第二段 🌍 END";
const title = "标题 201";
const values = '[$("#article").value, $("#title").value, $("#tour").open]';
const failWrites = key => `{
  const write = readerStore.setItem;
  readerStore.setItem = function(k,v) {
    if (k === ${JSON.stringify(key)}) throw new DOMException("full","QuotaExceededError");
    return write.call(this,k,v);
  };
}`;

try {
  let a = await start();
  await a.until("state.draftReady && !$('#tour').open");
  const origin = a.url;
  for (const file of ["app.js", "editor-tools.js", "tour.js"]) {
    const served = await (await fetch(new URL("/" + file, origin))).text();
    assert.equal(served.replaceAll("\r", ""), fs.readFileSync("assets/web/" + file, "utf8").replaceAll("\r", ""));
  }
  await a.js(`
    $("#article").value = "Old version";
    state.editorTools.saveNow();
    ${failWrites("cijing-editor-draft-v2")}
    $("#article").value = ${JSON.stringify(body)};
    $("#title").value = ${JSON.stringify(title)};
    $("#article").dispatchEvent(new Event("input", {bubbles:true}));
    $("#tourBtn").click(); true`);
  assert.deepEqual(await a.js(values), [body, title, false]);
  assert.match(await a.js('$("#toast").textContent'), /保存失败|Could not save/);
  await a.until('/应急副本|Recovery copy saved/.test($("#draftStatus").textContent)');
  a.child.kill("SIGKILL");
  await a.exited;
  await sleep(1500);

  a = await start();
  assert.equal(a.url, origin);
  await a.until("state.draftReady");
  assert.deepEqual(await a.js(values), ["", "", false]);
  assert.equal(await a.js('JSON.stringify(readerStore).includes("777-300ER")'), false);
  await a.js('$("[data-editor-action=history]").click(); $("#historyList .button").click(); true');
  assert.deepEqual(await a.js(values), [body, title, false]);
  console.log("PASS blocked tour, forced exit, restored latest title and body from History");

  // Simulate the first launch after upgrading with an unarchived article.
  await a.js(`
    readerStore.removeItem("yujie-tour-done-v1");
    state.editorTools.saveNow();
    readerStore.removeItem("cijing-editor-history-v2"); true`);
  await a.cdp("Page.enable");
  await a.cdp("Page.addScriptToEvaluateOnNewDocument", {
    source: "window.addEventListener('reader-storage-ready',()=>{" + failWrites("cijing-editor-history-v2") + "});",
  });
  await a.js('location.reload(); true');
  await sleep(500);
  await a.until('state.draftReady && /历史保存失败|History save failed/.test($("#draftStatus").textContent)');
  assert.deepEqual(await a.js(values), [body, title, false]);
  assert.equal(await a.js('readerStore.getItem("yujie-tour-done-v1")'), null);
  console.log("PASS history write failure retains article and suppresses first-run tour");

  // Discard only the unsaved changes, keeping the previously saved article.
  await a.js(`
    readerStore.setItem("yujie-tour-done-v1", "1");
    ${failWrites("cijing-editor-draft-v2")}
    $("#article").value = "DISCARD-ME";
    $("#article").dispatchEvent(new Event("input", {bubbles:true})); true`);
  await a.ui("close");
  await a.until('$("#saveFailureDialog").open && /应急副本|Recovery copy saved/.test($("#draftStatus").textContent)');
  await a.js('$("#discardOnClose").click(); true');
  assert.equal(await Promise.race([a.exited, sleep(4000).then(() => "timeout")]), 0);
  await sleep(500);
  a = await start();
  assert.equal(a.url, origin);
  await a.until("state.draftReady");
  assert.deepEqual(await a.js(values), ["", "", false]);
  assert.equal(await a.js('JSON.stringify(readerStore).includes("DISCARD-ME")'), false);
  await a.js('$("[data-editor-action=history]").click(); $("#historyList .button").click(); true');
  assert.deepEqual(await a.js(values), [body, title, false]);
  console.log("PASS discard removes recovery copy and keeps previous saved article on restart");
  assert.equal(await a.close(), 0);

  for (const mode of ["error", "timeout"]) {
    await sleep(500);
    a = await start();
    await a.until("state.draftReady");
    await a.js(`
      ${failWrites("cijing-editor-draft-v2")}
      state.editorTools.discardRecovery = () => ${mode === "error"
        ? 'Promise.reject(new Error("test deletion failure"))'
        : 'new Promise(() => {})'};
      true`);
    await a.ui("close");
    await a.until('$("#saveFailureDialog").open');
    const before = Date.now();
    await a.js('$("#discardOnClose").click(); true');
    assert.equal(await Promise.race([a.exited, sleep(4000).then(() => "timeout")]), 0);
    const elapsed = Date.now() - before;
    if (mode === "timeout") assert.ok(elapsed >= 950);
    console.log("PASS discard closes on deletion", mode, elapsed, "ms");
  }
} finally {
  for (const child of children) child.kill();
}
