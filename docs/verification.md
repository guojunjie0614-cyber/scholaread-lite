# 验证指南

## 从干净的工作目录开始

使用 [Node.js 24](../.nvmrc)，在仓库根目录运行：

```bash
export OPENUI_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1
npm ci
npm run test:dev
npm run check
```

- 安装前在当前终端设置上述环境变量。锁定的 `@openuidev/lang-core` 会运行安装脚本；仅让 npm 离线使用缓存并不会关闭它的遥测。CI 使用相同设置，保留 Electron 和 esbuild 的安装与校验。
- `test:dev` 在 Linux / macOS 上启动真实 Vite 和 Electron 构建脚本，用探针代替最后的桌面进程。验证主进程、预加载脚本和 PDF 检查线程三个入口、开发 CSP、退出码、端口释放和端口占用。需要本机 5273 端口空闲；**不能替代桌面验收**。
- `check` 执行严格 TypeScript 检查、可视化提示一致性检查、自包含测试及生产构建，并用内存中的测试 PDF 验证构建后的检查线程能读取标题。可单独运行 `npm test`。新增无参数回归放在 `tests/*.mjs`，需外部输入的工具不要让默认套件自动调用。
- macOS 上，`npm test` 必须通过真实 Vision 识别和扫描页重排，首次编译需要 Swift 工具链。其他平台只验证明确的“不支持”错误，并用固定识别结果测试 PDF 栅格化、坐标映射和阅读顺序；日志会注明未运行 Vision。跨平台测试通过不等于已验证 macOS 原生功能。
- `npm run build` 产生 `dist-electron/` 和 `dist/`。macOS 可继续运行 `node scripts/create-mac-app.mjs`，检查本地应用包、符号链接、图标及临时签名。这不是 Developer ID 签名、公证或独立发行验证。

## 离线桌面回归

Linux 上安装 Electron 所需的系统库，执行完上面的生产构建后，再运行：

```bash
npm run test:startup
npm run test:reader
```

两者都使用隔离的临时目录和无界面 Electron，不读取个人书库。前者故意不注入预加载脚本，验证生产页面显示恢复提示而不是白屏；后者使用受控的阅读器输入，验证 Chromium 的实际布局、进度恢复及交互。它们不覆盖桌面单实例锁、系统菜单、真实账号或 macOS 原生识别。

## 真实论文与质量检查

若要复现性能测量，优先使用[公开论文重排基准](reflow-benchmark.md)。下载需显式传入 `--download`。已有样本时直接运行 `npm run bench:reflow -- --corpus /path/to/public-pdfs --runs 3` 即可离线核对哈希、质量检查及计时；不要将此基准与下方需自备特定论文的标注集混用。

以下命令只读取明确指定的输入，不会自动打开个人数据库。报告和分块可能包含论文原文，请保存在仓库以外。

```bash
# 任意单篇；省略第二个参数时只在终端展示分块
npm run inspect:reflow -- /path/to/paper.pdf /path/to/new-blocks.json

# 固定标注集，按需追加 --only <id> 或 --role dev|holdout|regression
npm run test:corpus -- --library /path/to/labelled-pdfs

# 专项验收：需要与此脚本对应的两篇论文、独立基线和未创建的输出目录
npm run test:conference -- isscc.pdf iotj.pdf iotj-before.json new-output-dir
```

[固定标注清单](../tests/fixtures/corpus-acceptance.json)列出文件名、编号、图表标签和已知缺口。PDF 本身不随项目分发。`dev` 用于调试，`holdout` 只验证不调参，`regression` 防止已有能力回退。默认缺文件即失败；显式 `--allow-missing` 可用于不完整的子集，但零匹配、零实际检查、解析失败或无分块仍应失败。不要把子集结果当作全量验收。

[会议图版测试](../tests/conference-acceptance.mjs)针对特定 ISSCC 图版（14.5.1–14.5.7）及 IoTJ 表注，使用独立绘图边界和裁片比对。IoTJ 基线应来自可信版本对同一 PDF 的导出，不能用待测版本覆盖基线。它不是通用的 PDF 质量评分器。

## 可选的本地公式识别

确认允许下载相关依赖及模型后，使用 `uv` 安装 Python 3.11 环境和 pix2tex 权重，再传入本地公式图片：

```bash
sh scripts/setup-formula-ocr.sh
node tests/formula-ocr.mjs /path/to/formula.png
```

此项不在默认测试中。文字 OCR、公式识别和原文裁图是三条独立路径；检查 LaTeX 结果时必须对照原图，不能只检查语法。

## 桌面发布前

使用独立测试账号或临时书库，禁止使用唯一一份真实书库。至少完成以下操作并记录平台、版本、输入与结果：

1. 从干净安装运行 `npm start`，导入单栏、双栏、中文、扫描件和含跨栏图表的 PDF。检查首个可读页面、整篇完成时间、峰值内存及错误恢复；冷启动与热缓存分开计时。
2. 在窄栏与大字号下对照原页。检查上下标、公式编号、跨栏表、图注与相邻正文是否完整且不重复。新增已知缺口时写明论文、页码、影响和复现方式。
3. 在同一页继续滚动、快速切换论文、关闭后重开，检查页码、模式、段落位置和批注。模拟重新解析失败，确保旧结果仍可用，笔记没有错误重锚。
4. 使用 Echo 或测试替身验证翻译、缓存、重译、取消和错误提示；用伪 CLI 验证对话、附件及权限。真实联网服务需单独授权，记录实际覆盖范围。
5. 在目标 macOS 机器启动本地应用包，验证 Vision、窗口与菜单、图标及更新后的再次启动。不要将 Linux 构建通过、单一耗时或机器检查代替人工保真评审。
