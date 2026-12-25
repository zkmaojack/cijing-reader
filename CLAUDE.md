# 语界精读协作说明

本文件供 Codex 与 Claude Opus 5.6 异步协作。开始工作前先看用户最新要求、git status、git diff 和 README.md，保留已有未提交改动。文档列的是目标和验收依据，实际完成情况以源码和测试为准。

## 当前版本 2.0.1（保存修复待 Claude 独立复测）

36e1920 经 Claude 复测通过。后续修复了“放弃修改并关闭”后应急副本重新出现的问题。关闭前暂停保存，等待删除事务完成，报错或超过 1 秒仍关闭，此时副本可能保留。下方 tests/tour-recovery.mjs 现为 5/5，新增放弃后重启、删除报错、删除超时。cargo test --offline 34/34。已重新运行 tools/build-installer.ps1，请 Claude 复测最新提交并重新扫描新包，之前的扫描结果仅适用于旧包。

Codex 在 0033946 后修改 assets/web/app.js、editor-tools.js 和 tour.js，引导打开前先保存，失败则提示并取消。启动归档失败保留原文，跳过自动引导。草稿主存储写入失败时尝试在同源 IndexedDB 保存一份应急副本，重启取较新版本，主存储恢复后清理。应急写入完成前强退、磁盘完全写满或端口变化时无法保证恢复。

复测请串行运行，避免与安装测试争用端口。Codex 已通过 cargo fmt -- --check、cargo test --offline（34/34）、四个 JS 文件的 node --check，以及以下命令。

~~~powershell
$env:CARGO_TARGET_DIR="$PWD/target/claude-ui"
cargo build --release --offline
node tests/tour-recovery.mjs
node tests/preview-pan/desktop/tour.mjs
~~~

新增测试 2/2 通过，模拟草稿配额不足后等待应急副本写入，再强制终止隔离副本并从历史恢复标题和正文。另测历史写入失败时不自动引导。原引导测试 13/13 通过。请 Claude 独立复测、检查安装程序和扫描，等待用户同意再合并或发布。更新按钮待用户确认分工。

由 Claude 完成。以下内容与本文其他段落冲突时，以本节为准。旧版本的程序、源码备份和交付记录已清理，需要时查 git 历史。

用户已确认的决定，不要改回：

- 取消所有手动标注，包括高亮、批注、词条、词汇管理、自定义标注词和未收录词编辑。保留年级、自动音标和中文释义、点击单词查词与发音。
- 点击导出先弹出系统保存窗口，再生成文件。不写入 output，关闭软件时删除 output 中由旧版导出的文件。
- 释义结合文章，使用免费的本机模型，文章不离开电脑。最低配置为 8 GB 内存、核显。模型只保留低档 Hy-MT3-1.8B Q4_K_M，不做中、高档。
- 安装程序使用 CPUI，用户可选择安装位置和是否下载模型。
- 每次打开都是空白页，上次的文章进入历史，避免别人看到。年级和排版设置保留。
- 示例文章是波音 777-300ER 介绍（assets/data/demo.txt），只在点“示例”或引导时出现。首次打开显示操作引导。

实现：

- src/desktop.rs：CPUI 操作栏和设置面板在 WebView 旁边。历史和确认框是网页 dialog，因为原生弹窗会被 WebView 盖住。消息：网页到原生 state:<JSON>、export-choose、export-save、open-file、open-folder、close:saved|failed|discard；原生到网页 window.desktopSet、window.desktopExport。
- assets/web/tour.js：操作引导，共 15 步。期间用示例文章替换编辑区，editor-tools.js 的 paused 停止保存，结束后还原。操作栏和设置面板是原生的，由 state 消息的 tour 字段（view、actions、reading、layout、paper）通知 desktop.rs 标出。
- editor-tools.js 的 openBlank：启动时把草稿放进历史，存不进历史时仍显示原文章，避免丢失。
- src/main.rs：导出先写入系统临时目录，保存后删除。clean_exports 只删除名称符合旧版导出格式的文件。
- src/profile.rs：草稿固定存在 %LOCALAPPDATA%/YujieReader/WebView2。首次启动复制程序旁最近使用的 *.exe.WebView2 草稿，原文件夹不动。同一数据目录只开一个窗口。草稿仍与端口绑定，8765 被其他程序占用时会看不到。--native 和 --legacy-host 窗口没有接入固定位置。
- src/models.rs：模型的地址、大小、校验、下载和删除，软件与安装程序共用。两个模型来源先测速再选。更换模型时同时改 src/local_ai.rs 的缓存文件名和 licenses/hy-mt/。
- src/local_ai.rs、src/gloss.rs：先由词典按词性和搭配选义项（assets/data/forms.tsv、senses.tsv，后者可直接增补），再由 llama.cpp b13708 CPU 版译整句、选词义。空闲 90 秒退出，可用内存低于 1.6 GB 不启动。缓存 glosses-hy-mt3.tsv 含文章句子，不要提交。
- installer/：payload 功能打开时是安装程序，否则是卸载程序。只写当前用户的文件夹和注册表。卸载只删除自己写入的文件，文章默认保留。
- 测试隔离：YUJIE_DATA_DIR 指定数据目录，YUJIE_SETUP_TEST 指定安装测试目录。

验证命令（先设置 $env:CARGO_TARGET_DIR="$PWD/target/claude-ui"）：

1. cargo fmt --all -- --check，cargo test --offline（34 项）
2. powershell -ExecutionPolicy Bypass -File tools/build-installer.ps1，输出在 target/claude-ui/dist
3. node tests/installer/run.mjs（22 项，含真实下载约 1.4 GB，不要与其他窗口测试同时运行，草稿与端口绑定）
4. node tests/preview-pan/run.mjs --label v2 --exe target/claude-ui/release/yujie-reader.exe（边界 120，交互与一致性 186）
5. node tests/preview-pan/ui-audit.mjs（1248 个界面状态），node tests/preview-pan/desktop/run.mjs（54 项），node tests/preview-pan/desktop/tour.mjs（引导和空白启动，13 项）
6. node tests/gloss/run.mjs --ai，node tests/preview-pan/desktop/context.mjs --download（18 项）。需要 target/local-ai/ai 中有模型和 llama 文件夹，可从已安装的 ai 文件夹复制。

释义准确率（tests/gloss，例句共 148 个）：fresh 组 38/40，new 组 39/40。这两组是规则写好后才编写的。dev 27/28、test 36/38，写词表前已看过，不能当作公平评分。

未验证：真实的 8 GB 核显电脑，Windows 10，没有 WebView2 的电脑，杀毒软件和 SmartScreen 的实际提示，实体打印机，中文输入法，跨显示器缩放，触摸，Word 中的实际显示。安装包没有代码签名。Windows Defender 曾把 2.0.1 开发版的卸载程序误报为 Bearfoos.A!ml，补上版本信息后不再报警。发布前请用 MpCmdRun -DisableRemediation 扫描安装包和 payload 中的文件。

## 用户目标

主要流程为粘贴英文文章、选择学生年级、自动标注、调整版式、导出打印。优先简化常用操作，复杂选项按需展开，保留教师精细调整排版的能力。

- 桌面程序只保留简体中文和英文界面，释义固定为简体中文，不恢复多语翻译选项或旧翻译缓存。统一使用国际音标，不再提供注音方式选择。点击单词可以查词、分别查看和播放英美发音。不得将一种口音冒充另一种，录音缺失时明确提示。在线查词只发送所查单词。
- 标题随正文，年级置顶。提供紧凑、标准、大字、超大及自定义模板，整体缩放影响打印，预览缩放仅影响屏幕。高级字号和间距按需展开。支持横竖纸张、四边页边距和恢复默认排版。
- 预览和 PDF 使用相同分页算法，普通段落尽量整段保留，长段可拆，单词和音标不拆散。支持预览中插入与取消分页、定位原文、横向拖动、跳页。底部常驻水平滑动栏，纸张窄于窗口时也可左右移动。Word 保留手动分页和独立字号。实际验证页数，避免承诺 Word 与 PDF 完全相同。
- 保留历史。清理格式与英文规范分开执行，后者会改写原文。
- 优化新建、草稿恢复、按文章浏览历史、统计、导出和打印。保护旧草稿及缓存。未取得文章样本前不要猜测用户文章的错误。用户已明确暂不处理“我的电脑消失”。
- 未经用户要求，不改官网、不发布版本、不推送远程。协作时先约定各自负责的文件和验收范围，避免覆盖其他人的修改。交接时说明已验证项、剩余问题及测试命令。

## 工程和验收

Rust 入口及 HTTP 路由、词典、DOCX、PDF 在 src/main.rs。assets/web 下 index.html、styles.css 管理界面，app.js 管理请求和版式，editor-tools.js 管理草稿和历史，i18n.js 管理中英文，pagination.js 为预览和打印共用。修改嵌入资源后必须重新编译。

运行 cargo fmt -- --check、cargo test --offline、cargo build --release --offline 和 node --check 检查修改的 JS。使用独立浏览器配置运行 target/release/yujie-reader.exe --no-open，按输出地址验证，勿操作用户正在编辑的实例。检查旧草稿、不同语言、窄窗口、长文、重复段落及标题、撤销、导出、在线和离线场景。测试产物放 target 下。不要提交用户文章、录音、凭据或构建产物。
