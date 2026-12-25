const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

const PAGE_SIZES = {
  letter: { width: "8.5in", height: "11in" },
  a4: { width: "210mm", height: "297mm" },
  b5: { width: "176mm", height: "250mm" },
  a5: { width: "148mm", height: "210mm" },
};

const PREVIEW_ZOOM_KEY = "cijing-preview-zoom-v1";
const PANE_LAYOUT_KEY = "cijing-pane-layout-v2";
function t(key, fallback, variables) {
  const translated = window.YujieI18n?.t?.(key, variables);
  return translated && translated !== key ? translated : fallback;
}

const state = {
  profiles: [],
  profileByCode: new Map(),
  docxBusy: false,
  pdfBusy: false,
  previewBusy: false,
  previewQueued: false,
  previewTimer: null,
  previewState: "waiting",
  previewMissingCount: 0,
  toastTimer: null,
  previewResizeObserver: null,
  previewZoomMode: "fit",
  previewZoomPercent: 100,
  editorShare: null,
  paneDrag: false,
  editorTools: null,
  /** The native part the tour points at. */
  tour: "",
};

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = window.YujieI18n?.t?.(String(message)) || message;
  toast.classList.add("show");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove("show"), 2400);
}

function updateArticleState() {
  $("#editorStart").hidden = Boolean($("#article").value.trim() || $("#title").value.trim());
  syncDesktop();
}

function setArticleText(value) {
  if (state.editorTools) {
    state.editorTools.setText(value);
  } else {
    $("#article").value = value;
  }
}

// The CPUI window draws the command bar and the settings panel. This page stays
// the only owner of those values, so the window receives a copy of the state and
// sends each change back through desktopSet.
const DESKTOP_FIELDS = ["grade", "layoutPreset", "fontScale", "lineHeight", "englishSize", "ipaSize",
  "zhSize", "wordSpacing", "pageSize", "orientation", "marginPreset", "marginTop", "marginRight",
  "marginBottom", "marginLeft", "customPageWidth", "customPageHeight"];

function syncDesktop() {
  if (!window.__CPUI_HOST__ || !state.profiles.length) return;
  const data = {
    dark: document.documentElement.dataset.theme === "dark",
    english: window.YujieI18n.getLocale() === "en",
    tour: state.tour,
    // The export menu closes by itself when another command is chosen.
    modal: Boolean(document.querySelector("dialog[open]:not(#exportMenu)")),
    pdfBusy: state.pdfBusy,
    docxBusy: state.docxBusy,
    grades: Array.from($("#grade").options, option => option.value + "\t" + option.textContent).join("\n"),
    gradeNote: $("#gradeNote").textContent,
    showMargins: $("#showMargins").checked,
    contextGloss: $("#contextGloss").checked,
    contextNote: $("#contextNote").textContent,
    contextAction: $("#contextDownload").hidden ? "" : $("#contextDownload").textContent,
    speechNote: $("#speechNote").textContent,
    speechAction: $("#speechDownload").hidden ? "" : $("#speechDownload").textContent,
  };
  DESKTOP_FIELDS.forEach(id => { data[id] = $("#" + id).value; });
  const message = "state:" + JSON.stringify(data);
  if (message === state.desktopMessage) return;
  state.desktopMessage = message;
  window.ipc.postMessage(message);
}

window.desktopSet = (id, value) => {
  if (id !== "showMargins" && id !== "contextGloss" && !DESKTOP_FIELDS.includes(id)) return;
  const field = $("#" + id);
  if (field.type === "checkbox") field.checked = value === "true";
  else field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new Event("change", { bubbles: true }));
  syncDesktop();
};

function applyTheme(theme) {
  const normalized = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = normalized;
  if ((readerStore.getItem("cijing-theme") || "light") !== normalized) {
    readerStore.setItem("cijing-theme", normalized);
  }
  syncDesktop();
  $("#themeLabel").textContent =
    normalized === "dark"
      ? t("action.light", "浅色")
      : t("action.dark", "深色");
}

function toggleTheme() {
  applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
}

function updateGrade() {
  const profile = state.profileByCode.get($("#grade").value);
  if (!profile) return;
  const note = t(`grade.${profile.code}.note`, profile.note);
  $("#gradeNote").textContent = t(
    "grade.summary",
    `预估词汇量约 ${profile.estimated_vocab} 词。${note}`,
    { count: profile.estimated_vocab, note },
  );
  syncDesktop();
}

function updateGradeOptions() {
  const grade = $("#grade");
  Array.from(grade.options).forEach((option) => {
    const profile = state.profileByCode.get(option.value);
    if (!profile) return;
    option.textContent = t(`grade.${profile.code}.label`, profile.label);
  });
}

async function loadProfiles() {
  const response = await fetch("/api/profiles");
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "年级配置加载失败");
  state.profiles = data.profiles;
  state.profileByCode = new Map(state.profiles.map((profile) => [profile.code, profile]));
  const grade = $("#grade");
  grade.innerHTML = "";
  state.profiles.forEach((profile) => {
    const option = document.createElement("option");
    option.value = profile.code;
    option.textContent = t(`grade.${profile.code}.label`, profile.label);
    grade.appendChild(option);
  });
  grade.value = data.default_grade || "P4";
  updateGrade();
}

async function fetchDemo() {
  const response = await fetch("/api/demo");
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "示例文章加载失败");
  return data;
}

async function loadDemo() {
  const data = await fetchDemo();
  state.editorTools?.beforeDestructive("载入示例前");
  state.editorTools?.newArticle(data);
  $("#title").value = data.title;
  setArticleText(data.text);
  $("#resultCard").hidden = true;
  updateArticleState();
  schedulePreview();
  state.editorTools?.notifyFieldsChanged();
  showToast("已载入示例文章");
}

function showArticle(article, paused) {
  const previous = state.editorTools.swapArticle(article, paused);
  $("#dictionaryPopover").hidden = true;
  updateArticleState();
  if ($("#article").value.trim()) schedulePreview();
  else setPreviewEmpty();
  return previous;
}

function wireTour() {
  window.YujieTour.init({
    beforeOpen() {
      if (!state.draftReady) return false;
      if (state.editorTools.saveNow()) return true;
      showToast(window.YujieI18n?.getLocale() === "en"
        ? "Could not save the draft. Guide cancelled. Keep this window open and copy your article."
        : "草稿保存失败，未启动引导。请先复制文章，暂勿关闭窗口。");
      return false;
    },
    sample: fetchDemo,
    swap: sample => showArticle(sample, true),
    restore: own => {
      showArticle(own, false);
      state.editorTools.notifyFieldsChanged();
    },
    highlight: part => {
      state.tour = part;
      syncDesktop();
    },
  });
  $("#tourBtn").onclick = () => {
    closeExportMenu();
    window.YujieTour.open();
  };
}

function closeExportMenu() {
  if ($("#exportMenu").open) $("#exportMenu").close();
}

// A menu under the command bar. Native menus would be hidden behind the page.
function wireExportMenu() {
  const menu = $("#exportMenu");
  $("#exportBtn").onclick = () => {
    if (menu.open) return menu.close();
    if (document.querySelector("dialog[open]")) return;
    menu.showModal();
  };
  // Only a click outside the buttons lands on the dialog itself.
  menu.addEventListener("click", event => { if (event.target === menu) menu.close(); });
  menu.addEventListener("keydown", event => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const items = Array.from(menu.querySelectorAll("button:enabled"));
    items.at((items.indexOf(document.activeElement) + step) % items.length)?.focus();
  });
  const choose = (id, action) => $(id).addEventListener("click", () => {
    menu.close();
    action();
  });
  choose("#pdfBtn", () => generateFile("pdf"));
  choose("#docxBtn", () => generateFile("docx"));
  choose("#printBtn", printPreview);
}

function printPreview() {
  if (state.previewState !== "ready") return showToast(ui("请等待预览生成", "Wait for a preview first."));
  cancelAnimationFrame(layoutFrame);
  reflowPreview();
  window.print();
}

function clearAll() {
  closeExportMenu();
  if (document.querySelector("dialog[open]")) return;
  if (!state.editorTools.isSample() && ($("#article").value.trim() || $("#title").value.trim())) {
    $("#newArticleDialog").showModal();
    syncDesktop();
    return;
  }
  startNewArticle();
}

function startNewArticle() {
  try {
    state.editorTools?.beforeDestructive("清空前");
  } catch {
    showToast(ui("历史保存失败，已保留当前文章", "Could not save history. Your article was kept."));
    return;
  }
  state.editorTools?.newArticle();
  $("#title").value = "";
  setArticleText("");
  $("#resultCard").hidden = true;
  updateArticleState();
  setPreviewEmpty();
  state.editorTools?.notifyFieldsChanged();
  showToast("已清空");
}

function setPdfBusy(value) {
  state.pdfBusy = value;
  $("#pdfBtn").disabled = $("#docxBtn").disabled = value;
  syncDesktop();
  $("#pdfBtn").classList.toggle("busy", value);
  $("#pdfLabel").textContent = value
    ? t("download.inProgress", "导出中…")
    : t("download.pdf", "下载 PDF");
}

function setDocxBusy(value) {
  state.docxBusy = value;
  $("#pdfBtn").disabled = $("#docxBtn").disabled = value;
  syncDesktop();
  $("#docxBtn").classList.toggle("busy", value);
  $("#docxLabel").textContent = value
    ? t("download.inProgress", "导出中…")
    : t("download.docx", "下载 DOCX");
}

function readNumber(id) {
  return Number.parseFloat($(id).value);
}

function formatPoint(value) {
  return `${Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1)} pt`;
}

function currentLayoutSettings() {
  const scaled = id => Math.round(readNumber(id) * readNumber("#fontScale") / 50) / 2;
  const englishPt = scaled("#englishSize");
  const ipaPt = scaled("#ipaSize");
  const zhPt = scaled("#zhSize");
  const margin = side => clamp(readNumber("#margin" + side) || 0, 0, 35);
  const pageSize = $("#pageSize").value;
  const customPageWidth = readNumber("#customPageWidth");
  const customPageHeight = readNumber("#customPageHeight");
  return {
    orientation: $("#orientation").value,
    marginTop: margin("Top"),
    marginRight: margin("Right"),
    marginBottom: margin("Bottom"),
    marginLeft: margin("Left"),
    englishPt,
    ipaPt,
    zhPt,
    englishHps: Math.round(englishPt * 2),
    ipaHps: Math.round(ipaPt * 2),
    zhHps: Math.round(zhPt * 2),
    lineHeight: readNumber("#lineHeight"),
    wordSpacing: readNumber("#wordSpacing"),
    pageSize,
    customPageWidth,
    customPageHeight,
  };
}

let layoutFrame;
function reflowPreview() {
  const canvas = $("#previewCanvas");
  if (state.previewState !== "ready" || !state.previewSource) {
    $("#pageCount").textContent = "";
    return;
  }
  const scroll = canvas.scrollTop;
  canvas.innerHTML = state.previewSource;
  const lines = Array.from(canvas.querySelector(".preview-page").children)
    .filter(line => !line.classList.contains("preview-title"));
  // The backend only strips a leading duplicate title and blank lines.
  const article = $("#article").value.trimEnd();
  const offsets = [0];
  for (const match of article.matchAll(/\n/g)) offsets.push(match.index + 1);
  lines.forEach((line, index) => {
    line.dataset.start = offsets[offsets.length - lines.length + index];
  });
  const pages = paginateArticle(canvas);
  const strip = document.createElement("div");
  strip.className = "paper-strip";
  canvas.append(strip);
  $("#jumpPage").max = pages.length;
  $("#jumpPage").disabled = pages.length < 2;
  $(".jump-control").hidden = pages.length < 2;
  const annotated = new Set(Array.from(canvas.querySelectorAll(".preview-token .preview-base"),
    word => word.textContent.toLowerCase())).size;
  pages.forEach((page, index) => {
    const frame = document.createElement("div");
    frame.className = "sheet-frame";
    frame.append(page);
    const number = document.createElement("div");
    number.className = "sheet-number";
    number.textContent = (index + 1) + " / " + pages.length;
    strip.append(frame, number);
  });
  $("#pageCount").textContent = t(pages.length === 1 ? "preview.page" : "preview.pages", pages.length + " 页", { count: pages.length }) +
    ui(" · 标注 " + annotated + " 词", " · " + annotated + " words annotated");
  updatePreviewScale();
  canvas.scrollTop = scroll;
  updatePageNumber();
}

function applyLayoutSettings() {
  $("#fontScaleValue").textContent = $("#fontScale").value + "%";
  const settings = currentLayoutSettings();
  $(".margin-fields").hidden = $("#marginPreset").value !== "custom";
  // A chosen "custom" stays, even when the values happen to match a template.
  if ($("#layoutPreset").value !== "custom") {
    const template = Object.entries(layoutTemplates).find(([, values]) =>
      templateFields.every((id, i) => readNumber("#" + id) === values[i]));
    $("#layoutPreset").value = template?.[0] || "custom";
  }
  $("#englishSizeValue").textContent = formatPoint(settings.englishPt);
  $("#ipaSizeValue").textContent = formatPoint(settings.ipaPt);
  $("#zhSizeValue").textContent = formatPoint(settings.zhPt);
  $("#lineHeightValue").textContent = settings.lineHeight.toFixed(2);
  $("#wordSpacingValue").textContent = formatPoint(settings.wordSpacing);

  $("#customPageFields").hidden = settings.pageSize !== "custom";
  const page =
    settings.pageSize === "custom"
      ? {
          width: `${Math.max(90, Math.min(500, settings.customPageWidth || 210))}mm`,
          height: `${Math.max(120, Math.min(700, settings.customPageHeight || 297))}mm`,
        }
      : PAGE_SIZES[settings.pageSize] || PAGE_SIZES.letter;
  const canvas = $("#previewCanvas");
  canvas.style.setProperty("--english-size", `${settings.englishPt}pt`);
  canvas.style.setProperty("--ipa-size", `${settings.ipaPt}pt`);
  canvas.style.setProperty("--zh-size", `${settings.zhPt}pt`);
  canvas.style.setProperty("--line-height", settings.lineHeight.toFixed(2));
  canvas.style.setProperty("--word-spacing", `${settings.wordSpacing}pt`);
  const landscape = settings.orientation === "landscape";
  canvas.style.setProperty("--page-width", landscape ? page.height : page.width);
  canvas.style.setProperty("--page-height", landscape ? page.width : page.height);
  canvas.style.setProperty("--page-margin", [settings.marginTop, settings.marginRight,
    settings.marginBottom, settings.marginLeft].map(mm => mm + "mm").join(" "));
  syncDesktop();
  cancelAnimationFrame(layoutFrame);
  layoutFrame = requestAnimationFrame(reflowPreview);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function savePreviewZoom() {
  readerStore.setItem(
    PREVIEW_ZOOM_KEY,
    JSON.stringify({
      mode: state.previewZoomMode,
      percent: state.previewZoomPercent,
    }),
  );
}

function restorePreviewZoom() {
  try {
    const saved = JSON.parse(readerStore.getItem(PREVIEW_ZOOM_KEY) || "null");
    if (saved?.mode === "manual") {
      state.previewZoomMode = "manual";
      state.previewZoomPercent = clamp(Number(saved.percent) || 100, 25, 200);
    }
  } catch {
    readerStore.removeItem(PREVIEW_ZOOM_KEY);
  }
}

function updatePreviewScale() {
  const canvas = $("#previewCanvas");
  const page = canvas.querySelector(".preview-page");
  const zoomValue = $("#previewZoomValue");
  // The closed menu always shows the real scale, whichever entry was chosen.
  $("#previewZoom").value = "";
  if (!page) {
    zoomValue.textContent = state.previewZoomMode === "fit" ? "100%" : `${state.previewZoomPercent}%`;
    return;
  }

  const canvasStyle = getComputedStyle(canvas);
  const horizontalPadding =
    Number.parseFloat(canvasStyle.paddingLeft) + Number.parseFloat(canvasStyle.paddingRight);
  const availableWidth = Math.max(1, canvas.clientWidth - horizontalPadding - 2);
  const fitScale = clamp(availableWidth / Math.max(1, page.offsetWidth), 0.25, 2);
  const scale =
    state.previewZoomMode === "fit"
      ? fitScale
      : clamp(state.previewZoomPercent / 100, 0.25, 2);
  const paper = getComputedStyle(page);
  const width = Math.ceil(parseFloat(paper.width) * scale);
  const height = Math.ceil(parseFloat(paper.height) * scale);
  canvas.querySelectorAll(".sheet-frame").forEach(frame => {
    frame.style.width = width + "px";
    frame.style.height = height + "px";
    frame.firstElementChild.style.transform = "scale(" + scale + ")";
  });
  // Give narrower sheets room to move in both directions without changing print geometry.
  const strip = canvas.querySelector(".paper-strip");
  const travel = Math.max(64, (availableWidth - width) / 2);
  strip.style.width = Math.ceil(Math.max(width, availableWidth + travel * 2)) + "px";
  const limit = canvas.scrollWidth - canvas.clientWidth;
  canvas.scrollLeft = Math.round(limit * panPosition);
  syncPan();
  state.displayScale = scale;
  const effectivePercent = Math.round(scale * 100);
  zoomValue.textContent = `${effectivePercent}%`;
  $("#previewZoomOutBtn").disabled = effectivePercent <= 25;
  $("#previewZoomInBtn").disabled = effectivePercent >= 200;
}

function setPreviewZoom(percent) {
  state.previewZoomMode = "manual";
  state.previewZoomPercent = clamp(Math.round(percent / 5) * 5, 25, 200);
  savePreviewZoom();
  updatePreviewScale();
}

function stepPreviewZoom(direction) {
  const page = $("#previewCanvas").querySelector(".preview-page");
  const current = page
    ? Math.round((state.displayScale || 1) * 100)
    : state.previewZoomPercent;
  setPreviewZoom(current + direction * 10);
}

function fitPreviewWidth() {
  panPosition = 0.5;
  state.previewZoomMode = "fit";
  savePreviewZoom();
  updatePreviewScale();
}

function togglePreviewFocus(force) {
  const root = document.documentElement;
  const active = typeof force === "boolean" ? force : !root.classList.contains("preview-focus");
  root.classList.toggle("preview-focus", active);
  $("#previewFocusBtn").classList.toggle("active", active);
  $("#previewFocusBtn").setAttribute("aria-pressed", String(active));
  $("#previewFocusLabel").textContent = active
    ? t("preview.exitFocus", "退出放大")
    : t("preview.focus", "放大查看");
  requestAnimationFrame(updatePreviewScale);
}

const EDITOR_SHARE = [25, 70];

function setEditorShare(percent, persist = false) {
  state.editorShare = clamp(percent, ...EDITOR_SHARE);
  $("#workspace").style.setProperty("--editor-share", state.editorShare + "fr");
  $("#workspace").style.setProperty("--preview-share", 100 - state.editorShare + "fr");
  $("#paneResizer").setAttribute("aria-valuenow", String(Math.round(state.editorShare)));
  if (persist) readerStore.setItem(PANE_LAYOUT_KEY, String(state.editorShare));
  requestAnimationFrame(updatePreviewScale);
}

function wirePaneResizer() {
  const handle = $("#paneResizer");
  const current = () => {
    const left = $(".editor").getBoundingClientRect().width;
    return 100 * left / (left + $(".preview-panel").getBoundingClientRect().width);
  };
  const saved = Number.parseFloat(readerStore.getItem(PANE_LAYOUT_KEY));
  if (Number.isFinite(saved)) setEditorShare(saved);
  handle.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    state.paneDrag = true;
    handle.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  handle.addEventListener("pointermove", event => {
    if (!state.paneDrag) return;
    const left = $(".editor").getBoundingClientRect().left;
    const right = $(".preview-panel").getBoundingClientRect().right;
    setEditorShare(100 * (event.clientX - left) / (right - left));
  });
  const finish = () => {
    if (!state.paneDrag) return;
    state.paneDrag = false;
    setEditorShare(current(), true);
  };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) handle.addEventListener(type, finish);
  handle.addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    setEditorShare(current() + (event.key === "ArrowLeft" ? -2 : 2), true);
  });
  handle.addEventListener("dblclick", () => {
    readerStore.removeItem(PANE_LAYOUT_KEY);
    state.editorShare = null;
    $("#workspace").style.removeProperty("--editor-share");
    $("#workspace").style.removeProperty("--preview-share");
    requestAnimationFrame(updatePreviewScale);
    showToast("已恢复默认栏宽");
  });
}

function requestPayload(article) {
  return {
    article,
    title: $("#title").value,
    grade: $("#grade").value,
    targetLanguage: "zh-Hans",
    annotateUnknown: true,
    contextGloss: $("#contextGloss").checked,
    ...currentLayoutSettings(),
  };
}

function selectedInterfaceLanguageName(locale = window.YujieI18n?.getLocale?.()) {
  const select = $("#interfaceLanguage");
  const option = Array.from(select.options).find((item) => item.value === locale);
  return option?.textContent?.trim() || locale || "";
}

function setInterfaceLanguageStatus(key, fallback, locale) {
  const status = $("#interfaceLanguageStatus");
  if (!status) return;
  status.removeAttribute("title");
  const language = selectedInterfaceLanguageName(locale);
  status.textContent = t(key, fallback.replace("{language}", language), { language });
}

function refreshInterfaceLanguageStatus({ failed = false, locale } = {}) {
  const i18n = window.YujieI18n;
  const activeLocale = i18n?.getLocale?.() || "zh-Hans";
  const displayLocale = locale || activeLocale;
  const language = selectedInterfaceLanguageName(displayLocale);
  if (failed) {
    setInterfaceLanguageStatus(
      "uiLanguage.failed",
      `此版本未包含${language}界面，已继续使用当前界面。`,
      displayLocale,
    );
  } else if (i18n?.isBuiltInLocale?.(activeLocale)) {
    setInterfaceLanguageStatus(
      "uiLanguage.base",
      "全部可选界面语言均已内置，可离线即时切换。",
      locale,
    );
  } else if (!i18n?.isLocaleLoaded?.(activeLocale)) {
    setInterfaceLanguageStatus(
      "uiLanguage.failed",
      `此版本未包含${language}界面，已继续使用当前界面。`,
      displayLocale,
    );
  } else {
    setInterfaceLanguageStatus(
      "uiLanguage.ready",
      `${language}界面已内置并就绪。`,
      activeLocale,
    );
  }
}

function refreshLocaleDependentUi() {
  updateGradeOptions();
  updateGrade();
  updateArticleState();
  applyTheme(document.documentElement.dataset.theme || "light");
  setDocxBusy(state.docxBusy);
  setPdfBusy(state.pdfBusy);
  $("#pdfBtn").disabled = $("#docxBtn").disabled = state.pdfBusy || state.docxBusy;
  refreshPreviewLocaleStatus();
  state.editorTools?.refreshLocale?.();
  syncDesktop();
}

function setPreviewEmpty() {
  clearTimeout(state.previewTimer);
  state.previewSource = "";
  state.previewState = "waiting";
  $("#previewStatus").removeAttribute("title");
  $("#jumpPage").value = 1;
  $("#jumpPage").disabled = true;
  $(".jump-control").hidden = true;
  state.previewMissingCount = 0;
  $("#previewStatus").textContent = t("preview.waiting", "等待文章");
  const emptyState = document.createElement("div");
  emptyState.className = "preview-empty-state";
  emptyState.textContent = t("preview.empty", "粘贴英文文章后自动生成预览");
  $("#previewCanvas").replaceChildren(emptyState);
  panPosition = 0.5;
  syncPan();
  applyLayoutSettings();
}

function setPreviewHtml(html, missingCount, missingWords) {
  $("#previewStatus").title = (missingWords || []).slice(0, 60).join(", ");
  state.previewState = "ready";
  state.previewMissingCount = missingCount;
  state.previewSource = html;
  $("#previewStatus").textContent = missingCount
    ? t("preview.missing", `${missingCount} 个未收录词`, { count: missingCount })
    : t("preview.ready", "预览已生成");
  applyLayoutSettings();
}

function refreshPreviewLocaleStatus() {
  if (state.previewState === "waiting") {
    $("#previewStatus").textContent = t("preview.waiting", "等待文章");
    const emptyState = $("#previewCanvas").querySelector(".preview-empty-state");
    if (emptyState) {
      emptyState.textContent = t("preview.empty", "粘贴英文文章后自动生成预览");
    }
  } else if (state.previewState === "updating") {
    $("#previewStatus").textContent = t("preview.updating", "更新中...");
  } else if (state.previewState === "failed") {
    $("#previewStatus").textContent = t("preview.failed", "预览失败");
  } else {
    $("#previewStatus").textContent = state.previewMissingCount
      ? t("preview.missing", `${state.previewMissingCount} 个未收录词`, {
          count: state.previewMissingCount,
        })
      : t("preview.ready", "预览已生成");
  }
  updatePreviewScale();
}

function schedulePreview() {
  clearTimeout(state.previewTimer);
  const article = $("#article").value.trim();
  if (!article) {
    setPreviewEmpty();
    return;
  }
  state.previewState = "updating";
  $("#paragraphTools").hidden = true;
  $("#previewStatus").textContent = t("preview.updating", "更新中...");
  state.previewTimer = setTimeout(refreshPreview, 320);
}

async function refreshPreview() {
  if (state.previewBusy) {
    state.previewQueued = true;
    return;
  }
  const article = $("#article").value.trim();
  if (!article) {
    setPreviewEmpty();
    return;
  }
  state.previewBusy = true;
  try {
    const response = await fetch("/api/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestPayload(article)),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "预览生成失败");
    if ($("#article").value.trim() === article) setPreviewHtml(data.html, data.missingCount || 0, data.missingWords);
    contextShown = data.contextPending;
    if (data.contextPending) watchContext();
  } catch (error) {
    state.previewState = "failed";
    $("#previewStatus").textContent = t("preview.failed", "预览失败");
    showToast(error.message || "预览生成失败");
  } finally {
    state.previewBusy = false;
    if (state.previewQueued) {
      state.previewQueued = false;
      schedulePreview();
    }
  }
}

// Definitions chosen by the local model arrive after the first preview.
const CONTEXT_KEY = "yujie-context-gloss";
let contextTimer = 0;
let contextShown = 0;
let contextRefreshed = 0;
let contextStatus = null;
let contextWasDownloading = false;

function showContextStatus() {
  const data = contextStatus;
  if (!data) return;
  const on = $("#contextGloss").checked;
  const downloading = data.state === "downloading";
  const notes = {
    missing: ui("先使用本地词典。下载模型（约 1.4 GB，只需一次）后，会按整句意思选释义，断网也能用。",
      "Using the dictionary for now. Download the model once (about 1.4 GB) to choose definitions by sentence, even offline."),
    downloading: data.percent >= 100 ? ui("正在校验下载的文件…", "Checking the download…")
      : ui(`正在下载模型 ${data.percent}%，可以继续使用。`, `Downloading the model: ${data.percent}%. You can keep working.`),
    starting: ui("正在启动本地模型…", "Starting the local model…"),
    working: ui(`正在按句子优化释义，还剩 ${data.remaining} 个词。`, `Improving definitions: ${data.remaining} words left.`),
    ready: ui("释义由本机模型按句子选择，文章不会上传。", "Definitions are chosen on this computer. Articles are not uploaded."),
    "low-memory": ui("可用内存不足，暂用本地词典。关闭一些程序后修改文章即可重试。",
      "Not enough free memory, so the dictionary is used. Close some programs, then edit the article to retry."),
    failed: ui("本地模型暂不可用，已改用本地词典。", "The local model is unavailable, so the dictionary is used. ") + (data.error || ""),
  };
  $("#contextNote").textContent = on || downloading ? notes[data.state] || "" : ui("只使用本地词典。", "Using the dictionary only.");
  const button = $("#contextDownload");
  button.hidden = !on || data.installed || downloading;
  button.textContent = data.state === "failed" ? ui("重试下载", "Retry download") : ui("下载模型", "Download model");
  syncDesktop();
}

async function watchContext() {
  clearTimeout(contextTimer);
  contextTimer = 0;
  try {
    const response = await fetch("/api/context");
    contextStatus = await response.json();
  } catch { return; }
  showContextStatus();
  const { state: phase, remaining } = contextStatus;
  if (contextWasDownloading && phase === "ready") schedulePreview();
  contextWasDownloading = phase === "downloading";
  const busy = phase === "starting" || phase === "working";
  // Refresh now and then while words arrive, and once at the end.
  const arrived = remaining < contextShown;
  if (contextShown && (phase === "ready" || (busy && arrived && Date.now() - contextRefreshed > 4000))) {
    contextRefreshed = Date.now();
    contextShown = 0;
    refreshPreview();
    if (phase === "ready") return;
  }
  if (busy || phase === "downloading") contextTimer = setTimeout(watchContext, 800);
}

function wireContext() {
  const toggle = $("#contextGloss");
  toggle.checked = readerStore.getItem(CONTEXT_KEY) !== "off";
  toggle.addEventListener("change", () => {
    readerStore.setItem(CONTEXT_KEY, toggle.checked ? "on" : "off");
    showContextStatus();
    schedulePreview();
  });
  $("#contextDownload").onclick = async () => {
    try {
      await fetch("/api/context/download", { method: "POST" });
    } catch { /* The next status check reports it. */ }
    watchContext();
  };
  document.addEventListener("yujie:localechange", showContextStatus);
}

// The voice that speaks words without a recording.
let speechTimer = 0;
let speechStatus = null;

function showSpeechStatus() {
  const data = speechStatus;
  if (!data) return;
  const notes = {
    missing: ui("很多单词没有真人录音。下载 AI 语音（约 122 MB，只需一次）后，可以在本机合成英式和美式发音。",
      "Many words have no recording. Download the AI voice once (about 122 MB) to hear them in UK and US English."),
    downloading: data.percent >= 100 ? ui("正在校验语音文件…", "Checking the voice files…")
      : ui(`正在下载 AI 语音 ${data.percent}%，可以继续使用。`, `Downloading the AI voice: ${data.percent}%. You can keep working.`),
    ready: ui("没有真人录音的单词由本机 AI 语音朗读。", "An AI voice on this computer speaks words without a recording."),
    failed: ui("AI 语音下载失败。", "The AI voice was not downloaded. ") + (data.error || ""),
  };
  $("#speechNote").textContent = notes[data.state] || "";
  const button = $("#speechDownload");
  button.hidden = data.state !== "missing" && data.state !== "failed";
  button.textContent = data.state === "failed" ? ui("重试下载", "Retry download") : ui("下载 AI 语音", "Download AI voice");
  syncDesktop();
}

window.watchSpeech = async (action = "check") => {
  clearTimeout(speechTimer);
  try {
    const response = await fetch("/api/speech/" + action, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    });
    speechStatus = await response.json();
  } catch { return; }
  showSpeechStatus();
  if (speechStatus.state === "downloading") speechTimer = setTimeout(window.watchSpeech, 800);
};

function wireSpeech() {
  $("#speechDownload").onclick = () => window.watchSpeech("download");
  document.addEventListener("yujie:localechange", showSpeechStatus);
  window.watchSpeech();
}

function suggestedFilename(format) {
  const first = $("#article").value.split("\n").find(line => line.trim() && line.trim() !== "[[分页]]") || "";
  const name = ($("#title").value.trim() || first.trim())
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").slice(0, 80).replace(/[. ]+$/, "").trim();
  return (name || ui("精读文章", "Reading")) + "." + format;
}

// Replies from the native save dialog and file copy, keyed by format.
const desktopReplies = {};
window.desktopExport = (format, reply) => {
  const resolve = desktopReplies[format];
  delete desktopReplies[format];
  resolve?.(reply);
};
function askDesktop(format, message) {
  return new Promise(resolve => {
    desktopReplies[format] = resolve;
    window.ipc.postMessage(message);
  });
}

// Asks where to save before anything is generated. Returns null when canceled.
async function chooseDestination(format) {
  const name = suggestedFilename(format);
  if (window.__CPUI_HOST__) {
    const reply = await askDesktop(format, "export-choose:" + format + ":" + name);
    if (reply.error) throw new Error(reply.error);
    return reply.ok ? {
      async save(data) {
        const saved = await askDesktop(format, "export-save:" + format + ":" + data.filename);
        if (!saved.ok) throw new Error(saved.error);
        return saved.path;
      },
    } : null;
  }
  if (window.showSaveFilePicker) {
    const mime = format === "pdf" ? "application/pdf"
      : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    let handle;
    try {
      handle = await window.showSaveFilePicker({ id: "reader-export", suggestedName: name,
        types: [{ description: format.toUpperCase(), accept: { [mime]: ["." + format] } }] });
    } catch (error) {
      if (error.name === "AbortError") return null;
      throw error;
    }
    return {
      async save(data) {
        const file = await fetch(data.downloadUrl);
        if (!file.ok) throw new Error(ui("文件读取失败", "Unable to read file"));
        const stream = await handle.createWritable();
        await stream.write(await file.blob());
        await stream.close();
        return handle.name;
      },
    };
  }
  return {
    async save(data) {
      const link = document.createElement("a");
      const response = await fetch(data.downloadUrl);
      if (!response.ok) throw Error("Download failed");
      link.href = URL.createObjectURL(await response.blob());
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      return name;
    },
  };
}

async function generateFile(format) {
  if (state.pdfBusy || state.docxBusy) return;
  const article = $("#article").value.trim();
  if (!article) {
    showToast("请先粘贴英文文章");
    $("#article").focus();
    return;
  }

  const label = format === "pdf" ? "PDF" : "Word";
  const setBusy = format === "pdf" ? setPdfBusy : setDocxBusy;
  setBusy(true);
  $("#resultCard").hidden = true;
  try {
    const destination = await chooseDestination(format);
    if (!destination) {
      showToast("已取消导出");
      return;
    }
    const response = await fetch(`/api/generate-${format}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestPayload(article)),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) {
      throw new Error(data.error || t("output.generateFailed", `${label} 生成失败`, { format: label }));
    }
    const path = await destination.save(data);
    $("#resultTitle").textContent = t("output.generatedTitle", `${label} 已生成`, { format: label });
    const waiting = data.contextPending && ["starting", "working"].includes(contextStatus?.state)
      ? ui(`。有 ${data.contextPending} 个词的释义还在优化，完成后可重新导出`, `. ${data.contextPending} definitions are still being improved. Export again when done`) : "";
    const saved = t("output.savedDesktop", `已保存到 ${path}`, { path }) + waiting;
    $("#resultMeta").textContent = data.missingCount
      ? saved + ui(`。${data.missingCount} 个未收录词保持原文。`, `. ${data.missingCount} words were not found and remain unchanged.`)
      : saved;
    $(".result-actions").hidden = !window.__CPUI_HOST__;
    $("#openFile").onclick = () => window.ipc.postMessage("open-file:" + format);
    $("#openFolder").onclick = () => window.ipc.postMessage("open-folder:" + format);
    $("#resultCard").hidden = false;
  } catch (error) {
    showToast(error.message || t("output.failed", `${label} 输出失败`, { format: label }));
  } finally {
    setBusy(false);
  }
}

const ui = (zh, en) => window.YujieI18n?.getLocale() === "en" ? en : zh;
const templateFields = ["englishSize", "ipaSize", "zhSize", "lineHeight", "wordSpacing"];
const layoutTemplates = {
  compact: [12, 8, 8, 1.9, 0],
  standard: [14, 9, 9, 2.15, 0],
  large: [16, 11, 11, 2.2, 0],
  extra: [20, 14, 14, 2.3, 0],
};

function useTemplate(name) {
  const values = layoutTemplates[name];
  if (!values) {
    $(".advanced").open = true;
    if (!window.__CPUI_HOST__) $("#englishSize").focus();
    return;
  }
  $("#layoutPreset").value = name;
  templateFields.forEach((id, i) => { $("#" + id).value = values[i]; });
  $("#fontScale").value = 100;
  applyLayoutSettings();
  state.editorTools?.notifyFieldsChanged();
}

function updatePageNumber() {
  const canvas = $("#previewCanvas");
  const jump = $("#jumpPage");
  if (document.activeElement === jump) return;
  const first = canvas.querySelector(".sheet-frame");
  const next = first?.nextElementSibling?.nextElementSibling;
  const step = next ? next.offsetTop - first.offsetTop : 0;
  jump.value = step ? clamp(1 + Math.round(canvas.scrollTop / step), 1, Number(jump.max)) : 1;
}

function breakRange(text, start) {
  const before = text.slice(0, start);
  const marker = /(?:^|\n)[ \t]*\[\[分页\]\][ \t]*\n$/.exec(before);
  return marker ? start - marker[0].length + (marker[0].startsWith("\n") ? 1 : 0) : start;
}

function togglePageBreak(start) {
  const article = $("#article");
  const text = article.value;
  const from = breakRange(text, start);
  const remove = from !== start;
  if (!remove && ((!text.slice(0, start).trim() && !$("#title").value.trim()) ||
      !text.slice(start).trim() || text.slice(start).split("\n")[0].trim() === "[[分页]]")) {
    showToast(ui("请选择需要另起一页的正文段落", "Choose a body paragraph to move to a new page."));
    return;
  }
  const marker = remove ? "" : "[[分页]]\n";
  state.editorTools.setText(text.slice(0, from) + marker + text.slice(start));
  article.setSelectionRange(from + marker.length, from + marker.length);
  showToast(remove ? ui("已取消分页", "Page break removed") : ui("已插入分页", "Page break inserted"));
}

function insertBreak() {
  const article = $("#article");
  togglePageBreak(article.value.slice(0, article.selectionStart).lastIndexOf("\n") + 1);
  article.focus();
}

function wirePageTools() {
  const canvas = $("#previewCanvas");
  const tools = $("#paragraphTools");
  const jump = $("#jumpPage");
  let start;
  const hide = () => { tools.hidden = true; };
  canvas.addEventListener("scroll", () => { hide(); updatePageNumber(); });
  jump.addEventListener("change", () => {
    const page = clamp(Math.round(Number(jump.value)), 1, Number(jump.max));
    jump.value = page;
    const frame = $$(".sheet-frame")[page - 1];
    if (frame) canvas.scrollTop += frame.getBoundingClientRect().top - canvas.getBoundingClientRect().top - 8;
  });
  jump.addEventListener("keydown", event => { if (event.key === "Enter") jump.blur(); });
  canvas.addEventListener("pointerover", event => {
    const line = event.target.closest(".preview-line[data-start]");
    if (!line || state.previewState !== "ready" || event.buttons) return;
    if (!tools.hidden && start === Number(line.dataset.start)) return;
    start = Number(line.dataset.start);
    if (!Number.isInteger(start)) return hide();
    const rect = line.getBoundingClientRect();
    const bounds = canvas.getBoundingClientRect();
    const hasBreak = breakRange($("#article").value, start) !== start;
    $("#toggleBreak").hidden = !hasBreak && !$("#article").value.slice(0, start).trim() && !$("#title").value.trim();
    $("#toggleBreak").textContent = hasBreak ? ui("取消分页", "Remove break") : ui("段前分页", "Break before");
    tools.hidden = false;
    tools.style.left = Math.max(4, bounds.right - tools.offsetWidth - 12) + "px";
    tools.style.top = Math.max(4, Math.min(bounds.bottom - tools.offsetHeight, rect.top - tools.offsetHeight)) + "px";
  });
  document.addEventListener("pointerover", event => {
    if (!canvas.contains(event.target) && !tools.contains(event.target)) hide();
  });
  document.addEventListener("keydown", event => { if (event.key === "Escape") hide(); });
  $("#toggleBreak").onclick = () => {
    hide();
    if (state.previewState === "ready") togglePageBreak(start);
  };
  $("#locateText").onclick = () => {
    hide();
    const article = $("#article");
    const end = article.value.indexOf("\n", start);
    article.focus();
    article.setSelectionRange(start, end < 0 ? article.value.length : end);
    article.dispatchEvent(new Event("select"));
  };
  $("#showMargins").onchange = event => canvas.classList.toggle("guides", event.target.checked);
  $("#layoutPreset").onchange = event => useTemplate(event.target.value);
  $("#showMargins").addEventListener("change", syncDesktop);
  $("#resetLayout").onclick = () => {
    $("#showMargins").checked = false;
    canvas.classList.remove("guides");
    $("#pageSize").value = "a4";
    $("#orientation").value = "portrait";
    $("#marginPreset").value = "20";
    $$(".margin-fields input").forEach(input => { input.value = 20; });
    useTemplate("standard");
  };
}

let panPosition = 0.5;

function syncPan() {
  const canvas = $("#previewCanvas");
  const slider = $("#panSlider");
  const limit = Math.max(0, canvas.scrollWidth - canvas.clientWidth);
  if (limit) panPosition = canvas.scrollLeft / limit;
  slider.disabled = !limit;
  slider.max = limit || 100;
  slider.value = limit ? canvas.scrollLeft : 50;
  $("#panLeft").disabled = canvas.scrollLeft <= 0;
  $("#panRight").disabled = canvas.scrollLeft >= limit;
}

function wirePreviewPan() {
  $("#panSlider").oninput = event => { $("#previewCanvas").scrollLeft = Number(event.target.value); };
  $("#panSlider").ondblclick = () => { panPosition = 0.5; updatePreviewScale(); };
  $("#panLeft").onclick = () => $("#previewCanvas").scrollBy({left:-80});
  $("#panRight").onclick = () => $("#previewCanvas").scrollBy({left:80});
  $("#previewCanvas").addEventListener("scroll", syncPan);
  syncPan();
  const canvas = $("#previewCanvas");
  canvas.addEventListener("wheel", event => {
    if (!event.shiftKey || event.deltaX || canvas.scrollWidth <= canvas.clientWidth) return;
    event.preventDefault();
    canvas.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : 1);
  }, { passive: false });
  let drag;
  let suppressClick = false;
  canvas.addEventListener("pointerdown", event => {
    suppressClick = false;
    if (event.pointerType !== "mouse" || event.button !== 0 || event.altKey ||
        canvas.scrollWidth <= canvas.clientWidth || !event.target.closest(".sheet-frame")) return;
    drag = { id: event.pointerId, x: event.clientX, left: canvas.scrollLeft };
  });
  canvas.addEventListener("pointermove", event => {
    if (!drag || drag.id !== event.pointerId) return;
    if (!(event.buttons & 1)) { drag = null; return; }
    const distance = drag.x - event.clientX;
    if (!suppressClick && Math.abs(distance) < 5) return;
    if (!suppressClick) {
      canvas.setPointerCapture(event.pointerId);
      window.getSelection()?.removeAllRanges();
      canvas.classList.add("panning");
      suppressClick = true;
    }
    canvas.scrollLeft = drag.left + distance;
  });
  const finish = () => { drag = null; canvas.classList.remove("panning"); };
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    canvas.addEventListener(type, finish);
  }
  canvas.addEventListener("click", event => {
    if (suppressClick) event.stopImmediatePropagation();
    suppressClick = false;
  }, true);
}

function preparePrint() {
  document.getElementById("printRoot")?.remove();
  const canvas = $("#previewCanvas");
  if (state.previewState !== "ready") return;
  const root = document.createElement("div");
  root.id = "printRoot";
  root.style.cssText = canvas.style.cssText;
  const width = canvas.style.getPropertyValue("--page-width");
  const height = canvas.style.getPropertyValue("--page-height");
  const sheet = document.querySelector('link[rel="stylesheet"]').sheet;
  const print = Array.from(sheet.cssRules).find(rule => rule.conditionText === "print");
  const page = Array.from(print.cssRules).find(rule => rule.type === CSSRule.PAGE_RULE);
  page.style.setProperty("size", width + " " + height);
  canvas.querySelectorAll(".preview-page").forEach(paper => {
    const copy = paper.cloneNode(true);
    copy.style.transform = "none";
    root.append(copy);
  });
  document.body.append(root);
}

function wireEvents() {
  window.addEventListener("beforeprint", preparePrint);
  window.addEventListener("afterprint", () => $("#printRoot")?.remove());
  wireExportMenu();
  wirePreviewPan();
  wirePageTools();
  $("#themeBtn").addEventListener("click", toggleTheme);
  $("#demoBtn").addEventListener("click", loadDemo);
  $("#clearBtn").addEventListener("click", clearAll);
  $("#confirmNewArticle").onclick = () => {
    $("#newArticleDialog").close();
    startNewArticle();
  };
  $("#discardOnClose").onclick = async () => {
    $("#saveFailureDialog").inert = true;
    let timer;
    try {
      await Promise.race([
        state.editorTools.discardRecovery(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Recovery deletion timed out")), 1000);
        }),
      ]);
    } catch (error) {
      console.warn("Could not discard recovery copy before closing", error);
    } finally {
      clearTimeout(timer);
      window.ipc.postMessage("close:discard");
    }
  };
  $("#interfaceLanguage").addEventListener("change", () => {
    const select = $("#interfaceLanguage");
    const language = selectedInterfaceLanguageName(select.value);
    setInterfaceLanguageStatus(
      "uiLanguage.loading",
      `正在切换至${language}界面…`,
      select.value,
    );
  });
  document.addEventListener("yujie:localechange", (event) => {
    $("#interfaceLanguage").disabled = false;
    refreshLocaleDependentUi();
    applyLayoutSettings();
    refreshInterfaceLanguageStatus({
      failed: event.detail?.loaded === false,
      locale: event.detail?.requestedLocale,
    });
  });
  $("#closeResult").onclick = () => { $("#resultCard").hidden = true; };
  $("#article").addEventListener("input", () => {
    updateArticleState();
    schedulePreview();
  });
  $("#previewZoomOutBtn").addEventListener("click", () => stepPreviewZoom(-1));
  $("#previewZoomInBtn").addEventListener("click", () => stepPreviewZoom(1));
  $("#previewZoom").addEventListener("change", event => {
    const choice = event.target.value;
    if (choice === "fit") fitPreviewWidth();
    else setPreviewZoom(Number(choice));
  });
  $("#previewFocusBtn").addEventListener("click", () => togglePreviewFocus());
  wirePaneResizer();

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && document.documentElement.classList.contains("preview-focus")) {
      togglePreviewFocus(false);
    }
  });
  $("#title").addEventListener("input", () => { updateArticleState(); schedulePreview(); });
  $("#grade").addEventListener("change", () => {
    updateGrade();
    schedulePreview();
  });
  window.addEventListener("resize", updatePreviewScale);
  window.visualViewport?.addEventListener("resize", updatePreviewScale);
  if ("ResizeObserver" in window) {
    state.previewResizeObserver = new ResizeObserver(updatePreviewScale);
    state.previewResizeObserver.observe($("#previewCanvas"));
  }
  $("#marginPreset").addEventListener("input", event => {
    if (event.target.value === "custom") return applyLayoutSettings();
    $$(".margin-fields input").forEach(input => { input.value = event.target.value; });
    applyLayoutSettings();
  });
  $$(".margin-fields input").forEach(input => {
    input.addEventListener("input", () => { $("#marginPreset").value = "custom"; });
    input.addEventListener("change", () => { input.value = clamp(Number(input.value), 0, 35); });
  });
  $$(".settings input[type=range], .margin-fields input, #orientation, #pageSize, #customPageWidth, #customPageHeight").forEach((control) => {
    control.addEventListener("input", applyLayoutSettings);
    control.addEventListener("change", applyLayoutSettings);
  });
}

async function boot() {
  await window.YujieI18n?.ready?.();
  window.YujieI18n?.applyDocument?.();
  $("#interfaceLanguage").value = window.YujieI18n?.getLocale?.() || "zh-Hans";
  if (window.__CPUI_HOST__) {
    document.documentElement.classList.add("cpui-host");
    const observer = new MutationObserver(syncDesktop);
    document.querySelectorAll("dialog").forEach(dialog => observer.observe(dialog, {attributes:true, attributeFilter:["open"]}));
  }
  applyTheme(readerStore.getItem("cijing-theme") || "light");
  restorePreviewZoom();
  wireEvents();
  wireContext();
  wireSpeech();
  if (!window.CijingEditorTools) {
    throw new Error("编辑工具加载失败");
  }
  state.editorTools = window.CijingEditorTools.init({
    showToast,
    insertBreak,
    // Titles in the history use the same model as the definitions, and the same switch.
    modelReady: () => $("#contextGloss").checked && Boolean(contextStatus?.installed)
      && !["starting", "working", "downloading"].includes(contextStatus.state),
    onRestore() {
      updateArticleState();
      updateGrade();
      applyLayoutSettings();
      schedulePreview();
    },
  });
  applyLayoutSettings();
  await loadProfiles();
  wireTour();
  const { restored, allowTour } = await state.editorTools.openBlank();
  state.draftReady = true;
  document.querySelector("main").inert = false;
  updateArticleState();
  if (restored) {
    updateGrade();
    applyLayoutSettings();
  }
  refreshInterfaceLanguageStatus();
  schedulePreview();
  syncDesktop();
  watchContext();
  if (allowTour) window.YujieTour.openOnFirstStart();
}

// Never overwrite a previous draft with the blank form while profiles load.
window.flushDraftForClose = () => {
  if (!window.__CPUI_HOST__) return;
  if ($("#saveFailureDialog").inert) return;
  const saved = state.draftReady && state.editorTools.saveNow();
  window.ipc.postMessage(saved ? "close:saved" : "close:failed");
  if (!saved && !$("#saveFailureDialog").open) $("#saveFailureDialog").showModal();
};

boot().catch(window.storageUnavailable);
