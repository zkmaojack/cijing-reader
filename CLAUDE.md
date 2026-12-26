# 语界精读协作说明

本文件供 Codex 与 Claude Opus 5.6 异步协作。开始工作前先看用户最新要求、git status、git diff 和 README.md，保留已有未提交改动。文档列的是目标和验收依据，实际完成情况以源码和测试为准。

## 2.0.2 统一存储（Claude 已独立复测，等待用户同意发布）

版本号已改为 2.0.2，安装包由 tools/build-installer.ps1 生成。README 的下载链接已指向 v2.0.2，必须与 Release 同时上线，不要提前合并到 main。发布后从真实的 Release 验证 2.0.1 的更新按钮。

Codex 在 f79c220 后的修复

- migration.js 给迁入的每条历史和草稿版本设置 migrated。history.js 只对新建的版本应用 30 篇、每篇 5 版和 250 万字符的上限，自动保存不能替换迁移版本。删除和清空仍生效。旧测试构建已完成迁移的库没有此标记，复测请从隔离的 2.0.1 副本开始。
- 清空历史或旧副本到期时，清理当前库目录中的 recovery-damaged-*.json。之后新产生的损坏副本按文件名中的隔离时间保留 30 天。保留活动 recovery.json 和独立的 storage.damaged-* 封存目录。
- 存储弹窗增加间距和窄屏换行，无法读取主题时跟随系统深浅色。tests/storage.mjs 增加英文深色界面间距与溢出检查。node tests/storage-risk.mjs 11/11，node tests/migration.mjs 3/3，node tests/storage.mjs --expire 8/8，cargo test --locked --offline 57/57。未改 Claude 的 storage-risk.mjs。

用户于 2026-12-25 确认以下两项要求。

1. 文章、历史版本、标题和设置保存在固定的 SQLite 数据库，端口变化不影响读取。
2. 升级迁移成功后，旧副本保留 30 天再自动删除。点“清空全部历史”时立即清理旧副本。迁移未完成时绝不清理。单篇删除不会触发旧数据重新导入。

实现和复测要点

- Codex 基于 735e753 开发。src/store.rs 使用 %LOCALAPPDATA%/YujieReader/storage/reader.db，测试用 YUJIE_DATA_DIR 隔离。应急文件为同目录 recovery.json。保留原键名和 JSON 数据格式，网页 readerStore 仅读取已提交快照。保存失败时禁止引导和安装更新，放弃修改继续等待应急副本清理，最多约 1 秒。
- 桌面 WebView2 通过 src/storage_host.rs 在内部响应 8765 到 8794 的迁移页面。assets/web/migration.js 合并 30 个来源的历史、草稿和有效应急副本，设置优先取 8765。浏览器和 --no-open 使用独立 browser-storage，不写桌面 storage 目录。无效记录和修复前的原始内容单独存放于 legacy_rejected，随旧副本清理。损坏的 recovery.json 改名保留并提示。程序启动时检查数据库完整性。
- 迁移成功的事务写入时间是 30 天的起点。启动时及运行期间每小时检查一次。清空时立即清理所有来源的旧应用键、旧应急记录，并记录清理结果。下一次创建 WebView2 前检查迁移和清理标记，清除固定配置中 Local Storage 和 IndexedDB 的残留文件，失败后重试。不会删除 2.0 之前程序旁的 *.exe.WebView2 文件夹，也不会自动清理用户显式封存的损坏库。
- 用户已同意加入“保留损坏文件并重新开始”。仅已迁移且确认 SQLite 文件损坏时显示，必须再次确认。先准备空库，再把旧目录完整改名到 storage.damaged-时间-随机数，最后换入新库。中断后从 storage.restart 继续，避免重新导入已删除的文章。被锁定或磁盘暂时不可用时不提供重建。
- 本机服务验证 Host、Origin 和每次进程启动新生成的随机令牌。POST 必须提供同源 Origin，GET 允许浏览器省略 Origin。所有 API 和导出下载均需 X-Yujie-Token。WebView2 通过启动脚本传入，命令行浏览器模式的启动地址在片段携带令牌，不要把该地址发给别人。--speech-worker 仍先于数据服务初始化。
- 先运行 cargo fmt -- --check 和 cargo test --offline。PowerShell 中设置 $env:CARGO_TARGET_DIR="$PWD/target/claude-ui"，运行 cargo build --release --offline。固定依赖和许可见 Cargo.toml、Cargo.lock、THIRD_PARTY_NOTICES.md。
- 串行运行 node tests/storage.mjs 及 node tests/storage.mjs --expire。第一个可选位置参数为从 d9a886a 源码独立编译的 2.0.1 可执行文件（本机 target/store-201.exe），第二个为新程序。使用 Node 24 内置 SQLite 在测试副本中模拟 30 天到期及真实写入错误。不要从仓库的 2.0.1/ 目录取测试程序。
- 其他更新过的测试见 tests/tour-recovery.mjs、tests/gloss/run.mjs、tests/installer/{run,update}.mjs、tests/preview-pan/{run,ui-audit}.mjs、tests/preview-pan/desktop/{app,history,run,speech,tour}.mjs。由 Claude 重新制作安装包后独立复测、扫描和准备发布。

Codex 在 d6c06ef 之后的验证（待 Claude 复测）

- node tests/storage-risk.mjs 9/9，未修改 Claude 的用例。node tests/migration.mjs 检查编号冲突、重复版本、最后一个端口的草稿、隔离记录及 Unicode。node tests/storage.mjs 和加 --expire 各 7/7，包含取消和确认重建。node tests/tour-recovery.mjs 5/5。cargo test --offline --locked 56/56。
- 增加了中英文提示，更新 tests/preview-pan/desktop/app.mjs 的错误检测。测试使用独立副本和自编文章。以下为上一轮记录，不表示本次重新跑了全部项目。

Codex 本地验证记录（2026-12-25）

- cargo fmt -- --check、cargo test --locked --offline（53/53）、cargo build --release --locked --offline 和修改过的 JS 语法检查通过。中断测试在写入完成标记后、提交前直接结束测试子进程，重启能重试且不重复导入。
- node tests/storage.mjs 和 node tests/storage.mjs --expire 各 6/6。使用上述 2.0.1 构建及自编短文，验证占用 8765 时不向占用者发请求、跨端口保留、单篇不复现、清空与到期、拒绝未授权请求、SQLite 写入失败后强退恢复、损坏库拒绝空白覆盖。到期测试只修改隔离库的迁移时间。
- node tests/tour-recovery.mjs 5/5。tests/preview-pan/desktop 下用 node 串行运行 history.mjs --ai 40/40、run.mjs 54/54、tour.mjs 13/13、speech.mjs 22/22、context.mjs 13/13。node tests/preview-pan/run.mjs --label storage-final 边界 120/120、交互 186/186。node tests/preview-pan/ui-audit.mjs 共 1392 个状态，未发现问题。node tests/gloss/run.mjs 完成词典基线评估，非模型模式不保证每个词的释义都准确。
- 未重跑安装、覆盖更新、模型下载及 Defender 扫描。未验证物理断电、真实磁盘写满、真实等待 30 天和 --legacy-host。当前不发布，不修改用户使用中的 2.0.1/ 或官网。

## 当前版本 2.0.1（用户已同意合并和发布，2026-12-25）

保存修复（36e1920、cd0094e）由 Codex 完成，Claude 已独立复测通过。更新按钮、历史页面和顶栏整合由 Claude 完成，都在 2.0.1 中。

Codex 在 dcbf063 后将 src/desktop.rs 的关闭状态拆成 Saved 和 Discarded。仅 Saved 允许启动安装程序。放弃时取消待安装任务并退出。Claude 已复测通过，tests/installer/update.mjs 中的放弃场景在修复前的版本上会失败。

Codex 复核发现的两处风险由 Claude 修复：

- history.js 的 capture：自动版本只有在旧内容几乎都还在时才合并（contains），无关短文另起一行（unrelated）。版本超过 5 个时先去掉自动版本，留下“替换前”。相同内容再次保存为“替换前”时会改掉原来的自动标记。只有尚未保存过的新文章与某一行的最新版本完全相同，才并入那一行。编辑框中选中八成以上正文后粘贴、输入或删除，都会先存一个版本。
- 2.0.2 的 forget_except 在清理前先于锁外比对。history.js 删除提交成功后只传当前编辑中的标题和正文，Rust 从 SQLite 读取其余所有历史版本，再合并保留内容。读取失败时不清理释义。

接下来（2.0.2）。官网由用户自己更新，不要改 website/ 和 zkmaojack.github.io：

1. 统一存储已由 Codex 接入，见开头的交接说明。
2. 清理没有存成历史版本的释义缓存句子。Claude 已在本地完成，请 Codex 复核，见下面 forget_except。
3. 发布 2.0.2 时，从真实的 GitHub Release 验证一次 2.0.1 的更新按钮。
4. 用户的软件装在仓库中的 2.0.1/ 文件夹，不要删除、提交或当作测试目录。

用户已选定本机 AI 语音（2026-12-25），由 Claude 接入，尚未发布：

- 真人录音优先，没有录音时才合成，按钮写明“合成语音”。英式用 bf_emma，美式用 af_heart，不得互相代替。拿不准读音的词不播放。
- src/speech.rs：读音先查 assets/data/speech.tsv，再按词尾规则推出，美式还可用 CMUdict。模型在另一个进程中运行（同一个 exe 加 --speech-worker），通过 ONNX Runtime 的 C 接口调用，空闲 90 秒退出。声音只留在内存，不写磁盘。不使用 espeak-ng（GPL）。
- src/models.rs 的 install_speech：下载约 122 MB 到 ai 文件夹，与释义模型分开。更换模型时用 tools/build-speech-data.py 重新生成 speech.tsv 和 speech-voices.bin。
- 接口：POST /api/speech（返回 WAV）、/api/speech/check、/api/speech/download。网页统一通过 fetch 附加会话令牌。
- 测试：node tests/preview-pan/desktop/speech.mjs（19 项，加 --idle 为 21 项，--only download 为 7 项）。

- 顶栏只有新建、历史、设置、导出，不要再加按钮。导出菜单是网页的 #exportMenu，因为原生菜单会被 WebView 盖住，它打开时不算 modal。语言、深浅色、引导和更新在设置面板的“软件”一栏。
- assets/web/history.js：历史的保存、列表、搜索和标题。每条记录的 doc 标明属于哪篇文章，粘贴了差别很大的正文会另算一篇。保留 30 篇、每篇 5 个版本、总长 250 万字符，没有 doc 的旧记录不受 5 个版本的限制。没有改动过的示例不保存。
- 标题、主题词和译文存在 SQLite 的 yujie-history-notes-v1，删除文章时一起删除，/api/article-info/forget 同时清理释义缓存中的句子。清空全部历史还会删除旧标注备份。关闭历史前可以撤销。
- src/local_ai.rs 的 Question：搜索优先，其次是释义，最后是标题。“结合文章选释义”关闭或没有模型时不生成标题，搜索只比较文字。

- 保存失败时不进入引导，草稿另存到独立的 recovery.json 应急副本，重启时取较新的版本。“放弃修改并关闭”会先删除副本，报错或超过 1 秒仍关闭，此时副本可能保留。应急写入完成前强退、或磁盘完全写满时无法保证恢复。
- src/update.rs：点“检查更新”后才访问 GitHub，读取本仓库最新 Release，按数字比较版本，下载 yujie-reader-v<版本>-setup.exe 并核对接口给出的 SHA256。软件中不放任何令牌。YUJIE_UPDATE_TEST 只接受 http://127.0.0.1: 开头的测试地址。
- src/desktop.rs 的 continue_update：网页确认保存后才启动安装程序并退出。保存失败或超时就取消更新，这一点与普通关闭不同。有对话框或导出时先等待。
- 安装程序 --update <文件夹>：等旧程序退出，覆盖原位置后自动打开，不重新下载模型，不补建已删除的桌面快捷方式。没有 uninstall.exe 的免安装副本会打开普通安装界面。
- 发布新版本时必须上传上述文件名的安装包，标签为 v<版本>，否则旧版收不到更新。更新时同步修改 README 开头的版本号和链接。

新增测试：node tests/preview-pan/desktop/history.mjs --ai（40 项，用真实模型，约一分半，不加 --ai 为 32 项），node tests/tour-recovery.mjs（5 项），node tests/installer/update.mjs（18 项，用本机服务器代替 GitHub）。窗口测试请串行运行。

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
- src/profile.rs 管理固定 WebView2 配置和单实例。原先从程序旁 *.exe.WebView2 复制旧配置的逻辑保留，2.0.2 桌面窗口使用固定 SQLite 数据库。
- src/models.rs：模型的地址、大小、校验、下载和删除，软件与安装程序共用。两个模型来源先测速再选。更换模型时同时改 src/local_ai.rs 的缓存文件名和 licenses/hy-mt/。
- src/local_ai.rs、src/gloss.rs：先由词典按词性和搭配选义项（assets/data/forms.tsv、senses.tsv，后者可直接增补），再由 llama.cpp b13708 CPU 版译整句、选词义。空闲 90 秒退出，可用内存低于 1.6 GB 不启动。缓存 glosses-hy-mt3.tsv 含文章句子，不要提交。
- installer/：payload 功能打开时是安装程序，否则是卸载程序。只写当前用户的文件夹和注册表。卸载只删除自己写入的文件，文章默认保留。
- 测试隔离：YUJIE_DATA_DIR 指定数据目录，YUJIE_SETUP_TEST 指定安装测试目录。

验证命令（先设置 $env:CARGO_TARGET_DIR="$PWD/target/claude-ui"）：

1. cargo fmt --all -- --check，cargo test --offline（48 项）
2. powershell -ExecutionPolicy Bypass -File tools/build-installer.ps1，输出在 target/claude-ui/dist
3. node tests/installer/run.mjs（22 项，含真实下载约 1.5 GB，不要与其他窗口测试同时运行，草稿与端口绑定）
4. node tests/preview-pan/run.mjs --label v2 --exe target/claude-ui/release/yujie-reader.exe（边界 120，交互与一致性 186）
5. node tests/preview-pan/ui-audit.mjs（1392 个界面状态），node tests/preview-pan/desktop/run.mjs（54 项），node tests/preview-pan/desktop/tour.mjs（引导和空白启动，13 项）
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
