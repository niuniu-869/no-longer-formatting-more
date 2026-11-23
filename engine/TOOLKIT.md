# NLFM命令行工具包（`engine/TOOLKIT.md`）

独立排版测量引擎`nlfm`的命令行参考与子Agent操作速查。在仓库根目录可直接运行`./nlfm`，在`engine/`目录下可运行`node bin/nlfm`。所有子命令均通过文件读写数据，附加`--json`可将结构化JSON结果输出至标准输出。

## 1. 读入原稿、解析规范与装配文档

```bash
nlfm docx-format "规范或模板.docx" --json
nlfm docx-format "模板.docx" --paras 1-80 --json
nlfm ingest "论文.docx" --out read/raw.json --images read/images --json
nlfm ingest "论文.md" --out read/raw.json --json
nlfm label read/raw.json --out labels.json --pending pending.json --json
nlfm assemble read/raw.json labels.json --out doc.json --json
```

- **`docx-format`**：直接解析Word文档（`docx`与`doc`）的结构（不执行任何宏），输出页面尺寸与分节、页边距、页眉页脚、样式继承链、文档默认格式、逐段最终生效样式及来源、自动编号与大纲级别、Word批注（`comments`及其锚点段落与锚点文字）、表格、文本框及图形文字。`--paras`接收从1起始的段落序号范围。
- **`ingest`**：读取`docx`、老式`doc`或Markdown原稿，原样保留正文字符；未能解析的对象（如复杂嵌入式图形）逐处记录在返回JSON的`missed`数组中。
- **`label`与`assemble`**：`label`给出启发式初筛标签与拿不准的`pending.json`候选；合并确认后的`labels.json`传入`assemble`即可装配出标准文档模型`doc.json`。

## 2. 本机字体自动发现与诊断（`fonts`）

```bash
nlfm fonts
nlfm fonts --fonts /path/to/fonts --json
nlfm fonts --stage /tmp/nlfm-staged-fonts --json
```

- **二进制字库表核验**：扫描Windows、macOS、WSL、Linux系统字体目录及Office/WPS/TeX常见字库路径（Linux/macOS下辅以`fc-list`），用零外部依赖的二进制解析器读取`.ttf`/`.otf`/`.ttc`的OpenType `name`、`head`与`OS/2`表，自动匹配8个标准字体槽位（宋体、黑体、楷体、仿宋、`Times New Roman`、`Arial`、`Courier New`、`STIX Two Math`），并区分传统精确字库（`exact: true`）与开源兼容替代字库（如Fandol、思源、TeX Gyre、Liberation）。
- **`--fonts <目录>`**：优先从指定目录匹配字库，缺失槽位再用本机已装字库补齐。
- **`--stage <输出目录>`**：将识别出的字体以引擎标准文件名（硬链接或符号链接，跨设备时回退为复制）物化到输出目录，供`fontTableFromDir`直接按目录读取。

## 3. 测量PDF与生成页面预览图

```bash
nlfm measure sample.pdf --json
nlfm measure sample.pdf --pages 1-4,7 --json
nlfm pages sample.pdf --pages 1-4,7 --out scratch/pages --dpi 144 --sheet
```

- **`measure`**：调用`mutool`输出指定物理页码范围内每页每行的基线坐标、左右边界、字体名、字号、文本内容以及横线与图片框位置。
- **`pages`**：使用`mutool`将PDF页面渲染为PNG图片；加`--sheet`可额外合成每行4页的缩略拼图`sheet.png`。

## 4. 单页精量（`measure-page`）与局部试排（`try-page`）

拆解模板或范文某一页的版面参数时用`measure-page`；快速验证一组格式项排出来的真实几何效果时用`try-page`（10秒内完成；未传`--fonts`时先读`NLFM_FONTS`，未设环境变量则自动扫描本机字库）：

```bash
nlfm measure-page 模板.pdf --page 3
nlfm measure-page 模板.pdf --page 3 --json
nlfm try-page --items items.json
nlfm try-page --items items.json --parts 正文,一级标题,二级标题,三级标题 --out scratch/try --json
```

### `measure-page`行级字段说明

行号`n`按页面从上往下自`1`编号（填写格式项出处`source.ref.line`时使用该行号）：

| 字段 | 含义 |
|---|---|
| `n` | 当前页行号（从`1`开始） |
| `baseline` | 基线距纸张**上沿**的距离，单位`pt`（格式项中的`位置`与`上边距`均以此为准） |
| `fromBottom` | 基线距纸张下沿的距离，单位`pt`（仅供参考，切勿直接填作格式项`位置`） |
| `x0` / `x1` | 该行左端、右端距纸张左沿的距离，单位`pt` |
| `size` | 本行主体字符字号，单位`pt` |
| `font` / `family` | PDF内嵌字体原名及归一化族名（宋体、黑体、楷体、仿宋、Times New Roman、Arial、Courier New） |
| `cjk` / `latin` | 中文字符与西文/数字各自使用的字体（查`字体`看`cjk`，查`西文字体`看`latin`） |
| `bold` | 是否加粗 |
| `align` | 相对版心判定的对齐方式：`left` / `center` / `right` / `justify` |
| `text` | 该行前40个字符预览 |

页面级同时返回`width`、`height`与`column`（版心左右边界，取本页至少两行共有的最左/最右端且宽度超过半页；行数过少无法汇聚时`column.from`标为`extent`，此时`align`仅供参考，请直接核看`x0`与`x1`）。判定规则：左右均贴版心（偏差`≤1.5pt`）或右贴版心且左缩进不足4字记为`justify`；两侧各留空至少1字且中点偏离版心中线`≤3pt`记为`center`；其余右贴记为`right`、左贴记为`left`。页码越界时以退出码`1`报错并提示总页数。

### `try-page`试排说明

- `items.json`可为格式项数组或`{"items": [...]}`对象，缺失项自动从`generic-cn`按同部位同属性补齐（若已给出版心任一参数如上下边距、正文行距或每页行数，则不再自动补每页行数或下边距，避免互相冲突），补齐后先过档案合法性校验。
- `--parts`按顺序试排合成段落（默认`正文,一级标题,二级标题`；支持正文、一至四级标题、表题、表内文字、表注、表格、图、图题、图注、公式、参考文献），仅排正文流。
- `--json`输出中`parts`逐块报告以下实测字段，并附带`pdf`路径、`filled`补齐项、`warnings`与整页`measured`明细：

| 字段 | 含义 |
|---|---|
| `page` / `lines` | 所在页码与行号范围（同`measure-page`） |
| `position` | 位于页首时首行基线距纸张上沿距离（非页首不输出；正文排第一块时即对应`上边距`） |
| `gapBefore` | 与上一块同页时，上一块末行基线到本块首行基线的距离（对应段前段后量法） |
| `size` / `font` / `family` / `cjk` / `latin` / `bold` | 首行实测字号、字体与加粗状态 |
| `align` | 相对档案版心判定的对齐方式 |
| `pitch` | 块内相邻两行基线间距（单行块不输出） |
| `left` / `right` | 块的最左端与最右端坐标 |

## 5. 格式档案校验与组件词表

```bash
nlfm profile format/profile.json --json
nlfm roles --json
nlfm components --json
```

- 档案定义见`engine/src/profile.ts`：每条`items`包含`part`、`prop`、`say`、`value`、`unit`、`source`，受控词表见`PARTS`、`PROPS`、`UNITS`。
- `roles`输出块角色标签词表；`components`从源码注册表导出各部位的HTML标签、CSS类名、受控格式项、可替换固定页键名与可用元数据栏目名。
- 档案支持附加自定义样式与固定页模板（校验器禁止`<script>`标签与外部网址）：

```json
{
  "css": ".p-h1 { font-family: KaiTi !important; text-align: left !important; }",
  "pages": {
    "cover": "<h1>{{title}}</h1><p>{{author}}</p>"
  }
}
```

- **页眉内容语法**（`页眉/内容`）：写作`odd:甲,even:乙`（奇偶页相同时只写一个），取值可为`part`（所在部分标题）、`title`（论文题目）、`none`或`text:固定文字`（支持引用`{degreeLevel|硕士}`等元数据栏目，PDF与Word同步生效）。
- **前置/后置部分标题样式**：目录、英文目录、中文摘要、英文摘要、参考文献、致谢、附录的标题默认沿用一级标题样式；当单独提供`<部位>/字体|西文字体|字号|加粗|对齐`且`slot`为`title`的格式项时，渲染器与检查器均按该独立样式排版和测量（页首基线位置保持不变）。
- **字体名映射纪律**：在`css`或固定页`pages`中书写`font-family`时，请使用字体表登记的标准名称（宋体、`SimSun`、黑体、`SimHei`、楷体、`KaiTi`、仿宋、`FangSong`、`Times New Roman`、`Arial`）。未登记的系统字体可能被浏览器嵌入为Type3轮廓，提取文字层时变成康熙部首，导致交付前文字核对失败。`pages`支持`cover`/`封面`、`title-zh`/`题名页`、`title-en`/`英文题名页`、`declaration`/`声明页`，插值`{{栏目名}}`会自动做HTML转义。

## 6. 整本排版渲染与Word导出

```bash
nlfm render doc.json --profile format/profile.json --out build/out.pdf --map build/out.map.json --whole --json
nlfm export doc.json --profile format/profile.json --out build/out.docx --json
```

- 加`--whole`排整本论文（自动生成目录、奇偶页眉页码与封面声明等前置页）；不加时仅排正文流。
- `--fonts <目录>`为可选项：未传时先读环境变量`NLFM_FONTS`（若指定目录缺部分字槽则自动用本机已装字库补齐），均未设置时自动扫描本机常见字库目录。`--chrome <路径>`同理，未传时先读`NLFM_CHROME`再自动查找本机浏览器。
- `render --json`返回`text.same`（正文是否逐字一致）、`text.replacements`（自动重编号或替换静态目录的逐项记录，无替换时为空数组）、校准信息、`warnings`、`custom`自定义扩展使用记录以及块到页面基线的映射文件`map`。
- `export`生成同源可编辑Word副本，实际分页需在Word中打开复核。

## 7. 逐项格式检查（`check`）

```bash
nlfm check build/out.pdf --profile format/profile.json --map build/out.map.json --json
nlfm check foreign.pdf --profile format/profile.json --foreign --map agent-map.json --map-only --labeling agent --json
```

- 检查引擎自己排出的PDF时传入`--map`精确定位每个内容块并采用档案严格容差。
- 检查外来PDF时加`--foreign`保留外部文档容差下限；`--map-only`要求未覆盖行一律记为未识别而不靠特征猜测；`--labeling agent`标记该映射表由子Agent识别生成。外来映射表每项至少包含：

```json
{
  "id": "agent-line-1",
  "part": "正文",
  "section": "中文摘要",
  "segments": [{"page": 3, "baselines": [88.1, 111.5], "x0": 90, "x1": 505}]
}
```

（缺少`x0`/`x1`时无法量左右边界与对齐；缺少`baselines`或`part`时无法参与按部位几何测量；建议显式填写`section`如`中文摘要`、`正文`、`附录`，避免仅靠一级标题文字推断。）

## 8. 退出码速查

| 退出码 | 含义 |
|---|---|
| `0` | 执行成功（检查全部通过，或排版完成且文字逐字一致） |
| `1` | 文件缺失、档案校验不过或运行期错误 |
| `2` | 命令行参数用法错误 |
| `3` | 排版已完成，但PDF文字层与原稿逐字核对不一致 |
| `4` | 格式检查已完成，存在不通过项（`unmeasured`未测量项不计为失败） |

## 9. 出处、编号与测量细节

- **模板与范文实测出处（`ref`）**：`source.kind = 'sample'`可携带`ref: { file, page?, line? }`记录量自哪份文件第几页第几行（对应`measure-page`行号），供代码自动复量核验。
- **脚注序号与文字核对**：无论脚注序号后带空白、间距超过半字，还是紧贴正文但采用独立上标字号（`slot: 'num'`），引擎均能准确切分序号边界并逐字核对脚注正文。
- **同行字号上标与下标合并**：字号不大于本行、基线偏移介于同行容差与`0.45`倍字号之间、长度不超过12字符且紧邻正文的上标/下标会自动并入所在行（记为`script`）；若校准页因字号过大的上下标拆成独立短行，报错会直接给出针对性提示。
- **多级标题编号防误判**：编号说明中含冒号、分号、“例如”或超过16字时不作单层编号模板硬套；`全文/编号格式`写明多层规则（如`章：第一章；节：1.1；条：1.1.1`）时自动按层级拆分，含无法识别的解释文字则整条保留原稿编号。
- **目录校准诊断**：目录校准未通过时会区分三种具体原因报告：几何位置数值冲突（目录首条与标题距离不足`0.8`倍字号）、条目跨到第二页、或因字体缺字导致标题/条目未识别。
