// 历史页面、顶栏和导出菜单。会短暂弹出测试窗口，截图写入 target/preview-pan/desktop/history-*。
// 用法：node tests/preview-pan/desktop/history.mjs [--exe <exe>] [--ai]
// --ai 会用 target/local-ai/ai 中的模型实测标题和按意思搜索，约一分钟。样文和搜索词都是为测试写的。
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { launch, children } from "./app.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const at = process.argv.indexOf("--exe"), ai = process.argv.includes("--ai");
const exe = path.resolve(root, at < 0 ? "target/claude-ui/release/yujie-reader.exe" : process.argv[at + 1]);
const dir = path.join(root, "target/preview-pan/desktop", "history-" + Date.now());
fs.mkdirSync(dir, { recursive: true });
fs.copyFileSync(exe, path.join(dir, "yj-test.exe"));
if (ai) fs.symlinkSync(path.join(root, "target/local-ai/ai"), path.join(dir, "ai"), "junction");
const results = [];
const check = (name, ok, detail) => {
  results.push(!!ok);
  console.log(ok ? "通过" : "失败", name, ok ? "" : JSON.stringify(detail)?.slice(0, 700) ?? "");
};
const ARTICLES = [
  ["plane", fs.readFileSync(path.join(root, "assets/data/demo.txt"), "utf8") + " Edited."],
  ["turtle", "Every summer, female sea turtles return to the beach where they were born. They crawl across the sand at night and dig a deep hole with their back flippers. Each turtle lays about a hundred eggs, covers them and goes back to the ocean. Two months later the babies break out of their shells and race to the water. Birds and crabs wait for them, so only a few survive. Bright lights from hotels can also confuse them. Volunteers now turn off the lamps and guard the nests."],
  ["bread", "My grandmother taught me to bake bread when I was seven. We mixed flour, water, salt and yeast in a big blue bowl. Then we pushed and folded the dough until our arms were tired. While it was rising near the stove, she told me stories about her village. The kitchen soon smelled wonderful. The first loaf was burnt at the bottom, but we ate it with butter and laughed. I still use her bowl every Sunday."],
  ["moon", "In July 1969, three astronauts travelled to the moon in Apollo 11. Neil Armstrong was the first person to step onto the surface, and Buzz Aldrin followed him. Michael Collins stayed in the spacecraft above them. They collected rocks, took photographs and left a flag. Around the world, millions of people watched on television. The journey home took three days, and they landed safely in the Pacific Ocean."],
  ["phone", "Many teenagers spend more than four hours a day on their phones. Teachers worry that messages and short videos make it hard to concentrate in class. Some schools now ask students to leave their devices in a locker. At first many students complained, but after a few weeks they talked to each other more at lunch. Parents are divided. Some want to be able to reach their children at any time."],
  ["storm", "The storm reached the town just after midnight. Strong winds pulled roofs off houses and heavy rain filled the streets. Tom and his sister climbed into the attic with a torch and a radio. They could hear trees falling outside. In the morning a neighbour came in a small boat and took them to the school, where volunteers gave out blankets and hot soup. It took the town a year to rebuild."],
  ["job", "Last month I had my first interview for a part-time job at a bookshop. I arrived twenty minutes early because I was so nervous. The manager asked why I liked reading and how I would deal with an angry customer. My voice shook at first, but she smiled and I began to relax. A week later she called to offer me the position. I start on Saturday, and I have already bought a new shirt."],
  ["rain", "Tropical rainforests cover only a small part of the Earth, yet they are home to more than half of its plants and animals. The trees take in carbon dioxide and help to control the climate. Every year large areas are cut down for farms, roads and wood. When the forest disappears, animals lose their homes and the soil is washed away. Planting new trees helps, but protecting old forests matters more."],
];
const SEARCHES = [["坐飞机", "plane"], ["客机发动机", "plane"], ["海边的小动物孵化", "turtle"], ["乌龟", "turtle"], ["奶奶教我做饭", "bread"], ["烘焙", "bread"], ["登月", "moon"], ["宇航员", "moon"], ["学生玩手机", "phone"], ["上课不专心", "phone"], ["台风洪水", "storm"], ["自然灾害", "storm"], ["找工作面试", "job"], ["书店打工", "job"], ["环境保护 砍树", "rain"], ["热带雨林", "rain"]];
const text = id => ARTICLES.find(([name]) => name === id)[1];
const open = () => launch(path.join(dir, "yj-test.exe"), dir);
const press = async (a, Name) => { await a.ui("invoke", { Name }); await sleep(250); };
const type = (a, title, body) => a.js(`for(const [id,v] of ${JSON.stringify([["#title", title], ["#article", body]])}){$(id).value=v;$(id).dispatchEvent(new Event("input",{bubbles:true}))}state.editorTools.saveNow();true`);
const search = (a, q) => a.js(`{const s=$("#historySearch");s.value=${JSON.stringify(q)};s.dispatchEvent(new Event("input"))}true`);
const rows = a => a.js(`$$("#historyList .history-item").map(r=>({name:r.querySelector("strong")?.textContent,now:!!r.querySelector("em"),tools:[...r.querySelectorAll(".history-tools .button")].map(b=>b.textContent),summary:r.querySelector(".history-summary")?.textContent,versions:r.querySelectorAll(".history-versions .button").length}))`);
const tool = (a, name, label) => a.js(`{const r=$$("#historyList .history-item").find(r=>r.querySelector("strong")?.textContent===${JSON.stringify(name)});[...r.querySelectorAll(".button")].find(b=>b.textContent.includes(${JSON.stringify(label)})).click()}true`);
const headings = a => a.js('$$("#historyList h4").map(h=>h.textContent)');
const now = a => a.js('[$("#title").value,$("#article").value]');
const stored = a => a.js("JSON.stringify(readerStore)");
const shot = (a, name) => a.ui("shot", { Path: path.join(dir, name + ".png") });

try {
  let a = await open();
  const bar = (await a.ui()).items.filter(x => x.type === "Button" && ["新建", "历史", "设置", "收起设置", "导出"].includes(x.name)).map(x => x.name);
  check("顶栏只有新建、历史、设置、导出", bar.join() === "新建,历史,收起设置,导出", bar);
  await a.js('$("#demoBtn").click();true');
  await a.until('state.previewState==="ready"', "示例预览");
  await shot(a, "main");
  check("没有改动的示例不进入历史", await a.js('(()=>{state.editorTools.captureHistory();return !readerStore.getItem("cijing-editor-history-v2")})()'));
  await press(a, "导出");
  check("导出菜单有 PDF、Word 和打印", await a.js('$("#exportMenu").open&&$$("#exportMenu strong").map(x=>x.textContent).join()==="导出 PDF,导出 Word,打印"'));
  await shot(a, "export-menu");
  await press(a, "导出");
  check("再点一次导出收起菜单", !(await a.js('$("#exportMenu").open')));
  await press(a, "导出"); await press(a, "新建"); await sleep(200);
  check("菜单打开时也能点其他按钮，未改动的示例直接清空", (await now(a)).join("") === "" && !(await a.js('!!document.querySelector("dialog[open]")')), await now(a));

  await type(a, "Sea Turtles", text("turtle"));
  await press(a, "新建"); await a.js('$("#confirmNewArticle").click();true');
  await type(a, "", text("bread"));
  await a.js('state.editorTools.captureHistory("全部替换前");true');
  await type(a, "", text("bread") + " It tastes of home.");
  await press(a, "历史");
  let list = await rows(a);
  check("每篇文章一行，标出正在编辑的文章，没有标题时显示第一行", list.length === 2 && list[0].now && list[0].name.startsWith("My grandmother") && list[1].name === "Sea Turtles", list);
  check("按日期分组", (await headings(a)).join() === "今天", await headings(a));
  await tool(a, list[0].name, "2 个版本");
  check("旧版本展开后可见", (await rows(a))[0].versions === 2, await rows(a));
  await shot(a, "history");
  await a.js('$$("#historyList .history-versions .button")[1].click();true');
  check("可以打开旧版本", (await now(a))[1] === text("bread"), await now(a));
  await press(a, "历史"); await tool(a, "Sea Turtles", "");
  check("点一下就打开文章，当前文章没有丢", (await now(a)).join("|") === "Sea Turtles|" + text("turtle") && (await stored(a)).includes("It tastes of home"), await now(a));
  await a.js(`{const x=$("#article");x.focus();x.select();x.dispatchEvent(new InputEvent("beforeinput",{inputType:"insertFromPaste",bubbles:true}));x.value=${JSON.stringify(text("moon"))};$("#title").value="";x.dispatchEvent(new Event("input",{bubbles:true}))}true`);
  await press(a, "历史"); list = await rows(a);
  check("整篇替换成另一篇文章时，两篇分开保存", list.length === 3 && list[0].name.startsWith("In July 1969") && list.some(r => r.name === "Sea Turtles"), list);

  await search(a, "flippers"); await sleep(100); list = await rows(a);
  check("搜索正文并显示前后文", list.length === 1 && list[0].name === "Sea Turtles" && list[0].summary.includes("back flippers"), list);
  await shot(a, "search");
  await search(a, "zzzz"); await sleep(700);
  check("搜不到时有说明", (await a.js('$("#historyList").textContent')).includes("没有找到"), await a.js('$("#historyList").textContent'));
  await search(a, "");
  await tool(a, "Sea Turtles", "改名");
  await a.js('{const i=$("#historyList .renaming input");i.value="海龟课文";i.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))}true');
  check("可以改名", (await rows(a)).some(r => r.name === "海龟课文"), await rows(a));
  await tool(a, "海龟课文", "删除");
  check("删除后立即从电脑上移除", !(await stored(a)).includes("flippers") && !(await stored(a)).includes("海龟课文"));
  await a.js('$("#historyNotice button").click();true');
  check("可以撤销删除，名称也还在", (await rows(a)).some(r => r.name === "海龟课文") && (await stored(a)).includes("flippers"), await rows(a));
  await a.js('readerStore.setItem("cijing-editor-history-v2-before-annotation-removal","OLD-BACKUP");$("#historyClear").click();true');
  check("清空前先确认", (await a.js('$("#historyClear").textContent')).startsWith("确定删除 2 篇") && (await rows(a)).length === 3, await a.js('$("#historyClear").textContent'));
  await a.js('$("#historyClear").click();true'); list = await rows(a);
  check("清空后只剩正在编辑的文章，旧备份也删除", list.length === 1 && list[0].now && !(await stored(a)).includes("flippers") && !(await stored(a)).includes("OLD-BACKUP"), list);
  await shot(a, "cleared");

  // 每条规则单独用空的历史检查，按时间先后保存，看留下了什么。
  const saves = (...steps) => a.js(`(()=>{readerStore.removeItem("cijing-editor-history-v2");let t=Date.now()-36e5,ids=[];for(const [doc,article,reason="自动版本",title=""] of ${JSON.stringify(steps)})ids.push(YujieHistory.capture(reason,{article,fields:{title},doc,updatedAt:t+=1000}));return {ids,list:JSON.parse(readerStore.getItem("cijing-editor-history-v2")).map(e=>({doc:e.doc,text:e.draft.article,reason:e.reason}))}})()`);
  await a.js('$("#historyDialog").close();true');
  let s = await saves(["d", "The cat sleeps on my bed."], ["d", "Our train leaves at nine tomorrow."]);
  check("五分钟内连续保存两篇无关短文，两篇都在，并分成两行", s.list.length === 2 && s.list[0].doc !== s.list[1].doc, s);
  s = await saves(["d", "I like the red car."], ["d", "I like the old house."]);
  check("相似的短文改动较大时保留两个版本", s.list.length === 2 && s.list[0].doc === "d", s);
  s = await saves(["d", "The cat sleeps on my b"], ["d", "The cat sleeps on my bed."], ["d", "The cat sleeps on my bed. It is warm."]);
  check("继续写同一篇时仍合并自动版本", s.list.length === 1, s);
  s = await saves(["d", text("turtle")], ["d", "Every summer, female sea turtles return."]);
  check("删掉大部分正文后，原来的全文还在", s.list.length === 2 && s.list[1].text === text("turtle"), s);
  s = await saves(["d", "The cat sleeps on my bed."], ["d", "The cat sleeps on my bed.", "替换前"], ["d", "The cat sleeps on my bed today."]);
  check("内容相同时也会改成“替换前”版本，之后不会被合并", s.list.length === 2 && s.list[1].reason === "替换前", s);
  s = await saves(["d", "The cat sleeps on my bed.", "替换前"], ...Array.from({ length: 8 }, (_, i) => ["d", "The cat sleeps on my bed. " + ["one", "two", "three", "four", "five", "six", "seven", "eight"][i] + " alpha" + i + " beta" + i + " gamma" + i + " delta" + i]));
  check("版本满了先去掉自动版本，“替换前”留下", s.list.length === 5 && s.list.some(e => e.reason === "替换前"), s);
  s = await saves(["a", "The cat sleeps."], ["a", "The cat sleeps on my warm bed every day.", "替换前"], ["b", "Our train leaves at nine."], ["b", "The cat sleeps."]);
  check("正在编辑的文章不会因为内容相同并入另一篇", s.ids[3] !== "a" && s.list.filter(e => e.doc === "a").length === 2, s);
  s = await saves(["a", "The cat sleeps on my bed."], ["b", "The cat sleeps on my bed."]);
  check("重新粘贴同一篇文章时不会多出一行", s.list.length === 1 && s.ids[1] === "a", s);
  await a.js('readerStore.removeItem("cijing-editor-history-v2");$("#title").value="";$("#article").value="";state.editorTools.newArticle();true');
  // 用真实的键盘输入，因为网页脚本改文字不会触发 beforeinput。不经过剪贴板，以免改动用户复制的内容。
  const command = name => a.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "F20", commands: [name] });
  await a.js('$("#article").focus();window.__types=[];$("#article").addEventListener("beforeinput",e=>window.__types.push(e.inputType));true');
  for (const words of ["My dog runs fast.", "We visited London."]) {
    await command("selectAll"); await a.cdp("Input.insertText", { text: words }); await a.js("state.editorTools.saveNow();true");
  }
  await command("selectAll"); await command("deleteBackward"); await a.js("state.editorTools.saveNow();true");
  check("测试确实触发了真实输入", (await a.js('$("#article").value')) === "" && (await a.js("window.__types.length")) >= 3, await a.js("window.__types"));
  s = await a.js('JSON.parse(readerStore.getItem("cijing-editor-history-v2")||"[]").map(e=>e.draft.article)');
  check("很短的文章被全选替换或删除时，原文都在历史中", s.includes("My dog runs fast.") && s.includes("We visited London."), s);

  // 旧版历史没有文章编号，同名的归为一篇，一条都不能少。再加 40 篇新文章检查上限。
  await a.js(`{$("#historyDialog").close();const old=Array.from({length:8},(_,i)=>({id:"o"+i,timestamp:Date.now()-864e5*(i+3),reason:"自动版本",draft:{article:"Legacy text "+i,fields:{title:"Old"}}}));readerStore.setItem("cijing-editor-history-v2",JSON.stringify(old));YujieHistory.capture("自动版本",{article:"Fresh",fields:{title:"New"},doc:"n",updatedAt:Date.now()})}true`);
  await press(a, "历史"); list = await rows(a);
  check("旧版历史全部保留并归为一篇", list.find(r => r.name === "Old")?.tools[0] === "8 个版本" && (await headings(a)).includes("更早"), { list, headings: await headings(a) });
  const limit = await a.js(`(()=>{$("#historyDialog").close();for(let i=0;i<40;i++)for(let v=0;v<7;v++)YujieHistory.capture("清空前",{article:"Text "+i+" v"+v,fields:{title:"T"+i},doc:"d"+i,updatedAt:Date.now()});const h=JSON.parse(readerStore.getItem("cijing-editor-history-v2")),n={};h.forEach(e=>n[e.doc]=(n[e.doc]||0)+1);const small=[Object.keys(n).length,Math.max(...Object.values(n))];for(let i=0;i<9;i++)YujieHistory.capture("清空前",{article:i+"x".repeat(400000),fields:{title:"Big"+i},doc:"b"+i,updatedAt:Date.now()});return [...small,readerStore.getItem("cijing-editor-history-v2").length]})()`);
  check("最多 30 篇，每篇 5 个版本，长文章不会占满存储空间", limit[0] === 30 && limit[1] === 5 && limit[2] < 2_600_000, limit);
  await a.js('readerStore.removeItem("cijing-editor-history-v2");$("#title").value="";$("#article").value="";state.editorTools.newArticle();true');

  if (ai) {
    await a.js(`for(const [i,[id,article]] of ${JSON.stringify(ARTICLES)}.entries())YujieHistory.capture("清空前",{article,fields:{title:""},doc:id,updatedAt:Date.now()-i*36e5});true`);
    await a.until("contextStatus?.installed", "模型");
    await press(a, "历史");
    const started = Date.now();
    await a.until(`(()=>{const n=YujieHistory.readNotes();return ${JSON.stringify(ARTICLES.map(([id]) => id))}.every(id=>n[id]?.zh!==undefined)})()`, "标题", 1500);
    const notes = await a.js("YujieHistory.readNotes()");
    for (const [id] of ARTICLES) if (!notes[id].title) console.log("  ", id, notes[id]);
    console.log(`   ${ARTICLES.length} 篇的标题、主题词和译文共用时 ${(Date.now() - started) / 1000} 秒`);
    check("每篇都有中文标题和主题词", ARTICLES.every(([id]) => /[一-龥]{2}/.test(notes[id].title) && notes[id].topics), notes);
    check("列表显示生成的标题", (await rows(a)).every(r => /[一-龥]{2}/.test(r.name)), await rows(a));
    await shot(a, "ai-titles");
    let right = 0, seen = 0;
    for (const [q, want] of SEARCHES) {
      await search(a, q);
      await a.until(`YujieHistory.searched()===${JSON.stringify(q)}`, "搜索 " + q);
      const shown = await a.js('$$("#historyList .history-item").map(r=>r.dataset.doc)');
      if (shown[0] === want) right++;
      if (shown.includes(want)) seen++;
      console.log("  ", q, shown.join(" ") || "无", shown[0] === want ? "" : "← 应为 " + want);
    }
    await shot(a, "ai-search");
    check(`按意思搜索，找到 ${seen}/${SEARCHES.length}，第一名正确 ${right}/${SEARCHES.length}`, right >= SEARCHES.length - 3);
    const strangers = [];
    for (const q of ["量子力学", "股票投资", "唐朝诗人", "足球比赛", "电脑编程"]) {
      await search(a, q);
      await a.until(`YujieHistory.searched()===${JSON.stringify(q)}`, "搜索 " + q);
      const shown = await a.js('$$("#historyList .history-item").map(r=>r.dataset.doc)');
      if (shown.length) strangers.push([q, shown]);
    }
    check(`无关的搜索词大多没有结果（${5 - strangers.length}/5）`, strangers.length <= 1, strangers);
    if (strangers.length) console.log("  ", JSON.stringify(strangers));
    await search(a, "");
    const cache = path.join(dir, "data", "glosses-hy-mt3.tsv");
    fs.appendFileSync(cache, "flippers\t鳍\t" + "They crawl across the sand at night and dig a deep hole with their back flippers.\n");
    await a.js('$$("#historyList .history-item").find(r=>r.dataset.doc==="turtle").querySelector(".history-tools .button:last-child").click();true'); await sleep(400);
    check("删除文章时一起删除标题、译文和缓存的句子", !(await a.js("YujieHistory.readNotes()")).turtle && !fs.readFileSync(cache, "utf8").includes("flippers"));
  }
  if (ai) {
    // 模型正在处理时删除：先打开一篇，等第一批释义写入缓存，再换到别的文章并删除它。
    const cache = path.join(dir, "data", "glosses-hy-mt3.tsv"), lines = () => fs.existsSync(cache) ? fs.readFileSync(cache, "utf8").split("\n") : [];
    const story = "Penguins huddle together during freezing blizzards. Exhausted parents exchange fragile eggs carefully. Enormous glaciers surround their isolated colony. Fierce predators patrol the murky water. Hungry chicks whistle impatiently for nourishment.";
    const about = line => /[Pp]enguins|fragile eggs|glaciers|predators|chicks/.test(line);
    await a.js('$("#historyDialog").close();state.editorTools.newArticle();true');
    await type(a, "", story); await a.js('state.editorTools.captureHistory();true');
    for (let n = 0; n < 200 && lines().filter(about).length < 2; n++) await sleep(100);
    const before = lines().filter(about).length;
    // 不经过新的预览请求，直接删除，这样队列里还有这篇文章的词。
    await a.js('readerStore.setItem("cijing-editor-history-v2","[]");true');
    const busy = await a.js(`fetch("/api/article-info/forget",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({keep:""})}).then(()=>fetch("/api/context")).then(r=>r.json())`);
    await sleep(100); const after = lines().filter(about).length;
    check("模型正在处理时删除，排队的词和已存的句子都清掉", before >= 2 && busy.remaining === 0 && after === 0, { before, busy, after });

    // 写过又改掉、没有存成版本的句子，删除文章时也要清掉。其他文章和正在编辑的文章不用重新翻译。
    const wait = async (what, test) => { for (let n = 0; n < 300; n++) { if (test()) return; await sleep(100); } throw Error("没有等到 " + what); };
    const idle = () => a.until('contextStatus?.state==="ready"&&contextStatus.remaining===0&&state.previewState==="ready"', "释义完成");
    const has = words => lines().filter(line => line.includes(words)).length;
    const fresh = () => a.js('state.editorTools.newArticle();true');
    const write = async (title, body, words) => { await type(a, title, body); await wait(words, () => has(words)); await idle(); };
    await fresh(); await write("Harbour Life", "“Fishermen repair their torn nets,” she said.  Dr. Brown visits the crowded harbour at 5.30 p.m. every week.\n[[分页]]\nWooden boats drift slowly towards the lighthouse.", "Wooden boats");
    await a.js('state.editorTools.captureHistory("清空前");true');
    await fresh(); await write("", "Miners discovered a hidden cavern beneath the mountain.", "hidden cavern");
    await write("", "Miners discovered a rusty lantern beneath the mountain.", "rusty lantern");
    await a.js('readerStore.setItem("cijing-editor-history-v2",JSON.stringify(JSON.parse(readerStore.getItem("cijing-editor-history-v2")).filter(e=>!e.draft.article.includes("cavern"))));state.editorTools.captureHistory("清空前");true');
    await fresh(); await write("", "Gardeners trim the thorny bushes before sunrise.", "thorny bushes");
    const kept = () => lines().filter(line => /nets|harbour|Harbour|Wooden|thorny/.test(line)).sort().join("\n"), old = kept(), unsaved = has("hidden cavern");
    await press(a, "历史");
    await a.js('[...$$("#historyList .history-item").find(r=>r.textContent.includes("Miners")||r.textContent.includes("lantern")||YujieHistory.articles().find(x=>x.doc===r.dataset.doc)?.entry.draft.article.includes("lantern")).querySelectorAll(".history-tools .button")].at(-1).click();true');
    await wait("清理", () => !has("rusty lantern"));
    check("删除文章时，没有存成版本的旧句子也清掉", unsaved > 0 && !has("hidden cavern"), { unsaved, left: has("hidden cavern") });
    check("其他文章和正在编辑的文章的释义一条不少", old.split("\n").length >= 6 && kept() === old, { old, now: kept() });
  }
  await a.js('$("#historyDialog").open&&$("#historyDialog").close();true');
  await press(a, "English"); await press(a, "Dark"); await press(a, "History"); await shot(a, "dark-english");
  await a.js('$("#historyDialog").close();true');
  const dpi = (await a.ui()).dpi / 96;
  await a.ui("size", { W: Math.round(480 * dpi), H: Math.round(640 * dpi) });
  await press(a, "Settings"); await press(a, "Export"); await shot(a, "narrow-export");
  check("窄窗口中设置打开时，导出菜单仍然可见", (await a.ui()).web[2] > 0 && await a.js('$("#exportMenu").open'));
  await a.js('$("#exportMenu").close();true'); await press(a, "History"); await shot(a, "narrow-history");
  await a.js('$("#historyDialog").close();true');
  check("正常退出", (await a.close()) === 0, a.err);
} catch (error) {
  check("测试脚本执行", false, String(error.stderr || error.stack));
} finally {
  for (const c of children) c.kill();
  await sleep(500);
  // 只删除链接，不删除模型。
  if (ai) fs.unlinkSync(path.join(dir, "ai"));
}
console.log(`历史和顶栏 ${results.filter(Boolean).length}/${results.length} 通过，截图在 ${dir}`);
process.exitCode = results.every(Boolean) ? 0 : 1;
