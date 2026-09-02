"use client";

import { useEffect, useState } from "react";
import { airflowCopy } from "./airflow-copy";
import styles from "./airflow.module.css";

type Locale = keyof typeof airflowCopy;
const LOCALE_STORAGE_KEY = "jack-mao-portfolio-locale";

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? "").replace(/\/$/, "");
const portfolioHome = `${basePath}/`;
const publicAsset = (pathname: string) => `${basePath}${pathname}`;

const portableUrl =
  "https://github.com/zkmaojack/FlowLab-2D/releases/download/v0.1.1/FlowLab-2D.exe";
const installerUrl =
  "https://github.com/zkmaojack/FlowLab-2D/releases/download/v0.1.1/FlowLab-2D-Setup-x64.exe";
const releaseUrl =
  "https://github.com/zkmaojack/FlowLab-2D/releases/tag/v0.1.1";
const sourceUrl = "https://github.com/zkmaojack/FlowLab-2D";

export default function AirflowClient() {
  const [locale, setLocale] = useState<Locale>("zh");
  const [localeReady, setLocaleReady] = useState(false);
  const text = airflowCopy[locale];

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      let preferred: Locale = window.navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
      try {
        const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
        if (saved === "zh" || saved === "en") preferred = saved;
      } catch {
        // Browser language remains available when storage is blocked.
      }
      setLocale(preferred);
      setLocaleReady(true);
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!localeReady) return;
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // Language switching still works without persistent browser storage.
    }
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
    document.title = text.documentTitle;
    document.querySelector('meta[name="description"]')?.setAttribute("content", text.description);
  }, [locale, localeReady, text.documentTitle, text.description]);

  return (
    <div className={styles.flowPage} lang={locale === "zh" ? "zh-CN" : "en"}>
      <a className={styles.flowSkipLink} href="#flow-main">
        {text.skip}
      </a>

      <header className={styles.flowHeader}>
        <a
          className={styles.flowBrand}
          href={portfolioHome}
          aria-label={text.homeLabel}
        >
          <span className={styles.flowBrandMark}>
            <img
              src={publicAsset("/flowlab-logo.svg")}
              width="40"
              height="40"
              alt=""
            />
          </span>
          <span className={styles.flowBrandCopy}>
            <strong>FlowLab 2D</strong>
            <small>REAL-TIME FLOW LAB</small>
          </span>
        </a>

        <nav className={styles.flowNav} aria-label={text.navLabel}>
          <a href="#capabilities">{text.capabilitiesNav}</a>
          <a href="#workflow">{text.workflowNav}</a>
          <a href="#download">{text.downloadNav}</a>
        </nav>

        <div className={styles.flowHeaderActions}>
          <div className={styles.flowLocaleSwitch} role="group" aria-label={text.languageLabel}>
            <button type="button" lang="zh-CN" aria-label="切换到中文" aria-pressed={locale === "zh"} onClick={() => setLocale("zh")}>中文</button>
            <button type="button" lang="en" aria-label="Switch to English" aria-pressed={locale === "en"} onClick={() => setLocale("en")}>EN</button>
          </div>
          <a className={styles.flowHomeLink} href={portfolioHome} aria-label={text.homeLabel}>
            <span aria-hidden="true">←</span>
            <span>{text.home}</span>
          </a>
        </div>
      </header>

      <main id="flow-main">
        <section className={styles.flowHero} aria-labelledby="flow-hero-title">
          <div className={styles.flowGrid} aria-hidden="true" />
          <div className={styles.flowHeroCopy}>
            <div className={styles.flowKicker}>
              <span className={styles.flowLiveDot} aria-hidden="true" />
              <span>FLOWLAB 2D · VERSION 0.1.1</span>
            </div>

            <h1 id="flow-hero-title">
              {text.heroFirst}
              <span>{text.heroAccent}</span>
            </h1>
            <p className={styles.flowHeroLead}>
              {text.heroLead}
            </p>
            <p className={styles.flowHeroEnglish}>
              Shape the boundary. Watch the flow. Build intuition.
            </p>

            <div className={styles.flowHeroActions}>
              <a
                className={styles.flowPrimaryButton}
                href={installerUrl}
                aria-label={text.installerLabel}
              >
                <span>
                  <small>WINDOWS 10 / 11 · X64</small>
                  <strong>{text.downloadInstaller}</strong>
                </span>
                <b aria-hidden="true">↓</b>
              </a>
              <a
                className={styles.flowSecondaryButton}
                href={sourceUrl}
                target="_blank"
                rel="noreferrer"
              >
                {text.viewSource}
                <span aria-hidden="true">↗</span>
              </a>
            </div>

            <ul className={styles.flowHeroFacts} aria-label={text.factsLabel}>
              {text.facts.map((fact) => <li key={fact}>{fact}</li>)}
            </ul>
          </div>

          <div className={styles.flowHeroVisual}>
            <figure className={styles.flowScreen}>
              <div className={styles.flowScreenBar} aria-hidden="true">
                <div className={styles.flowWindowDots}>
                  <i />
                  <i />
                  <i />
                </div>
                <span>LIVE SIMULATION / VELOCITY FIELD</span>
                <b>60 FPS</b>
              </div>
              <div className={styles.flowScreenImage}>
                <img
                  src={publicAsset("/flowlab-preview.png")}
                  width="1600"
                  height="1000"
                  alt={text.previewAlt}
                  fetchPriority="high"
                />
                <div className={styles.flowScanLine} aria-hidden="true" />
              </div>
              <figcaption>
                <span>{text.localSimulation}</span>
                <span>{text.privateByDefault}</span>
              </figcaption>
            </figure>

            <aside
              className={`${styles.flowMetricCard} ${styles.flowMetricTop}`}
              aria-label={text.probeLabel}
            >
              <span>WIND PROBE</span>
              <strong>12.4 m/s</strong>
              <small>{text.localWind}</small>
            </aside>
            <aside
              className={`${styles.flowMetricCard} ${styles.flowMetricBottom}`}
              aria-label={text.coefficientsLabel}
            >
              <span>AERO COEFFICIENTS</span>
              <div>
                <b>Cd&nbsp; 0.31</b>
                <b>Cl&nbsp; 0.08</b>
              </div>
              <small>Drag · Lift · Reynolds</small>
            </aside>
          </div>
        </section>

        <div className={styles.flowSignalStrip} aria-label={text.technologyLabel}>
          <span>D2Q9 LATTICE BOLTZMANN</span>
          <i aria-hidden="true" />
          <span>REAL-TIME VISUALIZATION</span>
          <i aria-hidden="true" />
          <span>LOCAL-FIRST DESKTOP</span>
          <i aria-hidden="true" />
          <span>BUILT FOR CURIOSITY</span>
        </div>

        <section
          className={`${styles.flowSection} ${styles.flowIntro}`}
          aria-labelledby="flow-intro-title"
        >
          <div className={styles.flowSectionEyebrow}>
            <span>01</span>
            <p>WHAT IT IS</p>
          </div>
          <div className={styles.flowIntroCopy}>
            <h2 id="flow-intro-title">
              {text.introTitle}
            </h2>
            <p>
              {text.introBody}
            </p>
          </div>
          <dl className={styles.flowStatRail}>
            <div>
              <dt>3</dt>
              <dd>{text.views}</dd>
              <small>Speed · Vorticity · Pressure</small>
            </div>
            <div>
              <dt>3+</dt>
              <dd>{text.geometries}</dd>
              <small>Cylinder · Airfoil · Car</small>
            </div>
            <div>
              <dt>100%</dt>
              <dd>{text.localRun}</dd>
              <small>Offline desktop experience</small>
            </div>
          </dl>
        </section>

        <section
          id="capabilities"
          className={`${styles.flowSection} ${styles.flowCapabilities}`}
          aria-labelledby="flow-capabilities-title"
        >
          <div className={styles.flowSectionHeading}>
            <div>
              <span className={styles.flowMiniLabel}>CAPABILITIES / 02</span>
              <h2 id="flow-capabilities-title">{text.capabilitiesTitle}</h2>
            </div>
            <p>
              {text.capabilitiesBody}
            </p>
          </div>

          <div className={styles.flowFeatureGrid}>
            {text.featureGroups.map((feature) => (
              <article className={styles.flowFeatureCard} key={feature.number}>
                <div className={styles.flowFeatureTopline}>
                  <span>{feature.number}</span>
                  <small>{feature.english}</small>
                </div>
                <h3>{feature.title}</h3>
                <p>{feature.description}</p>
                <ul aria-label={`${feature.title} · ${text.featuresLabel}`}>
                  {feature.tags.map((tag) => (
                    <li key={tag}>{tag}</li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        </section>

        <section
          id="workflow"
          className={`${styles.flowSection} ${styles.flowWorkflow}`}
          aria-labelledby="flow-workflow-title"
        >
          <div className={styles.flowWorkflowHeading}>
            <span className={styles.flowMiniLabel}>HOW IT FLOWS / 03</span>
            <h2 id="flow-workflow-title">{text.workflowTitle}</h2>
            <p>{text.workflowLead}</p>
          </div>

          <ol className={styles.flowWorkflowList}>
            {text.workflow.map((item) => (
              <li key={item.step}>
                <span className={styles.flowWorkflowNumber}>{item.step}</span>
                <div>
                  <small>{item.english}</small>
                  <h3>{item.title}</h3>
                  <p>{item.copy}</p>
                </div>
              </li>
            ))}
          </ol>

          <div className={styles.flowMethodPanel}>
            <div className={styles.flowMethodCopy}>
              <span>UNDER THE HOOD</span>
              <h3>{text.methodTitle}</h3>
              <p>
                {text.methodBody}
              </p>
            </div>
            <div className={styles.flowLattice} aria-hidden="true">
              <span className={styles.flowLatticeCenter} />
              <i />
              <i />
              <i />
              <i />
              <i />
              <i />
              <i />
              <i />
            </div>
          </div>

          <aside className={styles.flowNotice} aria-labelledby="flow-notice-title">
            <span className={styles.flowNoticeMark} aria-hidden="true">
              !
            </span>
            <div>
              <strong id="flow-notice-title">{text.noticeTitle}</strong>
              <p>
                {text.noticeBody}
              </p>
            </div>
            <small>EDUCATIONAL USE · NOT FOR ENGINEERING DECISIONS</small>
          </aside>
        </section>

        <section
          id="download"
          className={`${styles.flowSection} ${styles.flowDownload}`}
          aria-labelledby="flow-download-title"
        >
          <div className={styles.flowDownloadIntro}>
            <span className={styles.flowMiniLabel}>DOWNLOAD / 04</span>
            <h2 id="flow-download-title">{text.downloadTitle}</h2>
            <p>
              {text.downloadBody}
            </p>

            <div className={styles.flowRequirements}>
              <div>
                <span>{text.system}</span>
                <strong>Windows 10 / 11</strong>
              </div>
              <div>
                <span>{text.architecture}</span>
                <strong>x64</strong>
              </div>
              <div>
                <span>{text.runtime}</span>
                <strong>Microsoft WebView2</strong>
              </div>
            </div>
          </div>

          <div className={styles.flowDownloadPanel}>
            <a
              className={`${styles.flowDownloadCard} ${styles.flowRecommended}`}
              href={installerUrl}
              aria-label={text.installerLabel}
            >
              <div className={styles.flowDownloadIcon} aria-hidden="true">
                SETUP
              </div>
              <div className={styles.flowDownloadCopy}>
                <span>{text.recommended}</span>
                <strong>{text.windowsInstaller}</strong>
                <small>FlowLab-2D-Setup-x64.exe</small>
              </div>
              <div className={styles.flowDownloadMeta}>
                <span>3.50 MB</span>
                <b aria-hidden="true">↓</b>
              </div>
            </a>

            <a
              className={styles.flowDownloadCard}
              href={portableUrl}
              aria-label={text.portableLabel}
            >
              <div
                className={`${styles.flowDownloadIcon} ${styles.flowPortableIcon}`}
                aria-hidden="true"
              >
                EXE
              </div>
              <div className={styles.flowDownloadCopy}>
                <span>PORTABLE</span>
                <strong>{text.windowsPortable}</strong>
                <small>{text.portableFilename}</small>
              </div>
              <div className={styles.flowDownloadMeta}>
                <span>9.60 MB</span>
                <b aria-hidden="true">↓</b>
              </div>
            </a>

            <div className={styles.flowReleaseLinks}>
              <a href={releaseUrl} target="_blank" rel="noreferrer">
                {text.releaseNotes} <span aria-hidden="true">↗</span>
              </a>
              <a href={sourceUrl} target="_blank" rel="noreferrer">
                {text.githubSource} <span aria-hidden="true">↗</span>
              </a>
            </div>

            <details className={styles.flowSecurity}>
              <summary>{text.securityTitle}</summary>
              <div>
                <p>
                  {text.securityBody}
                </p>
                <span>{text.installer}</span>
                <code>34306BF5B1D5B7305752D698D1092C53AB5C4A855BAFB1E8AB956ABA32E37DDE</code>
                <span>{text.portable}</span>
                <code>204B6A0EFF0FF6054EFF225502466AF599C81824A6F677354ADF5A065FD741E7</code>
              </div>
            </details>
          </div>
        </section>
      </main>

      <div className={styles.flowFooter} role="contentinfo">
        <a className={styles.flowFooterBrand} href={portfolioHome}>
          <img
            src={publicAsset("/flowlab-logo.svg")}
            width="48"
            height="48"
            alt=""
          />
          <span>
            <strong>FlowLab 2D</strong>
            <small>A PROJECT BY JACK MAO</small>
          </span>
        </a>
        <p>
          {text.footerTagline}
          {locale === "zh" && <small>See the flow. Build intuition.</small>}
        </p>
        <div className={styles.flowFooterLinks}>
          <a href={portfolioHome}>{text.allProjects}</a>
          <a href={sourceUrl} target="_blank" rel="noreferrer">
            GitHub
          </a>
          <a href="#flow-main">{text.backToTop}</a>
        </div>
      </div>
    </div>
  );
}
