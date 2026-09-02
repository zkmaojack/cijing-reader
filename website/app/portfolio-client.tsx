"use client";

import { useEffect, useState } from "react";
import styles from "./portfolio.module.css";

type Locale = "zh" | "en";

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
const publicAsset = (pathname: string) => `${BASE_PATH}${pathname}`;
const route = (pathname: string) => `${BASE_PATH}${pathname}`;
const LOCALE_STORAGE_KEY = "jack-mao-portfolio-locale";

const links = {
  cijingDownload:
    "https://github.com/zkmaojack/cijing-reader/releases/download/v1.4.1/yujie-reader-v1.4.1-portable.zip",
  flowlabDownload:
    "https://github.com/zkmaojack/FlowLab-2D/releases/download/v0.1.1/FlowLab-2D-Setup-x64.exe",
  github: "https://github.com/zkmaojack",
};

const copy = {
  zh: {
    documentTitle: "Jack Mao · 独立作品｜语界精读 × FlowLab 2D",
    description:
      "Jack Mao 的独立软件作品集：语界精读英语学习工具与 FlowLab 2D 实时二维流体仿真工作台。",
    skip: "跳到作品",
    homeLabel: "Jack Mao 作品集首页",
    navLabel: "作品集导航",
    projectsNav: "作品",
    aboutNav: "关于",
    languageLabel: "选择网站语言",
    chineseLabel: "切换到中文",
    englishLabel: "Switch to English",
    heroLineOne: "把复杂问题，",
    heroLineTwoPrefix: "做成",
    heroAccent: "真正好用",
    heroLineTwoSuffix: "的工具。",
    heroLead:
      "我关注学习体验、科学计算与桌面软件。这里收录两件正在持续打磨的独立作品：一件帮助人读懂语言，一件帮助人看见流动。",
    portfolioSummary: "作品集摘要",
    portfolioNote: "两件作品，共同从真实使用场景出发。",
    projectsTitle: "选择一个入口",
    projectsIntro: "每个项目都有独立的介绍、功能说明与下载方式。",
    readerTitle: "把英文文章变成适合学习者的精读讲义。",
    readerBody:
      "按年级标出生词，补充多语言释义、IPA 与句段讲解，并导出 DOCX / PDF。一套为教师与学习者准备的本地优先工作流。",
    readerFeaturesLabel: "语界精读特点",
    readerFeatures: ["分级词汇", "98 种界面语言", "无需配置 API"],
    readerEnter: "进入语界精读",
    readerDownload: "下载 Windows 便携版",
    flowImageAlt: "FlowLab 2D 圆柱绕流与涡街可视化",
    flowTitle: "画出一个物体，然后实时看见空气与水如何绕过它。",
    flowBody:
      "自由绘制几何，切换速度、涡量与压力场，用探针读取风速，并观察升力、阻力与流态变化。面向教学与概念比较的二维流体工作台。",
    flowFeaturesLabel: "FlowLab 2D 特点",
    flowFeatures: ["实时流场", "自由绘制障碍物", "离线桌面版"],
    flowEnter: "进入 FlowLab 2D",
    flowDownload: "下载安装版",
    aboutTitle: "软件不仅要能运行，也应该让人愿意继续使用。",
    aboutBody:
      "从界面、交互到发布包，我把每件作品都当作完整产品来做。这里不会只陈列概念图；你可以进入项目，了解它，也可以直接下载使用。",
  },
  en: {
    documentTitle: "Jack Mao · Selected Works | Yujie Reader × FlowLab 2D",
    description:
      "Independent software by Jack Mao: Yujie Reader for close reading and FlowLab 2D for real-time fluid simulation.",
    skip: "Skip to projects",
    homeLabel: "Jack Mao portfolio home",
    navLabel: "Portfolio navigation",
    projectsNav: "Projects",
    aboutNav: "About",
    languageLabel: "Choose website language",
    chineseLabel: "切换到中文",
    englishLabel: "Switch to English",
    heroLineOne: "Turn complex problems ",
    heroLineTwoPrefix: "into ",
    heroAccent: "truly useful",
    heroLineTwoSuffix: " tools.",
    heroLead:
      "I focus on learning experiences, scientific computing, and desktop software. This portfolio features two independent projects in continuous development: one helps people understand language, the other helps people see flow.",
    portfolioSummary: "Portfolio summary",
    portfolioNote: "Two projects, both rooted in real-world use cases.",
    projectsTitle: "Choose a project",
    projectsIntro: "Each project has its own story, feature guide, and download.",
    readerTitle: "Turn English articles into close-reading guides for learners.",
    readerBody:
      "Highlight vocabulary by grade level, add multilingual definitions, IPA, and passage notes, then export to DOCX or PDF. A local-first workflow designed for teachers and learners.",
    readerFeaturesLabel: "Yujie Reader features",
    readerFeatures: ["Graded vocabulary", "98 interface languages", "No API setup required"],
    readerEnter: "Explore Yujie Reader",
    readerDownload: "Download for Windows",
    flowImageAlt: "FlowLab 2D visualization of flow and vortex shedding around a cylinder",
    flowTitle: "Draw an object, then watch air and water flow around it in real time.",
    flowBody:
      "Draw any geometry, switch between velocity, vorticity, and pressure fields, probe wind speed, and observe lift, drag, and flow-state changes. A 2D fluid workbench for teaching and conceptual comparison.",
    flowFeaturesLabel: "FlowLab 2D features",
    flowFeatures: ["Real-time flow fields", "Freeform obstacles", "Offline desktop app"],
    flowEnter: "Explore FlowLab 2D",
    flowDownload: "Download installer",
    aboutTitle: "Software should not just run. It should invite people to keep using it.",
    aboutBody:
      "From interface and interaction to the release package, I treat every project as a complete product. These are more than concept images: explore each project, learn how it works, or download it and start using it.",
  },
} as const;

function getPreferredLocale(): Locale {
  try {
    const savedLocale = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (savedLocale === "zh" || savedLocale === "en") return savedLocale;
  } catch {
    // Continue with the browser language when storage is unavailable.
  }

  return window.navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export default function PortfolioClient() {
  const [locale, setLocale] = useState<Locale>("zh");
  const [localeReady, setLocaleReady] = useState(false);
  const text = copy[locale];

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setLocale(getPreferredLocale());
      setLocaleReady(true);
    });

    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!localeReady) return;

    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // The switch still works for this visit when storage is unavailable.
    }
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
    document.title = text.documentTitle;

    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    description?.setAttribute("content", text.description);
  }, [locale, localeReady, text.description, text.documentTitle]);

  return (
    <div className={styles.page}>
      <a className={styles.skipLink} href="#projects">
        {text.skip}
      </a>

      <header className={styles.header}>
        <a className={styles.signature} href={route("/")} aria-label={text.homeLabel}>
          <span className={styles.signatureMark}>JM</span>
          <span>
            <strong>Jack Mao</strong>
            <small>Independent builder</small>
          </span>
        </a>
        <nav className={styles.nav} aria-label={text.navLabel}>
          <a href="#projects">{text.projectsNav}</a>
          <a href="#about">{text.aboutNav}</a>
          <div className={styles.localeSwitch} role="group" aria-label={text.languageLabel}>
            <button
              className={locale === "zh" ? styles.localeActive : undefined}
              type="button"
              lang="zh-CN"
              aria-label={text.chineseLabel}
              aria-pressed={locale === "zh"}
              onClick={() => setLocale("zh")}
            >
              中文
            </button>
            <button
              className={locale === "en" ? styles.localeActive : undefined}
              type="button"
              lang="en"
              aria-label={text.englishLabel}
              aria-pressed={locale === "en"}
              onClick={() => setLocale("en")}
            >
              EN
            </button>
          </div>
          <a href={links.github} target="_blank" rel="noreferrer">
            GitHub <span aria-hidden="true">↗</span>
          </a>
        </nav>
      </header>

      <main key={locale} className={styles.localeContent}>
        <section className={styles.hero} aria-labelledby="portfolio-title">
          <div className={styles.heroCopy}>
            <p className={styles.eyebrow}>
              <span>Selected works</span>
              <i aria-hidden="true" />
              2026
            </p>
            <h1 id="portfolio-title">
              {text.heroLineOne}
              <br />
              {text.heroLineTwoPrefix}<span>{text.heroAccent}</span>{text.heroLineTwoSuffix}
            </h1>
            <p className={styles.heroLead}>{text.heroLead}</p>
          </div>

          <aside className={styles.heroNote} aria-label={text.portfolioSummary}>
            <span className={styles.noteIndex}>02</span>
            <p>{text.portfolioNote}</p>
            <div className={styles.noteMeta}>
              <span>Windows</span>
              <span>Local-first</span>
              <span>Built with care</span>
            </div>
          </aside>
        </section>

        <section className={styles.projects} id="projects" aria-labelledby="projects-title">
          <div className={styles.sectionHead}>
            <span>01 / Selected projects</span>
            <h2 id="projects-title">{text.projectsTitle}</h2>
            <p>{text.projectsIntro}</p>
          </div>

          <div className={styles.projectGrid}>
            <article className={`${styles.projectCard} ${styles.readerCard}`}>
              <div className={styles.cardTopline}>
                <span>01 · Learning tool</span>
                <span>v1.4.1</span>
              </div>

              <div className={styles.readerVisual} aria-hidden="true">
                <div className={styles.readerChrome}>
                  <span />
                  <span />
                  <span />
                  <b>CIJING READER</b>
                </div>
                <div className={styles.readerPaper}>
                  <small>THE TEA ROSE · CLOSE READING</small>
                  <strong>Words become a map.</strong>
                  <p>
                    A weathered gate opened into a <mark>delicate</mark> garden, where every sentence
                    carried a little more meaning.
                  </p>
                  <div className={styles.wordNote}>
                    <b>delicate</b>
                    <span>/ˈdel.ɪ.kət/ · 精致的；娇嫩的</span>
                  </div>
                </div>
              </div>

              <div className={styles.cardCopy}>
                <div>
                  <img src={publicAsset("/yujie-logo.png")} alt="" width="54" height="54" />
                  <span>语界精读 · Yujie Reader</span>
                </div>
                <h3>{text.readerTitle}</h3>
                <p>{text.readerBody}</p>
                <ul aria-label={text.readerFeaturesLabel}>
                  {text.readerFeatures.map((feature) => <li key={feature}>{feature}</li>)}
                </ul>
              </div>

              <div className={styles.cardActions}>
                <a className={styles.primaryAction} href={route("/cijing/")}>
                  {text.readerEnter} <span aria-hidden="true">→</span>
                </a>
                <a href={links.cijingDownload}>{text.readerDownload} <span aria-hidden="true">↘</span></a>
              </div>
            </article>

            <article className={`${styles.projectCard} ${styles.flowCard}`}>
              <div className={styles.cardTopline}>
                <span>02 · Simulation tool</span>
                <span>v0.1.1</span>
              </div>

              <div className={styles.flowVisual}>
                <img src={publicAsset("/flowlab-preview.png")} alt={text.flowImageAlt} />
                <div className={styles.flowReadout} aria-hidden="true">
                  <span>Re</span>
                  <b>18,240</b>
                  <i>LIVE · 60 Hz</i>
                </div>
              </div>

              <div className={styles.cardCopy}>
                <div>
                  <img src={publicAsset("/flowlab-logo.svg")} alt="" width="54" height="54" />
                  <span>FlowLab 2D · CFD / Live</span>
                </div>
                <h3>{text.flowTitle}</h3>
                <p>{text.flowBody}</p>
                <ul aria-label={text.flowFeaturesLabel}>
                  {text.flowFeatures.map((feature) => <li key={feature}>{feature}</li>)}
                </ul>
              </div>

              <div className={styles.cardActions}>
                <a className={styles.primaryAction} href={route("/airflow/")}>
                  {text.flowEnter} <span aria-hidden="true">→</span>
                </a>
                <a href={links.flowlabDownload}>{text.flowDownload} <span aria-hidden="true">↘</span></a>
              </div>
            </article>
          </div>
        </section>

        <section className={styles.about} id="about" aria-labelledby="about-title">
          <p>02 / About the work</p>
          <div>
            <h2 id="about-title">{text.aboutTitle}</h2>
            <p>{text.aboutBody}</p>
          </div>
        </section>
      </main>

      <div className={styles.footer} role="contentinfo">
        <div>
          <span className={styles.signatureMark}>JM</span>
          <p>
            <strong>Jack Mao</strong>
            <small>Selected independent works</small>
          </p>
        </div>
        <p>Language × Simulation × Thoughtful software</p>
        <a href={links.github} target="_blank" rel="noreferrer">
          github.com/zkmaojack <span aria-hidden="true">↗</span>
        </a>
      </div>
    </div>
  );
}
