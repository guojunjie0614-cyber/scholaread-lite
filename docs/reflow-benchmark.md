# 公开论文重排基准

这组检查使用 7 篇可公开下载的原生 PDF，共 221 页。它覆盖双栏顺序、跨页附录、中英双语摘要、叠印字、图表、旋转坐标轴、公式与长文档。论文不随项目分发，来源、SHA-256 和逐页核对点见 [样本清单](../tests/fixtures/public-reflow.json)。

## 运行

安装锁定依赖后，在仓库根目录执行。建议把 PDF 和报告放在仓库外：

```sh
export OPENUI_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1
npm ci
CORPUS="$HOME/ScholarLite-benchmark"
# 仅首次联网：从 arXiv 和 ACL Anthology 下载缺失的原稿，并做一轮检查。
npm run bench:reflow -- --corpus "$CORPUS" --download --runs 1

# 此后离线运行。stdout 为 JSON，进度和异常写入 stderr。
npm run --silent bench:reflow -- --corpus "$CORPUS" --runs 3 > "$CORPUS/report.json"

# 只复查某一篇。
npm run bench:reflow -- --corpus "$CORPUS" --paper bert --runs 1
```

- 默认不联网。也可以按清单手动下载并命名为 `<id>.pdf`。不访问书库、API 密钥或模型。
- `--runs` 为每篇重复次数（1–50，默认 3）。每次都在独立 Node 进程中重新加载相同字节，使用 PDF.js 的 Node 版本，开启图表保留。
- 缺文件、空样本、哈希不符、解析失败、质量检查失败或多次重排的块哈希不一致，均返回非零状态。若上游替换了文件，先核对出版版本与页面，再更新清单。程序不会覆盖已有 PDF。

## 如何比较

- `loadMs` 从调用 `getDocument` 到取得文档；`analyzeMs` 为完整的 `analyzeDocument`，含惰性解码、文字及绘图指令提取；`totalMs` 是两者合计。每篇的 `medianMs` 为各次 `totalMs` 的中位数。进程启动、构建、文件读取、摘要计算、质量校验、数据库写入和界面渲染均不计入。
- `heapUsed` 是分析结束时的 JS 堆快照（字节），不是峰值；`maxRssKiB` 是该子进程截至此时的常驻内存高水位（KiB），包含 Node、PDF.js、原生分配和读入文件的开销。
- 先检查 `issues`。除块、裁图、文字范围及页码有效性外，按阅读顺序核对正文片段；被误归类为参考文献、公式或回退图像的段落不能通过。指定的裁图必须覆盖原稿中选定的区域。清单内矩形为 PDF.js 在比例 1 下、左上角为原点的 `[左, 上, 右, 下]` 坐标。
- 在相同硬件、Node、依赖版本和并发条件下交替运行基线与候选版本。仅优化性能时，应逐篇核对未归一化的 `outputSha256`（以固定文献 ID `sample` 对原始块数组执行 `JSON.stringify` 后计算）。有意纠正版面时，须复核差异及原页，不能仅凭提速接受输出变化。

基准是固定回归样本，不是总体识别准确率。它不测扫描件 OCR、不证明所有公式/表格都完整，也不代表 Electron 的首次打开、滚动或恢复阅读进度。桌面体验须另测。
