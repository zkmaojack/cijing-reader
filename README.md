# 语界精读

<p align="center">
  <img src="assets/brand/yujie-logo-512.png" width="112" alt="语界精读 Logo">
</p>

语界精读是一款面向语言学习者的 Windows 精读工具。粘贴英文文章后，软件会根据学生年级与词汇规则标注单词，并生成适合阅读、打印和分享的排版预览。

项目网站：[zkmaojack.github.io/cijing](https://zkmaojack.github.io/cijing/)

个人作品主页：[zkmaojack.github.io](https://zkmaojack.github.io/)

## 功能

- 软件界面支持简体中文和英文，可离线切换
- 按学生年级识别和标注生词
- 释义固定为简体中文，不受界面语言影响
- 文章统一使用国际音标（IPA），简体中文释义和音标均可离线生成
- 点击预览单词或打开选词词典时，软件会将所查单词发送给 DictionaryAPI.dev，如缺少音标则向 FreeDictionaryAPI.com 补查。按词库收录情况显示英式、美式音标，可点击播放已有录音
- 预览底部可拖动水平滑动栏，即使纸张比窗口窄也可左右移动。双击滑动栏回到中央，也可使用 Shift 加滚轮或触摸滑动。按住 Alt 拖动可选择文字
- 支持实时分页、横向纸张、四边页边距、整体字号缩放。点击「段前分页」可让当前段落另起一页，删除独立的 [[分页]] 行即可取消
- 内置离线词典，可在无网络环境下使用
- 实时预览并导出 DOCX / PDF
- 支持浅色与深色主题
- 自动适配不同屏幕分辨率、系统缩放比例和窗口大小
- 支持预览缩放、放大查看和左右两栏拖拽调宽
- 支持撤销重做、查找替换、格式清理、英文规范和实时阅读统计
- 自动保存草稿并保留最近 20 个历史版本
- 点击单词查看释义、音标并播放发音

## 常用操作

- 标题在文章输入区上方。右侧先选年级，再选紧凑、标准、大字或超大模板。默认使用 A4 纵向纸张，旧草稿继续使用已保存的版式。
- 将鼠标移到预览段落上方，可以定位原文、插入或取消段前分页。多页时可输入页码跳转。页边距辅助线只在预览中显示。
- 点击预览中的单词，或在文章中右键单词，可以查词和播放发音。
- 点击「整理文章」可选择清理空格和空行，或单独执行会调整标点和大小写的英文规范。
- 点击「导出 Word」或「导出 PDF」后先选择保存位置，再生成文件，取消则不生成。软件不再向 output 文件夹写入文件，关闭时会删除其中由旧版本导出的 PDF 和 Word，其他文件不受影响。

## 下载

Windows 10/11 用户可前往 [Releases](https://github.com/zkmaojack/cijing-reader/releases/latest) 下载安装包 `yujie-reader-v2.0.0-setup.exe`。

1. 双击安装包，选择安装文件夹。只为当前用户安装，不需要管理员权限。
2. 选择是否下载本地 AI 模型（约 1.4 GB，8 GB 内存、核显即可运行）。也可以以后在软件设置里下载。
3. 更新时直接运行新的安装包，文章、历史和设置会保留。卸载可在 Windows 设置的“已安装的应用”中进行。

安装包没有代码签名，Windows 可能提示“已保护你的电脑”。请确认文件来自本仓库，并可用同一页面的 `SHA256SUMS.txt` 核对。

从旧的便携版升级时，把安装文件夹选为旧程序所在的文件夹，首次打开会带入原来的文章。旧数据不会被删除。

> 软件内嵌界面使用 Microsoft Edge WebView2（Windows 10/11 通常已内置）；DOCX
> 可直接离线生成，导出 PDF 需要电脑上已安装 Microsoft Edge 或 Google Chrome。

## Windows 桌面界面

默认使用 [CPUI](https://cpui.io/) 0.4.3 创建窗口、操作栏和设置面板。文章编辑、预览和弹窗由内嵌 WebView2 渲染，沿用浏览器模式的排版代码。需要原窗口兼容模式时可使用 `--legacy-host`。分发请包含 `licenses/cpui` 目录。

## 从源码构建

请先安装最新稳定版 Rust，然后在项目目录运行：

```powershell
cargo build --release
```

构建产物位于：

```text
target/release/yujie-reader.exe
```

生成安装包（输出到 `target/dist`）：

```powershell
powershell -ExecutionPolicy Bypass -File tools/build-installer.ps1
```

## 仓库结构

```text
assets/brand/   Logo 与 Windows 图标
assets/data/    内置离线词典和分级词表
assets/web/     软件界面与分页逻辑
src/            Rust 桌面应用、本机模型和文档导出逻辑
installer/      安装和卸载程序
tests/          界面、桌面窗口、释义和安装测试
tools/          生成安装包的脚本
website/        产品官网与 GitHub Pages 构建配置
```

## 使用说明

1. 打开语界精读。
2. 粘贴需要精读的英文文章。
3. 选择中文或英文界面和学生年级。
4. 简体中文释义与国际音标离线生成。
5. 查看预览，并导出 DOCX 或 PDF。

开发调试时如需使用浏览器界面，可通过命令行传入 `--browser`；使用
`--no-open` 可仅启动本地服务而不自动打开界面。

## 反馈

如果遇到问题或有功能建议，欢迎在仓库的 Issues 页面提交反馈。

内置词典数据的来源和许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 结合文章选释义

释义先由内置词典按词性和搭配选择。安装本地模型（腾讯混元 Hy-MT3-1.8B）后，改由它按整句意思选择，断网可用，文章不会上传。模型只用 CPU，最低配置为 8 GB 内存，不需要独立显卡，可用内存不足时自动改用词典。
