<div align="center">
  <img src="./assets/app-icon.png" width="84" height="84" alt="ScholarLite" />
</div>

# ScholarLite

把论文 PDF 重排成适合屏幕阅读的单栏正文。遇到一张跨栏表、一个不确定的下标，随时切回原页核对。书库、批注和阅读进度保存在本机，阅读不要求配置翻译服务或 AI 账号。

[安装与启动](#安装与启动) · [阅读与批注](#阅读与批注) · [翻译和对话](#翻译和对话) · [数据与隐私](#数据与隐私) · [开发文档](docs/README.md)

![重排后的论文正文和中文译文](assets/screenshots/hero-reflow-zh.png)

## 安装与启动

主要桌面平台是 macOS。源码开发请使用 **Node.js 24** 和 npm，安装时需要联网下载依赖及 Electron。使用 nvm 时可在项目目录运行 `nvm use`。以下命令先关闭 OpenUI 依赖的安装遥测。

```bash
git clone https://github.com/guojunjie0614-cyber/scholaread-lite.git
cd scholaread-lite
export OPENUI_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1
npm ci
npm start
```

- `npm start` 构建并启动桌面应用。macOS 的 `release/ScholarLite.app` 是指向当前项目目录的本地启动入口，不是独立安装包。移动项目后可用 `npm run app:mac` 重建。
- `npm run dev` 自动构建 Electron 主进程和预加载脚本，随后打开支持热更新的界面。修改主进程或预加载脚本后需重启。请勿直接用浏览器打开 HTML。
- 扫描件文字识别使用 macOS Vision，首次运行需要 Apple Command Line Tools。可选的公式 OCR 另需 Python 和模型文件，见[验证指南](docs/verification.md#可选的本地公式识别)。

## 阅读与批注

从书库导入 PDF、文件夹或 Zotero 文献库，可以按课题整理多级分类，在列表和卡片视图间切换。Zotero 导入只读源库，**不是双向同步**。

- 手动重复导入同一份 PDF，改了文件名也会复用原条目，只追加选中的分类。文件夹和 Zotero 的条目按来源区分，不会仅因文件内容相同而合并。
- 书库副本缺失时，只有文件摘要与原记录一致才能自动恢复。若文件已变化或旧记录没有可核对的摘要，原条目和批注会保留。需要原批注时请从备份恢复原书库；要阅读另一份文件，请点「导入 PDF」单独导入。

| 书库列表 | 书库卡片 |
| --- | --- |
| ![分类目录、期刊与进度](assets/screenshots/library-list.png) | ![论文封面与标题](assets/screenshots/library-grid.png) |

**重排模式**按阅读顺序组织正文、表格、图注、公式和算法，可调整字体与行距。**原页模式**保留原始 PDF 排版。图文交错的页面、复杂数学符号和扫描件可能出现识别误差，引用或计算前请对照原页。

初次打开长篇论文（30 页及以上）时，如果能提取可靠的正文，会先显示当前页附近的只读预览。可以先往下读，或跳到尚未排好的页面查看原页。整篇整理好后会在当前阅读位置接上，届时可在重排正文上做批注、问 AI 和翻译。重新解析已有论文时会保留上次完整的排版。

| 重排模式 | 原页模式 |
| --- | --- |
| ![重排模式下的跨栏表格](assets/screenshots/reader-table-hover.png) | ![原页双栏排版](assets/screenshots/reader-faithful-pdf.png) |

常用快捷键：`⌘O` 导入 PDF，`⌘K` / `⌘F` 搜索书库，`⌘,` 打开设置，`⌘Enter` 保存正在编辑的笔记，`Esc` 取消编辑或关闭弹窗。

## 翻译和对话

在「设置 → 翻译服务」选择提供方。各服务地址可独立修改，支持本地服务和带路径前缀的网关。切换模型后，已有译文仍可从缓存恢复；要比较效果，请选择「用当前模型重译本页」。

- OpenAI 兼容接口和 DeepSeek 可填服务根路径（如 `https://example.org/team/v1`）或完整的 `/chat/completions`、`/responses` 地址。填写密钥后自动获取模型列表，也可手动输入模型名。
- Magpie 和 Ollama 使用相应网关或本地服务地址；DeepL 和 Google 翻译填写完整翻译接口地址。
- 地址可含版本号等非敏感查询参数。密钥只填在 API Key 栏。更换协议、主机或端口后需要重新输入密钥；服务若要求重定向，请填写最终地址。除本机调试外，建议使用 HTTPS。

| 翻译设置 | 阅读外观 |
| --- | --- |
| ![选择翻译服务、模型和并发数](assets/screenshots/settings-translate-magpie.png) | ![阅读主题、字体与行距](assets/screenshots/settings-appearance.png) |

对话使用已安装并配置好的 Codex 或 Claude Code 命令行工具，连接和登录由相应工具管理，与翻译接口地址相互独立。Antigravity（`agy`）暂未启用。可把选区或图片加入对话，也可以用交互图表查看回答中的数据。**本机启动命令行工具不等于本机推理**，实际联网方式和费用取决于选用的服务。

![论文旁的对话与引用](assets/screenshots/reader-chat-panel.png)

## 数据与隐私

- macOS 数据目录是 `~/Library/Application Support/ScholarLite/`。`library/` 保存导入的 PDF 副本，`library.db` 保存文献、批注、进度、缓存及对话等数据，`config.json` 可能包含服务密钥。备份前退出应用，复制整个目录并妥善保管。不要将配置、书库、附件或含论文正文的调试报告提交到 Git。
- 导入时可能用 DOI 或 arXiv 标识符联网补全文献资料；按标题检索时会把查询发给元数据服务。翻译会把待译内容交给所选服务。
- **论文对话**的输入框下方可选材料范围。首次不自动附全文；选中文字后默认附选段所在原文块和同页前后各一块，即使圈出的是译文。图表操作附上裁图和对应图注。要讨论整篇，请选择「论文全文」或点击「梳理论文思路」。**普通对话**及「仅附加材料」只接收问题和手动附上的摘录、图片等，不自动补论文正文。
- 同范围追问会接续对话历史。切换材料范围或在论文对话中选取新段落时，使用新的模型上下文，不回放旧范围的消息和图片；已发给服务的内容无法撤回。快捷解读不会发送未提交的草稿或其附件。
- 回答下的「原文摘录」只表示该句与本次发送的文字逐字匹配，**不代表回答正确**。点击摘录定位原段，点「原页」核对 PDF。重新解析后定位不唯一时只打开原页，不猜测具体段落。「存为笔记」和 Markdown 导出会保留匹配的摘录与页码。图片、未经确认的公式、识别不可靠的文字等不能作为自动匹配的出处。

## 开发与许可

`npm run check` 依次执行类型检查、生成文件一致性检查、自包含回归和生产构建。单篇论文可用 `npm run inspect:reflow -- /path/to/paper.pdf` 查看分块。要比较修改前后的速度和版面质量，请使用[公开论文重排基准](docs/reflow-benchmark.md)。另见[架构与维护约定](docs/README.md)及[验证指南](docs/verification.md)。

代码采用 [MIT 许可](LICENSE)。另见[第三方组件声明](THIRD_PARTY_NOTICES.md)和[内置字体来源及许可](renderer/src/assets/fonts/README.md)。可选模型权重、服务和论文按各自的许可与条款使用。
