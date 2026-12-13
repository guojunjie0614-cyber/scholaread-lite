# 开发指南

[使用说明](../README.md) · [验证指南](verification.md) · [图标打包](../assets/ICON.md) · [组件许可](../THIRD_PARTY_NOTICES.md) · [字体许可](../renderer/src/assets/fonts/README.md)

## 运行边界

| 层 | 主要入口 | 维护约定 |
| --- | --- | --- |
| 桌面与持久化 | [main.ts](../electron/main.ts)、[ipc.ts](../electron/ipc.ts)、[db.ts](../electron/db.ts) | 主进程管理窗口、文件、SQLite、网络及外部进程。PDF 通过 `slite:` 协议按文献 ID 读取。 |
| 进程间契约 | [preload.ts](../electron/preload.ts)、[types.ts](../shared/types.ts)、[chat-types.ts](../shared/chat-types.ts) | 渲染器通过 `window.lite` 调用显式 API。新增功能须同步更新类型、预加载层和主进程参数校验；不要向页面暴露通用 IPC 或文件系统。 |
| 界面与版面分析 | [App.tsx](../renderer/src/App.tsx)、[Reader.tsx](../renderer/src/components/Reader.tsx)、[reflow/](../renderer/src/reflow/) | React 负责交互，PDF.js 提供原始文字和绘制信息。版面推断、阅读投影、译文展示应能分别测试。 |

开发服务器由 [dev.mjs](../scripts/dev.mjs) 管理，只监听 `http://localhost:5273`。端口被占用时应退出，不连接占用端口的进程。开发模式为 React Refresh 的内联引导脚本添加 nonce；生产构建使用静态 CSP，不接受任意开发服务器地址。Electron 的上下文隔离、沙箱和禁止 Node 集成应始终保持开启。

## 重排、批注与缓存

1. [分析入口](../renderer/src/reflow/analyze.ts)将文字、绘图和页面几何组织成有序块。优先确定公式、算法、图表与相邻正文的归属。裁片必须有正面积、数值有限、落在页面内；标题、注释应关联到正确的父块。边界检查见 [reflow-validation.ts](../shared/reflow-validation.ts)。
2. [行内排版](../renderer/src/reflow/inline-text.ts)维护字符顺序与二维 `mathPosition`。修改字体、字号或宽度时，选择范围仍以规范的 `Block.text` 为准。缺少可靠 Unicode 映射的字形优先保留原文裁片，不能仅凭视觉相似猜测符号。
3. 完整解析结果通过验证后，才更新持久化块与[笔记锚点](../electron/reanchor.ts)。重解析应保留人工确认的公式，无法唯一匹配的批注不能随便绑定到另一段。改变分块语义时，检查 `REFLOW_ENGINE_VERSION` 及旧缓存兼容性。
4. [翻译保护](../shared/translation-scripts.ts)为行内变量、上下标和二维数学结构生成占位符。返回时先验证完整性和顺序，再恢复样式并写缓存。翻译失败、取消、重译和命中历史缓存是不同状态，不能将未完成内容计入已完成的翻译。

源码 PDF 通常缺少可靠的语义阅读顺序；能被 KaTeX 解析也不代表数学语义正确。评估替代方案时，可参考 [PDF.js 页面接口](https://mozilla.github.io/pdf.js/api/draft/api.js.html)、[Docling 文档结构](https://docling-project.github.io/docling/concepts/docling_document/)、[MinerU 输出格式](https://opendatalab.github.io/MinerU/reference/output_files/)和 [GROBID 坐标约定](https://grobid.readthedocs.io/en/latest/Coordinates-in-PDF/)。它们不是新增依赖。引入新解析器或 OCR 后端前，应分别确认代码、模型权重及量化包的使用与分发许可，并在同一组论文上比较保真度、首屏延迟、总耗时及内存。

## 外部服务与测试隔离

- [外部书库导入](../electron/library-import.ts)只读源库；[元数据补全](../electron/metadata-backfill.ts)不得覆盖用户在解析期间编辑的字段。修改导入逻辑时至少覆盖重复导入、缺失附件、只读 WAL 及错误恢复。
- [会话存储](../electron/chat/store.ts)保留本地历史和分支；[对话服务](../electron/chat/service.ts)按范围隔离原生会话、历史和图片。[上下文](../electron/chat/context.ts)只为本轮实际附上的可靠文字生成临时编号；[出处校验](../electron/chat/answer.ts)只认末行独立的 `@sources` 数组中的编号和逐字摘录，不信任模型页码、链接或用户引用。超出预算要明确拒绝，不能静默截断。笔记快照由主进程从已完成的回答写入；旧笔记无此字段，重排后只按原页、文字和位置唯一匹配。
- [对话适配器](../electron/chat/)使用独立会话目录。不同 CLI 的权限模型不同。以 `agy` 为例，文本通过 `stream-json` 传输，图片需由受限的 `view_file` 读取并确认；缺少事件或出现额外工具要报错。更改协议时用伪 CLI 测试流式增量、取消和失败路径，默认回归不得依赖真实登录或消耗服务额度。
- [可视化组件注册表](../renderer/src/chat/visuals/library.tsx)同时约束渲染器与生成的模型提示。仅允许已注册组件，不能把模型输出当作可执行 HTML。示例仅放在 [tests/fixtures/](../tests/fixtures/)。

## 生成文件与维护

- 按[安装步骤](../README.md#安装与启动)关闭依赖的安装遥测，再用 `npm ci` 按锁文件安装。更新依赖时一起提交 `package.json` 和 `package-lock.json`，并在干净的工作目录执行[验证流程](verification.md)。构建产物、临时目录、个人配置和语料报告不入库。
- `shared/generated/` 中的两个模块属于运行时输入，普通构建不重新生成。变更组件契约后运行 `npm run generate:visual-prompt`，检查差异并提交；`npm run check:visual-prompt` 只验证，不修改文件。
- `npm run generate:lexicon` 使用 macOS 词典和 `NSSpellChecker`，结果与系统词典相关。传入 `-- --corpus /path/to/approved-pdfs` 才会读取该目录内按文件名排序的最多 160 篇 PDF，每篇最多前 20 页。仅使用有权处理的材料，审查新增词条，不要把个人书库作为默认构建输入。
- `scripts/migrate-library-tree.mjs` 是旧导入分类的迁移工具，不属于日常启动流程。退出应用并备份完整数据目录后，先执行 `node scripts/migrate-library-tree.mjs --profile /path/to/profile` 预览。核对结果后才明确追加 `--apply`，工具会先备份 SQLite。不要在唯一一份用户数据上调试。
