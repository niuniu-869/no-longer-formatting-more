<div align="center">

<a href="docs/screenshots/v3-hero-concept.png">
  <img src="docs/screenshots/v3-hero-concept.png" alt="no-longer-formatting-more：大肥鱼排版员团队在深绿裁切垫上逐项实测论文排版" width="92%" />
</a>

<h1>no-longer-formatting-more</h1>

<p><strong>装进DeepSeek Harness的AI论文排版工作台：交进去乱稿与学校规范，交出来实测精度≤0.02pt、正文一字不改的PDF定稿与可编辑Word。</strong></p>

<p>
  <a href="https://github.com/niuniu-869/no-longer-formatting-more/stargazers"><img src="https://img.shields.io/github/stars/niuniu-869/no-longer-formatting-more?style=flat-square&logo=github&color=1f6f54&label=Stars" alt="GitHub Stars" /></a>
  <a href="https://github.com/niuniu-869/no-longer-formatting-more/releases"><img src="https://img.shields.io/github/v/release/niuniu-869/no-longer-formatting-more?include_prereleases&style=flat-square&color=2563eb&label=Public%20Beta" alt="Public Beta Release" /></a>
  <a href="plugin/DSH-COMPAT.md"><img src="https://img.shields.io/badge/DSH-0.2.2--rc.5-263146?style=flat-square" alt="DeepSeek Harness 0.2.2-rc.5" /></a>
  <a href="#核心原理002pt精度与四道防幻觉铁闸"><img src="https://img.shields.io/badge/%E6%8E%92%E7%89%88%E7%B2%BE%E5%BA%A6-%E2%89%A40.02pt-1a7f37?style=flat-square" alt="排版精度≤0.02pt" /></a>
  <a href="#核心原理002pt精度与四道防幻觉铁闸"><img src="https://img.shields.io/badge/%E6%AD%A3%E6%96%87%E6%94%B9%E5%AD%97-0%E5%AD%97-0f766e?style=flat-square" alt="正文零改字" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-d97706?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <strong>简体中文</strong> · <a href="#english">English</a>
</p>

<p>
  <a href="#实测效果图">实测效果图</a> ·
  <a href="#工作台实拍">工作台实拍</a> ·
  <a href="#5步快速上手">5步快速上手</a> ·
  <a href="#为什么不用普通ai直接排">对比优势</a> ·
  <a href="#50所高校公开规范实测">跨校实测</a> ·
  <a href="#核心原理002pt精度与四道防幻觉铁闸">核心原理</a> ·
  <a href="#双包架构大肥鱼团队分工">系统架构</a> ·
  <a href="#已知限制">已知限制</a>
</p>

</div>

> 给20页往上的长论文调格式，大概是世界上数一数二没有意义却最折磨人的苦差事。中英文双标题、中英文目录、前置罗马页码接正文阿拉伯页码、奇偶页不同页眉、跨页续表头叠在一起，简直是一件**“全做对了没有任何奖励，漏掉一处就要被打回来受罚”**的煎熬。
>
> `no-longer-formatting-more`是跑在[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh 0.2.2-rc.5`）里的AI论文排版工作台插件。把论文原稿（`docx`/`doc`/Markdown）和学校规范或往届范文拖进去（手头没有规范文件也能让排版员联网搜官方规定交你确认），它会自动找齐本机字体，一键排好可直接打印提交的**PDF定稿**与同源**可编辑Word副本**，并在右侧深绿裁切垫上逐项量出物理尺寸给你核对，全文正文一个字不改。

---

## 实测效果图

以下画面全部实拍自随包附带的纯合成样例论文《城市社区图书馆借阅服务效率研究》（[`engine/fixtures/sample/sample.docx`](engine/fixtures/sample/sample.docx)，单位`示例大学`，作者`示例作者`），零真实学生论文素材，点击图片可看原图细节。

### 1. 乱稿到定稿：单页实测对比

<p align="center">
  <a href="docs/screenshots/v3-case-before-after.png">
    <img src="docs/screenshots/v3-case-before-after.png" alt="合成样例排版前后实测对比" width="100%" />
  </a>
</p>

<sub>左侧交上来的初稿充斥手敲省略号假目录、“正文”样式手敲加粗当标题、空格凑缩进、中西文字体混排与四框黑线网格表；右侧定稿PDF经独立解析器<code>mutool</code>逐项复量，基线与行距误差<code>≤0.02pt</code>，正文逐字核对100%一致。</sub>

### 2. 整本长论文6类疑难版式实拍画廊

<p align="center">
  <a href="docs/screenshots/v3-full-book-gallery.png">
    <img src="docs/screenshots/v3-full-book-gallery.png" alt="整本长论文全要素排版实拍画廊" width="100%" />
  </a>
</p>

<sub>涵盖中英文双封面与题名页、无页码原创性及使用授权声明页、前置罗马页码中英文摘要、自动引导点中英双语目录、奇偶页不同页眉与跨页续表三线表、STIX居中编号公式与页末贴底脚注及悬挂缩进参考文献。</sub>

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>1. 复杂学术元素一次排准</strong><br />
      自动丢弃手打省略号假目录，按真实页码生成带密集引导点的中英文双目录；自动衔接无页码前置定版页、大写罗马页码（<code>I–IV</code>）与阿拉伯正文页码；奇偶页眉自动切换章名与论文名，四框表自动转三线表（顶底<code>1.50pt</code>、栏目<code>0.75pt</code>）并支持跨页重复表头与「续表」题注。
    </td>
    <td width="50%" valign="top">
      <strong>2. 跨体例受控转换与交稿前补录</strong><br />
      原稿用了著者-出版年引文、混合章节/图表编号（如<code>5.A</code>、<code>表3.B.1</code>）或段首加粗短词起段，而学校要求顺序编码与统一分章编号时，先请作者确认再受控转换（叙述体引文保留括号出版年写成<code>作者（年份）[1]</code>，同步重排文末参考文献并联动改写正文交叉引用）；面板同步支持英文题目/摘要补录、中文关键词精简与非正式表情一键清理。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>3. 原生可编辑Word + 紧凑无乱码PDF</strong><br />
      同源导出Word副本时直接写出原生可编辑公式对象（OMML <code>&lt;m:oMath&gt;</code>）、显式三线表边框、自动目录域与双面奇数页分节符；PDF采用单字体CID TrueType子集配合原生描边加粗，彻底消除中文字体Type3子集膨胀（实测34页含公式表格的长论文成品仅<code>663KB</code>，零Type3字形，文字层单遍完整提取）。
    </td>
    <td width="50%" valign="top">
      <strong>4. 排完即自证，诚实交底不装懂</strong><br />
      每一页都由独立工具<code>mutool</code>实测字形基线、嵌入字体与线宽。全部格式项按实测证据分进「<strong>按规范或模板核对通过</strong>」「<strong>规范没写·按通行做法排</strong>」「<strong>需要你复核</strong>（附规范原话与页码）」三桶，没量过的项绝不冒充通过。
    </td>
  </tr>
</table>

---

## 工作台实拍

新会话进来前先选本次怎么做（发第一条消息后锁定当前模式，避免混用中间状态；切换模式点左上角新建会话即可）：

| 模式 | 适合谁 | 你交什么 | 中途停几次 | 最后拿到什么 |
| --- | --- | --- | --- | --- |
| **一键排完**（`nlfm-auto`） | 想直接拿到排好且实测过的定稿 | 论文原稿（`docx`/`doc`/Markdown）+ 规范/模板/范文（或联网搜规范确认） | 仅在搜规范确认与必须由你拍板的分歧处询问 | PDF定稿、同源Word副本、需要你复核清单、自测报告 |
| **一步步来**（`nlfm-step`） | 第一次用，或导师对细节挑剔想边看边微调 | 论文原稿 + 规范/模板/范文（或联网搜规范确认） | 固定停3次：拆完格式后、首版初稿后、交付前 | 经你微调确认的PDF定稿、Word副本、复核清单、自测报告 |
| **只帮我查**（`nlfm-check`） | 自己已经排好，交稿前做全面格式体检 | 已排好的PDF或Word（`docx`/`doc`）+ 规范/模板/范文 | 不停顿（联网搜规范先确认），全程只读绝不改原文件 | 逐项格式体检报告（含不符项页码与实测差值）、待核对清单 |

### 深绿裁切垫工作台：范文对照、蓝色标尺与行内点「改」就地重排

<p align="center">
  <a href="docs/screenshots/v3-workbench.png">
    <img src="docs/screenshots/v3-workbench.png" alt="工作台左右两页核对、蓝色标尺与三桶清单实拍" width="100%" />
  </a>
</p>

<sub>右侧裁切垫支持「单页 / 范文对照 / 双页并排」一键切换：左页摆往届范文或目录，右页叠上蓝色物理实测标尺线；面板按学校规范原话报项（如「小四号宋体、固定值20磅」），点任意项自动翻页定位，点行内「改」几秒重排整本并复量。</sub>

### 双槽防呆交件 & 只读格式体检

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="docs/screenshots/v3-intake.png">
        <img src="docs/screenshots/v3-intake.png" alt="新会话三入口与双槽交件页实拍" width="100%" />
      </a><br />
      <sub><b>三入口双槽防呆交件</b>：左槽交论文、右槽交规范/模板/范文（前后端SHA-256哈希防重传同一文件）；没有规范文件可直接输入学校或期刊名让排版员联网检索官方规定并展示来源链接供你确认。</sub>
    </td>
    <td width="50%" valign="top">
      <a href="docs/screenshots/v3-check.png">
        <img src="docs/screenshots/v3-check.png" alt="只帮我查格式体检红框定位实拍" width="100%" />
      </a><br />
      <sub><b>只帮我查（全程只读体检）</b>：直接测量已有PDF或<code>docx</code>，页面上用红框标出不符项并附页边规格批注，一键下载Markdown体检报告；查Word时不跑宏直读OOXML样式继承链，抓出跨节边距、漏设两端对齐等隐蔽问题。</sub>
    </td>
  </tr>
</table>

---

## 5步快速上手

### 环境准备

| 依赖 | 要求与说明 |
| --- | --- |
| **DeepSeek Harness（`dsh`）** | `0.2.2-rc.5`（安装见[dsh官方仓库](https://github.com/deepseek-ai/deepseek-harness)，宿主细节见[`plugin/DSH-COMPAT.md`](plugin/DSH-COMPAT.md)）。DeepSeek官方模型最高推理强度为`max`。 |
| **Node.js与pnpm** | Node.js 22+（推荐22 LTS或24+）与pnpm 10/12。 |
| **Chromium系浏览器** | Chrome、Chromium或Edge，自动查找本机安装路径（也可用`NLFM_CHROME`显式指定）。 |
| **MuPDF（`mutool`）** | 负责测量PDF物理坐标、核对文字层与切图；可选装ImageMagick `montage`与poppler `pdffonts`。 |
| **中英文字体** | **免手动配置，开箱即用**：自动扫描系统及Office/WPS/TeX目录，缺字时派只读子Agent找齐并缓存；未装微软字库时自动启用开源兼容字库兜底。 |

### 安装并启动网页工作台

装好`dsh 0.2.2-rc.5`后，复制下面命令即可开箱跑起来：

```bash
git clone https://github.com/niuniu-869/no-longer-formatting-more.git
cd no-longer-formatting-more
pnpm --dir engine install
pnpm --dir plugin install && pnpm --dir plugin build && pnpm --dir plugin pack
dsh thesis --from-default-profile web --help
dsh plugin --profile thesis add "$PWD/plugin/dsh-plugin-no-longer-formatting-more-0.0.1.tgz"
dsh --profile thesis
```

> [!TIP]
> - **第5行不能省**：必须用`--from-default-profile web`新建profile才会带上网页工作台；直接`plugin add`建出的空profile没有网页界面。
> - **模型预检与失败一键重试**：点「开始排」前插件会先做1-token流式连通性预检（若本机已登录`deepseek-account`会自动对齐默认路由，彻底避免新建profile报401）；中途断网或配额耗尽时，输入框上方与右侧面板均有一键重试，已上传文件不用重传。
> - **后续一键更新**：网页交件页底部内置GitHub版本栏（默认开启空闲自动更新，有新版本时浮现「一键更新」按钮）；命令行在仓库根目录运行`./nlfm update`也可拉取最新代码并同步升级所有已安装profile。
> - **不在仓库根目录启动`dsh`时**：补设环境变量`NLFM_ENGINE=/你的路径/no-longer-formatting-more/engine/src/index.ts`即可。

<details>
<summary>高级用法：脱离DSH单独试跑排版引擎<code>./nlfm</code>，或使用无界面批处理CLI</summary>

#### 1. 不装`dsh`，4行命令直接跑通随包合成样例

```bash
mkdir -p /tmp/nlfm-demo && ./nlfm ingest engine/fixtures/sample/sample.docx --out /tmp/nlfm-demo/raw.json
./nlfm label /tmp/nlfm-demo/raw.json --out /tmp/nlfm-demo/labels.json --pending /tmp/nlfm-demo/pending.json
node -e 'const fs=require("fs"),m=JSON.parse(fs.readFileSync("/tmp/nlfm-demo/labels.json"));for(const x of JSON.parse(fs.readFileSync("/tmp/nlfm-demo/pending.json")))m[x.id]=x.candidates[0]??"body";fs.writeFileSync("/tmp/nlfm-demo/labels.json",JSON.stringify(m))' && ./nlfm assemble /tmp/nlfm-demo/raw.json /tmp/nlfm-demo/labels.json --out /tmp/nlfm-demo/doc.json
./nlfm render /tmp/nlfm-demo/doc.json --profile generic-cn --out /tmp/nlfm-demo/out.pdf --whole && ./nlfm measure-page /tmp/nlfm-demo/out.pdf --page 1
```

可用`./nlfm fonts`查看本机字库匹配结果；完整子命令见[`engine/TOOLKIT.md`](engine/TOOLKIT.md)。

#### 2. 无界面批处理CLI（Headless）

先按[`plugin/DSH-COMPAT.md`](plugin/DSH-COMPAT.md)配好无界面profile，再执行：

```bash
NLFM_DSH_HEADLESS_PROFILE=<无界面profile> \
  node plugin/scripts/run-headless.mjs --mode auto --paper 论文.docx --spec 规范.pdf --out 输出目录
```

`--mode`支持`auto`、`step`、`check`，可加`--sample 范文.pdf`；结果写入`输出目录/result.json`（以`ok`字段判读是否排通且正文逐字一致）。

</details>

---

## 为什么不用普通AI直接排

| 维度 | 手工调Word | 让普通AI直接写脚本/改Word | `no-longer-formatting-more` |
| --- | --- | --- | --- |
| **正文安全** | 靠肉眼防误删 | 常见顺手改写措辞、吞脚注或漏段落 | **块ID物理隔离 + 全文逐字核对（`diff === 0`）**，少一字直接拦截 |
| **尺寸精度** | 反复拉标尺、调行距 | 改完样式靠猜，实际分页和行距常跑偏 | **10倍画布渲染 + `mutool`独立量PDF坐标**，基线误差`≤0.02pt` |
| **复杂版式** | 节分隔符和页眉一改就崩 | 极易搞乱双语目录、罗马页码和跨页续表 | 原生支持双封面、分段页码、奇偶页眉、跨页续表、贴底脚注与OMML公式 |
| **问题排查** | 交上去等格式老师打回 | 问它“排对了没”几乎永远回答“已全部完成” | **三桶诚实交底**：按规范通过 / 按通行做法排 / 需要你复核（附页码） |
| **交付文件** | 只有一份Word，换电脑易走版 | 往往只给半成品Word或不可编辑PDF | 同时交付**逐页实测PDF定稿**（打印不走版）与**同源可编辑Word** |
| **文件隐私** | 本地 | 很多在线排版站需把全文上传第三方服务器 | **全流程本机落盘、无远程服务器与遥测**，模型仅走你自己配置的路由 |

---

## 50所高校公开规范实测

当前为**公测版（`v0.1.0-beta.2`）**。引擎内零硬编码学校特判，我们用同一篇合成论文在**30所高校公开规范开发集**（DeepSeek v4 flash，推理强度`max`）与**20所独立封存留出集**（零调参盲审，兼容OpenAI Responses接口的推理模型，推理强度`xhigh`）上完成了端到端实测：

| 实测指标 | 30所高校开发集 | 20所封存留出集（零调参盲审） |
| --- | --- | --- |
| **排通成品正文逐字一致率** | **100%**（26/26篇PDF文字层与原稿逐字一致） | **100%**（排通12/12篇及全量渲染20/20篇均逐字一致） |
| **可判定格式项准确率** | **91.7%**（独立抽检120项，排对110项） | **88.4%**（盲审86项核心项，排对76项） |
| **「只帮我查」埋错检出率** | 集成回归全检出，**0项虚报通过** | **98.2%检出率**，**0项虚报通过**（0/57） |
| **排版虚报通过数** | **0项**（0/131，拿不准一律归入「需要你复核」） | **2项**（2/76，源于转曲矢量框图漏字与范文悬挂标点） |
| **一键排完单篇耗时** | 中位数**18.9分钟**（90分位26.5分钟） | 中位数**13.5分钟**（90分位16.7分钟） |

另在34页含数学公式、跨页三线表与著者-出版年参考文献的真实体量英文/双语学术论文转中文学位论文压力测试中，成品PDF实测`663KB`（0个中文字体Type3子集）、42/42条引文100%匹配转为顺序编码、96项PDF物理检查全过且正文零丢失。

---

## 核心原理：0.02pt精度与四道防幻觉铁闸

<p align="center">
  <a href="docs/screenshots/v3-principle-guardrails.png">
    <img src="docs/screenshots/v3-principle-guardrails.png" alt="10倍缩放消除像素取整抖动与四道防幻觉代码铁闸" width="100%" />
  </a>
</p>

- **不用沉重LaTeX也能稳在`≤0.02pt`**：浏览器按1倍排HTML时会把行框吸附到整数CSS像素，相邻行距在`19.5pt/20.3pt`间抖动，排满29行就偏出半行。引擎把CSS画布放大10倍（以`1px`代表`0.1pt`），用`@page`出PDF后无损矩阵缩回标准A4（`595.28×841.89pt`），实测基线与线宽偏差稳在`≤0.02pt`。
- **大模型参与编排仍死保零改字、零假通过**：Agent给出的一切参数和标签都只是待审候选，必须连过**原句引文逐字核对（`checkQuotes`）**、**块ID隔离与全文核对（`diff === 0`）**、**Chrome渲染与`mutool`物理测量彻底解耦**、**返工退化按部位回滚与未消费禁入通过桶（`trackItemUse`）**四道代码铁闸。

---

## 双包架构：大肥鱼团队分工

<p align="center">
  <a href="docs/screenshots/v3-arch-overview.png">
    <img src="docs/screenshots/v3-arch-overview.png" alt="双包系统架构与大肥鱼团队分工全景图" width="100%" />
  </a>
</p>

- **`plugin/`（DSH工作台与多Agent编排层）**：提供三模式网页界面与唯一对话出口「排版员Agent」，通过受控并发池（`≤8`路，批量审核拒收自动二分隔离）调度只读寻字、8路拆规则、按章贴标签与按部位查证返工4类子Agent，全程无任何改写论文正文的通道。
- **`engine/`（零DSH依赖的独立排版与物理测量引擎`./nlfm`）**：纯TypeScript库与CLI，负责无损读入锁字、不跑宏解析Word分节样式链、二进制OpenType字库表验真、10倍HTML出PDF、同源导出Word，以及调`mutool`实测PDF物理坐标。
- **单向客观裁决**：子Agent之间不商量、不投票；某项格式过没过、正文有没有少一字，一律由`engine/`实测的PDF物理坐标与全文逐字核对拍板。完整模块边界见[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

### 案例四步变形记：一篇乱稿怎么一步步排成定稿

<p align="center">
  <a href="docs/screenshots/v3-step-walkthrough.png">
    <img src="docs/screenshots/v3-step-walkthrough.png" alt="合成样例四步变形记流程数据图解" width="100%" />
  </a>
</p>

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

---

## 隐私与安全

- **模型调用去向透明**：子Agent读取的论文段落、规范条文与测量摘要仅发往你在当前`dsh`会话中配置的模型服务商；若希望论文内容完全不出本机，直接配置本地私有化模型即可。
- **全流程本机落盘**：不含任何远程服务器或遥测上报，原稿、拆解缓存、本机字体路径缓存（`<DSH_HOME>/nlfm-fonts-cache.json`，权限`0600`，绝不上传字库文件）与成品PDF/Word全部留在本机，并默认关闭`dsh`云端会话同步与自动拟标题。
- **本机目录提醒**：排版与查证期间子Agent会在当前工作目录调用`nlfm`读写中间文件，请在受信任的本机目录中运行。

## 已知限制

- **公测版覆盖范围**：极少数特殊版式（如复杂表格框线封面的像素级复刻、高度定制的跨级编号模板）及无法仅靠坐标判定的文字体例，交付时统一放进「需要你复核」清单并标出页码，交稿前翻看确认即可。
- **Word副本分页微调**：PDF是逐页实测过物理坐标的提交定稿；同源Word副本支持原生可编辑OMML公式、显式三线表边框、自动目录域与双面奇数页分节符，方便给导师批注或局部微调（实际分页仍会随本地Word/WPS版本略有浮动）。
- **自备学校档案**：随包附带通用学位论文档案（`generic-cn`）与公开参考档案；个人整理好的学校档案可放入`engine/local-profiles/`本地加载，不随公开包分发。

<details>
<summary>开发者测试命令</summary>

```bash
pnpm --dir engine typecheck && pnpm --dir engine test
pnpm --dir plugin typecheck && pnpm --dir plugin test
```

公开测试套件全部基于`engine/fixtures/sample/`下的纯合成样例论文运行，不调用外部大模型API；涉及本机渲染与测量的用例会自动查找字体与Chromium系浏览器，依赖作者本地扩展素材的回归用例在未配置对应环境变量时自动跳过。

</details>

## 许可证与致谢

- **代码许可**：本项目代码采用[MIT许可证](LICENSE)。`plugin/build/`下的构建配置改编自第三方MIT开源项目，原版权声明保留于[`plugin/NOTICE`](plugin/NOTICE)；构建期依赖`lightningcss`采用MPL-2.0许可证（未修改源码且不随源码包分发）。
- **角色美术署名**：文档配图中的DeepSeek鲸鱼娘（蓝色大肥鱼）形象为角色演绎插画（原作：上善无形；DeepSeek二创设计：ZipZipPipe；本项目配图以此为参考图生图制作），角色美术部分适用[CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)非商业署名共享许可，代码部分仍适用MIT许可证（完整创作链署名见[`plugin/NOTICE`](plugin/NOTICE)）。

如果你正在被毕业论文或期刊投稿格式折磨，欢迎试跑公测版并在[Issues](https://github.com/niuniu-869/no-longer-formatting-more/issues)里扔出你遇到的刁钻学校规范或翻车截图；如果觉得有用，点一颗⭐就是对大肥鱼排版团队最大的鼓励。

---

## English

`no-longer-formatting-more` is a public-beta AI thesis-formatting workbench plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh 0.2.2-rc.5`), paired with a standalone zero-DSH-dependency TypeScript typesetting and physical PDF measurement CLI (`./nlfm`).

- **What it does**: Drop in a messy manuscript (`.docx`, `.doc`, or Markdown) plus your university/journal formatting spec or an approved sample thesis (or let the agent search and confirm the official spec online). It auto-discovers local fonts, typesets a print-ready **PDF** (`≤0.02pt` physical accuracy, compact single-font CID subsetting with zero CJK Type 3 bloat) and a matching editable **Word (`.docx`)** copy (native OMML `<m:oMath>` equations, explicit three-line table borders, auto TOC fields, odd-page section breaks), then measures every page with MuPDF (`mutool`) on a side-by-side cutting-mat proofing workbench — with **zero wording changes (`diff === 0`)**.
- **Three Locked Modes**: **Auto Format** (`nlfm-auto`), **Step-by-Step** (`nlfm-step`, pausing after spec extraction, first draft, and pre-delivery), and **Check Only** (`nlfm-check`, read-only audit for existing PDFs or `.docx` files).
- **Four Deterministic Code Guardrails**: Verbatim quote verification (`checkQuotes`), strict role-only labeling with `diff === 0` full-text PDF verification, decoupled Chrome `10x` rendering vs. `mutool` physical coordinate measurement, and per-part regression rollback with honest 3-bucket reporting (**Verified Pass**, **Standard Default `generic-cn`**, and **Needs Your Review** with exact page numbers).
- **Quick Start & Docs**: See [5-Step Quick Start](#5步快速上手), [`plugin/DSH-COMPAT.md`](plugin/DSH-COMPAT.md), [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), and [`engine/TOOLKIT.md`](engine/TOOLKIT.md). All files and font caches (`0600`) stay strictly local with zero telemetry.
- **License**: Code under the [MIT License](LICENSE); whale-girl character illustrations in documentation assets under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) (see [`plugin/NOTICE`](plugin/NOTICE)).
