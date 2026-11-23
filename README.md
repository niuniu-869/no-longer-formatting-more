# no-longer-formatting-more

给20页往上的长论文调格式，大概是世界上数一数二没有意义的工作。它既不锻炼脑力，也不会让人多掌握一门手艺，偏偏还要求人绷紧神经不能出一点差错；中英文双标题、中英文目录、前置罗马页码接正文阿拉伯页码、奇偶页不同页眉、跨页三线表续表头等一大堆稀奇古怪的规矩叠在一起，简直是一件**“全做对了没有任何奖励，漏掉一处就要被打回来受罚”**的天理难容的苦差事。

`no-longer-formatting-more`是跑在[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh 0.2.1-rc.2`）里的AI论文排版工作台插件。把论文原稿（支持`docx`、老式`doc`与Markdown）和学校格式规定（支持`docx`、`doc`、`pdf`、`txt`、`md`、`html`及Word批注，没有格式文件时也可直接让Agent联网搜索官方规范交你确认）交给它，Agent会自动在你的电脑上找齐本机字体并读入，一键排版渲染出可直接打印提交的**PDF定稿**与同源**Word副本**；工作台右侧铺着一块深绿裁切垫，支持**左右两页并排核对**（左边摆往届范文或前页目录，右边摆成品页与蓝色物理标尺量线），按PDF物理坐标逐项实测尺寸给你看，全文正文一个字不改。

`测试版（Beta）` · 运行于[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh 0.2.1-rc.2`） · `MIT许可证`

[排版效果画廊](#排版效果单页实测对比与整本全要素画廊) · [双包系统架构](#双包架构agent理解编排与确定性排版测量引擎) · [案例四步流程](#案例全流程一篇乱稿是怎么一步步排成定稿的) · [核心技术原理](#核心原理002pt精度与四道防幻觉铁闸) · [三种工作模式](#三种工作模式一键排完一步步来只帮我查) · [跨校实测数据](#50所公开规范跨校实测) · [怎么装怎么跑](#怎么装怎么跑) · [隐私与安全](#隐私与安全) · [已知限制](#已知限制) · [English](#english)

![从杂乱初稿到深绿裁切垫自动实测定稿](docs/screenshots/v3-hero-concept.png)
*把样式混乱的初稿与学校格式规定交进来，多Agent协同拆解细则与识别结构，由确定性代码完成排版渲染与逐页物理坐标实测，交出可直接装订提交的定稿。*

---

## 排版效果：单页实测对比与整本全要素画廊

以下全部实拍自随包附带的纯合成样例论文《城市社区图书馆借阅服务效率研究》（`engine/fixtures/sample/sample.docx`，单位`示例大学`，作者`示例作者`）：

![合成样例排版前后实测对比](docs/screenshots/v3-case-before-after.png)
*单页前后实测对比：左侧初稿含手敲省略号假目录、“正文”样式手敲加粗当标题、空格凑缩进、中西文字体混排与四框粗黑线网格表；右侧成品页经`mutool`逐项复量，基线与行距误差`≤0.02pt`，正文逐字比对100%一致。*

![整本长论文全要素排版实拍画廊](docs/screenshots/v3-full-book-gallery.png)
*整本长论文6类疑难版式实拍画廊：涵盖中英文双封面与题名页、无页码原创性及使用授权声明页、前置罗马页码中英文摘要、自动引导点双语目录、奇偶页不同页眉与跨页续表三线表、STIX居中编号公式与页末贴底脚注及悬挂缩进参考文献。*

- **告别牵一发动全身的手动调格**：自动丢弃手打省略号假目录，按成品真实页码重排带密集引导点的中英文双目录；自动衔接无页码前置定版页、大写罗马数字前置页（`I–IV`）与阿拉伯数字正文页。
- **复杂学术元素一次排准**：自动切换奇数页章名与偶数页论文名页眉，将四框网格表转为顶底线`1.50pt`、栏目线`0.75pt`的跨页续表三线表，居中排布独立数学公式并右对齐编号，当页底部自动贴底排布`0.50pt`短横线脚注。
- **交付即自证**：每一页都经独立PDF解析器`mutool`实测字形基线、内嵌字体与线宽，拒绝“肉眼看着差不多”。

## 双包架构：Agent理解编排与确定性排版测量引擎

![双包系统架构全景图](docs/screenshots/v3-arch-overview.png)
*上半层`plugin/`负责Web工作台交互与多Agent受控编排；下半层`engine/`是零`dsh`依赖的独立排版与PDF物理测量引擎（`./nlfm`）。*

- **`plugin/`（DSH工作台与多Agent编排层）**：提供三模式Web界面与唯一对话出口「排版员Agent」，通过`SlotPool`并发池（`≤8`路受控并发、批量审核拒收自动二分隔离）调度只读寻字、8路拆规则、按章贴标签与按部位查证返工4类子Agent，全程无任何直接改写论文正文的通道。
- **`engine/`（独立排版渲染与物理测量引擎`./nlfm`）**：纯TypeScript库与CLI，负责无损读入锁字、不跑宏解析Word分节样式链、OpenType二进制字库表验真、10倍放大HTML经Headless Chrome出PDF、同源导出Word，以及调MuPDF`mutool`实测PDF物理坐标。
- **单向客观裁决**：子Agent之间不商量、不投票；某项格式过没过、正文有没有少一字，一律由`engine/`实测的PDF物理坐标与全文逐字比对结果拍板。完整模块边界见[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

<details>
<summary>查看多Agent与确定性引擎交互时序图（Mermaid）</summary>

```mermaid
sequenceDiagram
  actor U as 用户 / 工作台UI
  participant S as 排版员Agent (plugin/)
  participant A as 专职子Agent池 (≤8并发)
  participant E as 确定性引擎 ./nlfm (engine/)
  U->>S: 提交论文原稿 + 规范/模板/范文
  S->>E: nlfm_prepare: 扫描验真本机字库 + ingest锁死原稿字流
  S->>A: 8路并行拆解规范条文 (附原句引文)
  A-->>E: 提交结构化格式项 → checkQuotes核验原句 + mutool复量范文
  S->>A: 按章节识别段落角色 → 只回传 {块ID: 角色}
  A-->>E: assemble校验块ID唯一 + 10倍HTML渲染整本PDF
  E->>E: mutool逐项实测物理坐标 + 核对PDF全文文字层 (diff === 0)
  opt 存在实测未达标项
    E-->>A: 退回实测偏差与问题页切图
    A->>E: 调try-page查证调参 → 统一重排复量 (退化则按部位回滚)
  end
  E-->>S: 门禁预检通过 → 导出定稿PDF + 同源Word + 三桶核对清单
  S-->>U: 深绿裁切垫左右两页并排核对与一键下载
```

</details>

## 案例全流程：一篇乱稿是怎么一步步排成定稿的

![案例四步变形记图解](docs/screenshots/v3-step-walkthrough.png)
*以合成论文《城市社区图书馆借阅服务效率研究》（165个原始块）为例，从读入拆细则、贴标10倍排、实测返工到三桶诚实交底的完整数据流。*

1. **第一步·自动找字库与8路拆细则**：引擎扫描系统及Office/WPS/TeX目录，直接读取`.ttf/.otf/.ttc`二进制`name`表匹配8大标准字槽（缺字库时自动派只读子Agent检索并缓存）；`nlfm ingest`将原稿锁成165个内容块并记录`missed`漏读项；8路子Agent并行拆出格式项，由代码回原文逐字核验引文、调`mutool`复量范文，未规定项按145所高校语料统计档案`generic-cn`兜底。
2. **第二步·按章贴标签与10倍放大排**：子Agent只传`{块ID: 角色}`映射，代码严查165个块ID各出现一次且正文字流零改动；随后丢弃15条手打假目录、将18段空格假缩进统一转为2字符首行缩进，按`1px = 0.1pt`将HTML版面放大10倍经Headless Chrome输出PDF再无损缩回A4，一次排齐双语引导点目录、奇偶页眉与三线表。
3. **第三步·物理坐标实测与闭环返工**：`mutool`独立读取成品PDF每行基线、字号、字体与线宽；如初排第9页因引用上标`[1]`沿用12pt撑高行距`+4.20pt`，代码即把差值与切图退回对应部位子Agent改为8pt重排复量；若某部位修改后未过项反增或破坏正文核对，立即按部位自动撤回。
4. **第四步·交付门禁与三桶诚实交底**：过完编号连续、无Type3乱码嵌入及PDF全文100%逐字一致预检后，同源导出可编辑Word副本，并将全部格式项按实测证据分入「**按规范或模板核对通过**」「**规范没写·按通行做法排**」「**需要你复核**（附规范原话与页码）」三桶交底。

## 核心原理：0.02pt精度与四道防幻觉铁闸

![10倍消除像素取整抖动与四道防幻觉代码铁闸](docs/screenshots/v3-principle-guardrails.png)
*左：10倍放大画布（`1px = 0.1pt`）消除浏览器整数CSS像素吸附抖动；右：四道确定性代码铁闸逐层拦截编造条文、改字、自报达标与假通过。*

- **为什么不用笨重的LaTeX也能排到`≤0.02pt`精度**：普通浏览器按1倍比例排HTML时，会把行框强行吸附到整数CSS像素，导致相邻行距在`19.5pt/20.3pt`间跳变，排到页底偏出半行。`engine/`将CSS版面放大10倍（以`1px`代表`0.1pt`），配合`@page`输出PDF后矩阵无损缩回标准A4（`595.28×841.89pt`），实测基线与线宽误差稳定在`≤0.02pt`。
- **为什么大模型参与编排仍能保证正文零改字、零假通过**：Agent输出的一切参数和标签都只是候选，必须连过**原句引文逐字核对（`checkQuotes`）**、**块ID与正文物理隔离核对（`diff === 0`）**、**Chrome渲染与`mutool`物理测量彻底解耦**、**返工退化自动回滚与未消费禁入通过桶（`trackItemUse`）**四道代码铁闸。

## 三种工作模式：一键排完·一步步来·只帮我查

新建会话时先选本次工作模式（开始后当前会话模式锁定，避免混用中间状态；切换模式点左上角新建会话即可）：

| 模式 | 适用场景 | 你交什么 | 中途停几次 | 最终拿到什么 |
|---|---|---|---|---|
| **一键排完**（`nlfm-auto`） | 想直接拿到排好且实测核对过的定稿 | 论文原稿（`docx`/`doc`或Markdown）+ 规范/模板/范文（或让Agent搜规范确认） | 搜规范确认与必须由人拍板的分歧处停下询问 | PDF定稿、同源Word副本、需要你复核清单、自测报告 |
| **一步步来**（`nlfm-step`） | 第一次用，或导师对细节挑剔想边看边调 | 论文原稿（`docx`/`doc`或Markdown）+ 规范/模板/范文（或让Agent搜规范确认） | 固定停3次：拆完格式后、首版初稿后、交付前 | 经你微调确认的PDF定稿、Word副本、复核清单、自测报告 |
| **只帮我查**（`nlfm-check`） | 自己已经排好，交稿前做全面格式体检 | 已排好的PDF或Word（`docx`/`doc`）+ 规范/模板/范文（或让Agent搜规范确认） | 不停顿（若用检索规范先经你确认），全程只读绝不改原文件 | 逐项格式体检报告（含不符项页码与实测差值）、待核对清单 |

### 1. 一键排完：双槽防呆交件，跑到底再交付

![新会话三入口与双槽交件页](docs/screenshots/v3-intake.png)
*交件页将「论文」与「格式要求」分槽隔离（前后端SHA-256哈希防重）；右侧支持同时挂上学校规范、模板与已通过范文。*

把原稿拖进左槽、规范或范文拖进右槽（手头没有规范文件时，可直接输入学校或期刊名称让排版员联网检索官方规范，展示来源链接与核心条款经你确认后再开排），点「开始排」即可自动找齐本机字库并跑完四步闭环；内置KV前缀缓存对齐与跨会话SHA-256格式/论文缓存复用，相同规范或同篇微调零重复消耗；仅在遇到规范内部自相矛盾或需改动原稿编号字符时弹出决策卡请你拍板，跑完一键下载PDF、Word与复核清单。

### 2. 一步步来：深绿裁切垫左右两页核对，点「改」就地重排

![工作台左右两页核对、蓝色标尺与三桶清单视图](docs/screenshots/v3-workbench.png)
*右侧深绿裁切垫支持「单页 / 范文对照 / 双页并排」一键切换：左页对照目录或往届范文，右页叠上蓝色物理实测标尺线；下方点「改」即可就地重排复量。*

在**拆完格式清单、排完首版初稿、正式交付前**三次停下交你审阅：顶栏可随时切到「范文对照」或「双页并排」左右摊开比对奇偶页眉与双语目录；面板按学校规范原话报项（勾上「看数值（磅）」叠显蓝色实测标尺线），点击任意项自动翻页定位，点行内「改」几秒内重排整本并经`mutool`复量。

### 3. 只帮我查：全程只读体检，红框抓出隐蔽格式错

![只帮我查格式体检视图](docs/screenshots/v3-check.png)
*「只帮我查」全程只读测量已有PDF或Word，在页面上用红框标出不符项所在页码与偏差详情，顶部可一键下载Markdown体检报告。*

跳过一切排版写入操作：查外部PDF时，按每6页一批由子Agent识别行角色再交`mutool`逐行实测物理基线、边距与字体；查Word（`docx`）时，`nlfm docx-format`不跑宏直接逐节解析OOXML样式继承链，精准抓出跨节页边距偏差、段落漏设两端对齐、数字漏切Times New Roman等肉眼难翻的隐蔽错漏。

## 50所公开规范跨校实测

本项目当前为**测试版（Beta）**。我们用同一篇合成样例论文，在**30所高校公开规范开发集**（DeepSeek v4 flash，推理强度`max`）与**20所独立封存留出集**（零调参盲审，兼容OpenAI Responses接口的推理模型，推理强度`xhigh`）上完成了端到端排版与格式体检实测，引擎内零学校特判代码：

| 实测指标 | 30所高校开发集 | 20所封存留出集（零调参盲审） |
|---|---|---|
| **排通成品正文逐字一致率** | **100%**（26/26篇PDF文字层与原稿逐字一致） | **100%**（排通12/12篇及全量渲染20/20篇均逐字一致） |
| **可判定格式项准确率** | **91.7%**（独立抽检120项可判定项，排对110项） | **88.4%**（盲审86项核心可判定项，排对76项） |
| **「只帮我查」埋错检出率** | 集成回归全检出，**0项虚报通过** | **98.2%检出率**，**0项虚报通过**（0/57） |
| **排版虚报通过数** | **0项**（0/131，拿不准的项均归入「需要你复核」） | **2项**（2/76，源于转曲矢量框图漏字与范文悬挂标点） |
| **一键排完单篇耗时** | 中位数**18.9分钟**（90分位26.5分钟） | 中位数**13.5分钟**（90分位16.7分钟） |

## 怎么装怎么跑

### 环境准备

| 依赖项 | 版本与说明 |
|---|---|
| **DeepSeek Harness（`dsh`）** | **`0.2.1-rc.2`**（完整验证版本，同时兼容`0.2.0.x`与`0.2.2.x`，安装见[dsh官方仓库](https://github.com/deepseek-ai/deepseek-harness)，宿主兼容说明见[`plugin/DSH-COMPAT.md`](plugin/DSH-COMPAT.md)）。DeepSeek官方模型最高推理强度为`max`（无`xhigh`）。 |
| **Node.js与pnpm** | **Node.js 22**与**pnpm 12**。 |
| **Chromium内核浏览器** | **Chrome、Chromium或Edge**（自动查找常见安装路径，也可设`NLFM_CHROME`显式指定）。 |
| **MuPDF（`mutool`）** | 用于测量PDF物理坐标、核对文字层与生成页面预览图；可选配ImageMagick `montage`与poppler `pdffonts`。 |
| **中英文字体** | **自动查找本机字库，开箱即用**（仓库不含任何字体文件；运行时自动扫描并由Agent查找本机已装字库，也支持用`NLFM_FONTS`显式指定目录）。 |

### 五步启动网页工作台（推荐）

装好`dsh 0.2.1-rc.2`后，在仓库根目录执行以下五步即可开箱使用：

```bash
pnpm --dir engine install
pnpm --dir plugin install && pnpm --dir plugin build && pnpm --dir plugin pack
dsh thesis --from-default-profile web --help   # 从web模板新建带网页界面的profile「thesis」
dsh plugin --profile thesis add "$PWD/plugin/dsh-plugin-no-longer-formatting-more-0.0.1.tgz"
dsh --profile thesis
```

- **本机字体自动识别**：无需手配字体路径，系统自动扫描系统及Office/WPS/TeX字库目录，必要时派只读子Agent查找并缓存于`<DSH_HOME>/nlfm-fonts-cache.json`；未装传统微软字库时自动启用开源兼容字库（Fandol、思源、TeX Gyre、Liberation）兜底。可用`./nlfm fonts`查看识别结果。
- **第3步不能省**：必须从`web`模板新建profile才会带上网页界面；若跳过直接执行`plugin add`，建出的空profile没有网页端。
- **引擎寻址、开排前模型预检与失败一键重试**：插件运行时直接加载本仓库`engine/`源码；若之后不在仓库根目录启动`dsh`，补设环境变量`NLFM_ENGINE=/path/to/no-longer-formatting-more/engine/src/index.ts`即可。点击「开始排 / 开始 / 开始检查」时，插件会先在插件层用1-token流式探针实测模型连通性（若新建`thesis`等profile的默认路由仍停在无密钥的`deepseek-official`、而本机已登录`deepseek-account`，会自动对齐到已登录的DeepSeek账号路由；若均不可用则当场拦截不发消息，直接给出「**打开模型设置**」入口）。运行中途若遇额度耗尽或网络中断，对话输入框正上方、会话顶栏与右侧面板均会同步提供「**一键重试**」，已上传文件无需重传。
- **GitHub自动更新与一键更新**：
  - **网页内一键更新与自动更新**：新会话交件页底部内置GitHub版本栏（默认开启「**自动更新**」，会在`dsh`空闲且本地仓库无未提交修改时自动从GitHub拉取最新提交、重编插件、更新profile并热刷新内存排版引擎）；发现远端新提交时，新会话页与会话顶栏均会浮现「**发现新版本·一键更新**」按钮，点击即可一键完成拉取、编译与安装。
  - **命令行一键更新**：在仓库根目录执行`./nlfm update`即可从GitHub拉取最新代码并自动升级本机所有已安装本插件的`dsh` profile（可用`./nlfm update --check`只查远端版本，或`./nlfm update --auto on|off`切换后台自动更新）。

### 无界面批处理与独立引擎CLI

1. **无界面批处理CLI**：先按[`plugin/DSH-COMPAT.md`](plugin/DSH-COMPAT.md)配好无界面profile，再执行：

   ```bash
   NLFM_DSH_HEADLESS_PROFILE=<无界面profile> \
     node plugin/scripts/run-headless.mjs --mode auto --paper 论文.docx --spec 规范.pdf --out 输出目录
   ```

   `--mode`支持`auto`、`step`、`check`，可加`--sample 范文.pdf`；结果写入`输出目录/result.json`（以`ok`字段判读是否排通且正文逐字一致）。

2. **独立排版测量引擎（无需安装`dsh`，4行命令直接跑通合成样例）**：

   ```bash
   mkdir -p /tmp/nlfm-demo && ./nlfm ingest engine/fixtures/sample/sample.docx --out /tmp/nlfm-demo/raw.json
   ./nlfm label /tmp/nlfm-demo/raw.json --out /tmp/nlfm-demo/labels.json --pending /tmp/nlfm-demo/pending.json
   node -e 'const fs=require("fs"),m=JSON.parse(fs.readFileSync("/tmp/nlfm-demo/labels.json"));for(const x of JSON.parse(fs.readFileSync("/tmp/nlfm-demo/pending.json")))m[x.id]=x.candidates[0]??"body";fs.writeFileSync("/tmp/nlfm-demo/labels.json",JSON.stringify(m))' && ./nlfm assemble /tmp/nlfm-demo/raw.json /tmp/nlfm-demo/labels.json --out /tmp/nlfm-demo/doc.json
   ./nlfm render /tmp/nlfm-demo/doc.json --profile generic-cn --out /tmp/nlfm-demo/out.pdf --whole && ./nlfm measure-page /tmp/nlfm-demo/out.pdf --page 1
   ```

   完整子命令速查见[`engine/TOOLKIT.md`](engine/TOOLKIT.md)，架构设计见[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

## 隐私与安全

- **模型调用去向透明**：子Agent阅读的论文段落、规范条文与测量摘要仅发往你在当前`dsh`会话中配置的模型服务商；若要求论文内容完全不出本机，请配置本地私有化部署的模型。
- **全流程本机落盘**：不含任何远程服务器或遥测上报，上传原稿、拆解缓存、本机字体路径缓存（`<DSH_HOME>/nlfm-fonts-cache.json`，权限`0600`，绝不上传字库文件）与成品PDF/Word全部保存在本机，并默认关闭`dsh`云端会话同步与自动拟标题。
- **工作目录执行提醒**：子Agent在排版和查证期间会在当前会话工作目录内调用`nlfm`读写中间文件（寻字子Agent仅对常见字库目录做只读文件名检索），请在受信任的本机目录中运行。

## 已知限制

- **测试版覆盖面**：排版器暂未内置的特殊版式（如复杂表格框线封面的像素级复刻、自定义编号模板）及无法按版面坐标自动判定的文字体例，交付时统一归入「需要你复核」清单，交稿前按页码翻看确认即可。
- **Word副本分页**：PDF是逐页实测过物理尺寸的提交定稿；同源导出的Word副本供编辑微调，实际分页会随本地Word或WPS版本而微调。
- **中文合成加粗**：宋体、楷体、仿宋等字库不含独立粗体文件，标题加粗由浏览器合成，笔画粗细与Word描边加粗略有差异。
- **自备学校档案**：随包提供通用学位论文档案（`generic-cn`）与内置测试参考档案；自用学校的档案可放入`engine/local-profiles/`本地加载，不随公开包分发。

## 开发与测试

```bash
pnpm --dir engine typecheck && pnpm --dir engine test
pnpm --dir plugin typecheck && pnpm --dir plugin test
```

- 公开测试套件全部基于`engine/fixtures/sample/`下的合成样例论文运行，不调用外部大模型API。
- 涉及真实渲染与测量的用例会自动发现本机字体与Chromium系浏览器（也可通过`NLFM_FONTS`、`NLFM_CHROME`、`NLFM_STIX_MATH`显式指定）；依赖本地扩展素材的回归用例在未配置对应环境变量时会自动跳过。

## 许可证

- **代码许可**：本项目代码采用MIT许可证，详见[`LICENSE`](LICENSE)。`plugin/build/`下的构建配置改编自第三方MIT开源项目，原版权声明保留于[`plugin/NOTICE`](plugin/NOTICE)；构建期依赖`lightningcss`采用MPL-2.0许可证（未修改源码且不随源码包分发）。
- **角色美术署名**：文档配图中的DeepSeek鲸鱼娘（蓝色大肥鱼）形象为角色演绎插画（原作：上善无形；DeepSeek二创设计：ZipZipPipe；本项目配图以此为参考图生图制作），该角色美术部分适用[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)非商业署名共享许可，代码部分仍适用MIT许可证（完整创作链署名详见[`plugin/NOTICE`](plugin/NOTICE)）。

## English

`no-longer-formatting-more` is a beta thesis-formatting workbench plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh 0.2.1-rc.2`), paired with a standalone zero-DSH-dependency TypeScript typesetting and physical PDF measurement CLI (`./nlfm`).

- **Dual-Package Architecture (`plugin/` × `engine/`)**:
  - **`plugin/` (Multi-Agent Orchestration & Web Workbench)**: Provides the three-mode web UI (deep-green cutting mat with **Single Page**, **Sample Compare**, and **Dual Spread** side-by-side proofing) and the Super Agent orchestrator (`nlfm_prepare` → `nlfm_loop` → `nlfm_deliver` / `nlfm_decide`), scheduling bounded parallel sub-agents (`≤8` slots) for read-only font discovery, 8-part spec parsing, role labeling, and targeted rework.
  - **`engine/` (Deterministic Typesetting & Measurement CLI `./nlfm`)**: Locks original prose characters via `ingest`, inspects binary OpenType `name`/`cmap` tables, renders HTML/CSS at `10x` scale (`1px = 0.1pt`) in Headless Chrome before scaling back to A4 (`≤0.02pt` accuracy), exports matching editable `.docx` copies, and independently measures glyph baselines, fonts, and rule widths via MuPDF (`mutool`).
- **Four Code Guardrails**: Verbatim specification quote verification (`checkQuotes`), strict role-only labeling with `diff === 0` full-text PDF verification, decoupled rendering vs. `mutool` physical measurement, and per-part regression rollback with honest 3-bucket reporting (**Verified Pass**, **Standard Default `generic-cn`**, and **Needs Your Review** with page numbers).
- **Standalone CLI & Privacy**: Run `./nlfm fonts` or `./nlfm --help` (see [`engine/TOOLKIT.md`](engine/TOOLKIT.md) and [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)) without `dsh`. All files and font-path caches (`0600`) stay strictly local with zero font uploads, telemetry, or remote servers. Released under the [MIT License](LICENSE) (whale-girl character illustrations in documentation screenshots are licensed under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/); see [`plugin/NOTICE`](plugin/NOTICE)).
