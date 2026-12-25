// The guided tour. It opens on the first start and from the 引导 button in the settings. The steps run on the
// sample article, and the article of the user comes back afterwards. In the desktop window the
// command bar and the settings panel are drawn natively, so those steps only name the part to
// highlight there (see `tour` in desktop.rs).
(() => {
  "use strict";
  const DONE_KEY = "yujie-tour-done-v1";
  const find = selector => document.querySelector(selector);
  const STEPS = [
    {
      zh: ["欢迎使用语界精读", "把英文文章变成带音标和中文释义的讲义。下面用一篇示例文章，带你认识每个功能，大约两分钟。"],
      en: ["Welcome to Yujie Reader", "Turn an English article into a handout with IPA and Chinese definitions. This tour shows every feature on a sample article and takes about two minutes."],
    },
    {
      target: "#title, #article",
      zh: ["粘贴文章", "标题写在上面，正文粘贴在下面。内容会自动保存。每次打开软件都是空白，之前的文章在“历史”里。"],
      en: ["Paste an article", "Put the title at the top and the text below. Your work is saved automatically. The app always opens blank, and earlier articles are in History."],
    },
    {
      target: "[data-editor-action=undo], [data-editor-action=redo], [data-editor-action=find]",
      zh: ["撤销、重做和查找", "改错了可以撤销。“查找”还能把文章里的词逐个替换或全部替换。"],
      en: ["Undo, redo and find", "Undo a mistake at any time. Find can also replace a word once or everywhere."],
    },
    {
      target: "#tidyArticle",
      zh: ["整理文章", "可以清理多余的空格和空行，规范英文标点和大小写，或选“段前分页”，让光标所在的段落另起一页。"],
      en: ["Tidy", "Remove extra spaces and blank lines, correct punctuation and capital letters, or choose Page break to start the current paragraph on a new page."],
    },
    {
      target: ".preview-panel",
      zh: ["预览", "这里就是打印出来的样子。生词会自动加上音标和中文释义，修改文章后自动更新。"],
      en: ["Preview", "This is what will be printed. Difficult words get IPA and a Chinese definition, and the preview follows your changes."],
    },
    {
      target: "#previewCanvas .preview-token:has(.preview-zh:not(:empty))",
      zh: ["点击单词查词", "点击预览里的任意单词，可以查看释义，听英式或美式发音。在文章里右键单词也可以。"],
      en: ["Look up a word", "Click any word in the preview to see its definition and hear UK or US pronunciation. Right-clicking a word in the article works too."],
    },
    {
      target: "#previewCanvas .preview-line[data-start]:not(.preview-title)",
      zh: ["段落工具", "把鼠标移到预览的段落上，会出现两个按钮：“段前分页”让它另起一页，“定位原文”跳到左侧对应的位置。"],
      en: ["Paragraph tools", "Move the mouse over a paragraph in the preview for two buttons: start it on a new page, or locate it in the article."],
    },
    {
      target: ".preview-panel .toolbar",
      zh: ["缩放和全屏", "点百分比可以选择缩放比例或“适合宽度”。缩放和全屏只改变屏幕显示，不影响打印。放大后可以拖动底部的滑块左右移动，也可以拖动中间的分隔线调整两栏宽度。"],
      en: ["Zoom and full screen", "Click the percentage to choose a scale or fit the width. These change only what you see on screen, not the printout. Use the slider at the bottom to move sideways, and drag the divider to resize the two panes."],
    },
    {
      native: "reading", target: ".preview-panel", page: ".settings .setting-group:nth-of-type(1)",
      zh: ["设置：年级和释义", "选择学生年级，决定标注哪些生词。打开“结合文章选释义”后，本机模型会按句子的意思选择释义，文章不会上传。没有模型时可以在这里下载。"],
      en: ["Settings: grade and definitions", "The student grade decides which words are marked. With “Definitions that fit the article”, a model on this computer chooses definitions by sentence. Articles are not uploaded. You can download the model here."],
    },
    {
      native: "layout", target: ".preview-panel", page: ".settings .setting-group:nth-of-type(2)",
      zh: ["设置：排版", "可以选紧凑、标准、大字或超大字体，也可以自己调整字号、行间距和单词间距。现在就可以试试，预览会马上变化。"],
      en: ["Settings: layout", "Choose compact, standard, large or extra large text, or set the font sizes and spacing yourself. Try it now and watch the preview change."],
    },
    {
      native: "paper", target: ".preview-panel", page: ".settings .setting-group:nth-of-type(3)",
      zh: ["设置：纸张", "选择纸张大小、横向或纵向，以及页边距。最下面的“恢复默认排版”可以还原所有排版设置。"],
      en: ["Settings: paper", "Choose the paper size, orientation and margins. Reset layout at the bottom restores all layout settings."],
    },
    {
      native: "app", target: ".preview-panel", page: ".settings .setting-group:last-of-type",
      zh: ["设置：软件", "切换中英文界面、深色或浅色，检查更新。点“引导”可以重新观看这个介绍。"],
      en: ["Settings: app", "Switch the language and theme, and check for updates. Guide opens this tour again."],
    },
    {
      native: "history", page: "#historyBtn", side: "top",
      zh: ["历史", "写过的文章都在这里，点一下就能打开。没有写标题的文章，本机模型会自动起一个。搜索时输入大意也可以，比如“登月”。"],
      en: ["History", "Your earlier articles are here. Click one to open it. The model on this computer names articles without a title, and you can also search by describing what an article is about."],
    },
    {
      native: "actions", page: "#clearBtn, #exportBtn", side: "top",
      zh: ["新建和导出", "“新建”会先把当前文章放进历史。“导出”里可以选 PDF、Word 或直接打印，导出时先选择保存位置，再生成文件。"],
      en: ["New and export", "New keeps the current article in History first. Export offers PDF, Word and printing. You choose where to save before a file is created."],
    },
    {
      zh: ["可以开始了", "示例文章会清空，你原来的文章不受影响。现在粘贴你的第一篇文章吧。"],
      en: ["Ready to start", "The sample is cleared now, and your own articles are not affected. Paste your first article to begin."],
    },
  ];

  let hooks, own, timer, step = -1, revealed = false;
  const english = () => window.YujieI18n?.getLocale() === "en";
  const dialog = () => find("#tour");
  const selector = item => window.__CPUI_HOST__ ? item.target : item.page || item.target;

  function targetBox(item) {
    const list = selector(item);
    if (!list) return null;
    // Of repeated elements, such as words, only the first one.
    const parts = list.split(", ").map(part => document.querySelector(part))
      .filter(element => element?.getClientRects().length);
    if (!parts.length) return null;
    if (!revealed) {
      revealed = true;
      parts[0].scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    const boxes = parts.map(element => element.getBoundingClientRect());
    const box = {
      left: Math.max(4, Math.min(...boxes.map(r => r.left)) - 4),
      top: Math.max(4, Math.min(...boxes.map(r => r.top)) - 4),
      right: Math.min(innerWidth - 4, Math.max(...boxes.map(r => r.right)) + 4),
      bottom: Math.min(innerHeight - 4, Math.max(...boxes.map(r => r.bottom)) + 4),
    };
    return box.right > box.left && box.bottom > box.top ? box : null;
  }

  function place() {
    if (!dialog().open) return;
    const item = STEPS[step], box = targetBox(item), ring = find("#tourRing"), card = find("#tourCard");
    ring.classList.toggle("none", !box);
    const r = box || { left: 0, top: 0, right: 0, bottom: 0 };
    Object.assign(ring.style, { left: r.left + "px", top: r.top + "px", width: r.right - r.left + "px", height: r.bottom - r.top + "px" });
    const { offsetWidth: w, offsetHeight: h } = card, gap = 12;
    let left = (innerWidth - w) / 2, top = (innerHeight - h) / 2;
    if (box) {
      const middle = Math.min(Math.max(r.top, gap), innerHeight - h - gap);
      const along = Math.min(Math.max(r.left, gap), innerWidth - w - gap);
      if (innerHeight - r.bottom >= h + 2 * gap) [left, top] = [along, r.bottom + gap];
      else if (r.left >= w + 2 * gap) [left, top] = [r.left - w - gap, middle];
      else if (innerWidth - r.right >= w + 2 * gap) [left, top] = [r.right + gap, middle];
      else if (r.top >= h + 2 * gap) [left, top] = [along, r.top - h - gap];
      else [left, top] = [innerWidth - w - 2 * gap, innerHeight - h - 2 * gap];
    } else if (item.side === "top") {
      [left, top] = [innerWidth - w - gap, gap];
    }
    Object.assign(card.style, { left: Math.max(8, left) + "px", top: Math.max(8, top) + "px" });
  }

  function render() {
    const item = STEPS[step], last = step === STEPS.length - 1, tr = (zh, en) => english() ? en : zh;
    const [title, text] = english() ? item.en : item.zh;
    find("#tourCount").textContent = `${step + 1} / ${STEPS.length}`;
    find("#tourTitle").textContent = title;
    // In a narrow window the settings are folded away.
    const folded = window.__CPUI_HOST__ && innerWidth < 760 && ["reading", "layout", "paper", "app"].includes(item.native);
    find("#tourText").textContent = text + (folded ? tr("窗口较窄时，点上方的“设置”打开。", " In a narrow window, open them with Settings at the top.") : "");
    find("#tourSkip").textContent = tr("跳过引导", "Skip");
    find("#tourSkip").hidden = last;
    find("#tourBack").textContent = tr("上一步", "Back");
    find("#tourBack").hidden = step === 0;
    find("#tourNext").textContent = step === 0 ? tr("开始", "Start") : last ? tr("开始使用", "Done") : tr("下一步", "Next");
    place();
  }

  function go(next) {
    if (next >= STEPS.length) return finish();
    step = Math.max(0, next);
    revealed = false;
    hooks.highlight(STEPS[step].native || "");
    render();
    find("#tourNext").focus();
  }

  async function forward() {
    if (step === 0 && !own) {
      try {
        const sample = await hooks.sample();
        if (!dialog().open || own) return;
        own = hooks.swap(sample);
      } catch (error) {
        console.warn("The tour runs without the sample article", error);
      }
    }
    go(step + 1);
  }

  function open() {
    if (document.querySelector("dialog[open]") || !hooks.beforeOpen()) return;
    dialog().showModal();
    timer = setInterval(place, 250);
    go(0);
  }

  function finish() {
    if (dialog().open) dialog().close();
  }

  // Also runs when Esc closes the dialog.
  function closed() {
    clearInterval(timer);
    step = -1;
    try {
      localStorage.setItem(DONE_KEY, "1");
    } catch (error) {
      console.warn("The tour will open again next time", error.name);
    }
    if (own) hooks.restore(own);
    own = null;
    hooks.highlight("");
    find("#article").focus();
  }

  window.YujieTour = {
    init(options) {
      hooks = options;
      dialog().addEventListener("close", closed);
      dialog().addEventListener("keydown", event => {
        if (event.key === "ArrowRight") forward();
        if (event.key === "ArrowLeft") go(step - 1);
      });
      find("#tourNext").onclick = forward;
      find("#tourBack").onclick = () => go(step - 1);
      find("#tourSkip").onclick = finish;
      document.addEventListener("yujie:localechange", () => { if (dialog().open) render(); });
      window.addEventListener("resize", place);
    },
    open,
    openOnFirstStart() {
      if (!localStorage.getItem(DONE_KEY)) open();
    },
  };
})();
