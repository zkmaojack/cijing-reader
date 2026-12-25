# 第三方数据声明

语界精读随源码和可执行文件分发以下第三方词典数据。项目自身的源代码许可不改变这些数据各自的许可条件。

## ECDICT

- 用途：`assets/data/ecdict.tsv` 和 `assets/data/forms.tsv`，用于离线英汉释义和变形还原。
- 来源：https://github.com/skywind3000/ECDICT
- 许可：MIT License

```text
MIT License

Copyright (c) 2025 Linwei

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## CMU Pronouncing Dictionary

- 用途：`assets/data/cmudict.dict`，用于离线美式英语音标生成。
- 来源：https://github.com/cmusphinx/cmudict
- 许可：

```text
Copyright (C) 1993-2015 Carnegie Mellon University. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:

1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.
   The contents of this file are deemed to be source code.
2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in
   the documentation and/or other materials provided with the
   distribution.

This work was supported in part by funding from the Defense Advanced
Research Projects Agency, the Office of Naval Research and the National
Science Foundation of the United States of America, and by member
companies of the Carnegie Mellon Sphinx Speech Consortium. We acknowledge
the contributions of many volunteers to the expansion and improvement of
this dictionary.

THIS SOFTWARE IS PROVIDED BY CARNEGIE MELLON UNIVERSITY ``AS IS'' AND
ANY EXPRESSED OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO,
THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL CARNEGIE MELLON UNIVERSITY
NOR ITS EMPLOYEES BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## 在线词典和录音

单词发音来自 [Free Dictionary API](https://dictionaryapi.dev/)，录音按词条提供的 Wikimedia Commons 原始文件页面和许可信息标注。录音由用户点击后在线播放，不随程序分发。
缺少音标时通过 [FreeDictionaryAPI.com](https://freedictionaryapi.com/) 查询 [English Wiktionary](https://en.wiktionary.org/) 的发音数据，文本适用 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)。

## CPUI

Windows 主窗口及原生操作栏使用 [CPUI 0.4.3](https://github.com/DEEIX-AI/cpui)，采用 Apache-2.0 许可。分发时请一并保留 [LICENSE](licenses/cpui/LICENSE) 和 [NOTICE](licenses/cpui/NOTICE)。

## 腾讯混元 Hy-MT3（可选下载）

- 用途：在本机按句子选择释义。模型不包含在源码和安装包中，由用户在安装时或软件内选择下载。
- 来源：https://modelscope.cn/models/Tencent-Hunyuan/Hy-MT3-1.8B-GGUF 和 https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF
- 许可：Apache License 2.0，全文见 `licenses/hy-mt/LICENSE.txt`，下载模型时会一并保存在 `ai` 文件夹。
- 声明：见 `licenses/hy-mt/NOTICE.txt`。语界精读与腾讯没有从属、赞助或认可关系。

## Kokoro-82M 和 misaki 词表

- 用途：在本机合成没有真人录音的单词发音。模型由用户选择下载。程序内含两种声音（af_heart、bf_emma）和英美读音词表，仅截取所需部分并转换格式。
- 来源：https://huggingface.co/hexgrad/Kokoro-82M 、https://huggingface.co/csukuangfj/kokoro-int8-multi-lang-v1_0 和 https://github.com/hexgrad/misaki
- 许可：Apache License 2.0，全文见 `licenses/kokoro/LICENSE.txt`，说明见 `licenses/kokoro/NOTICE.txt`，下载时会一并保存在 `ai` 文件夹。

## ONNX Runtime（可选下载）

- 用途：在本机 CPU 上运行上述语音模型。只从 sherpa-onnx v1.13.8 的发布包中取出未修改的 onnxruntime.dll，不包含 espeak-ng。
- 来源：https://github.com/microsoft/onnxruntime 和 https://github.com/k2-fsa/sherpa-onnx
- 许可：MIT License，全文见 `licenses/kokoro/NOTICE.txt`

## llama.cpp（可选下载）

- 用途：在本机 CPU 上运行上述模型，与模型一起下载。
- 来源：https://github.com/ggml-org/llama.cpp
- 许可：MIT License
