#!/usr/bin/env python3
"""生成合成样例论文：sample.docx、sample.md，和两份标准答案。

内容全是编的：题目中性，人名、单位、期刊、数据都是虚构的，和任何真实论文无关。
以后凡是要发给模型的测试都用它。

故意做得像学生交来的 Word 一样乱：
- 标题有的用样式（Heading 1/2/3、自建的“论文三级标题”），有的只是正文样式直接改字号加粗；
- 编号有的手打（“第一章　绪论”“1.1 ”），有的是 Word 自动编号（多级列表“第%1章”“%1.%2”、参考文献“[%1]”）；
- 缩进有的用段落首行缩进，有的手打两个全角空格、制表符或四个半角空格；
- 引用标注有上标的也有平排的；表名有手打的，也有用题注域（STYLEREF、SEQ）的；
- 目录是 TOC 域（含 PAGEREF 页码域），外面包着内容控件；脚注、合并单元格、空段落、分页符、分节符都有。

标准答案（answer-docx.json、answer-md.json）按读入器的输出顺序，每个原始块一条：
  {"role": 角色, "text": 去空白后的正文文字（不含自动编号）, "num": 自动编号显示出来的文字（没有就不写）}
约定：脚注块紧跟在引用它的那个块后面；空段落不成块；表格的 text 是全部单元格文字按行拼接。

用法：python3 make_sample.py [输出目录]（默认本脚本所在目录）
"""

import json
import os
import random
import re
import sys
from xml.sax.saxutils import escape

from docx import Document
from docx.enum.section import WD_SECTION
from docx.opc.constants import CONTENT_TYPE as CT
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.opc.packuri import PackURI
from docx.opc.part import Part
from docx.oxml import parse_xml
from docx.shared import Cm
from PIL import Image, ImageDraw

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.abspath(__file__))
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
rng = random.Random(20261115)

# ------------------------------------------------------------------ 内容（全部虚构）

TITLE = '城市社区图书馆借阅服务效率研究'
SUBTITLE = '——基于多分馆运营数据的案例分析'
TITLE_EN = 'A Study on the Lending Service Efficiency of Urban Community Libraries'

P = {}  # 正文段落库：键 → 文字（可含行内标记，见 runs()）

P['abs1'] = (
    '社区图书馆是城市公共文化服务体系的基层节点，其借阅服务效率直接关系到公共文化资源能否被居民充分利用。'
    '近年来各地新建了大量社区分馆，馆舍面积和馆藏数量增长较快，但借阅量并没有同步提高，部分分馆出现了“有馆无人”的现象。'
    '如何在有限的经费和人员条件下提高分馆的服务产出，成为基层文化管理部门普遍关心的问题。'
)
P['abs2'] = (
    '本文以某市一个由十二个社区分馆组成的总分馆体系为案例，收集了各分馆连续三年的运营数据，'
    '选取馆舍面积、馆藏册数、工作人员数和年度经费作为投入指标，以年度借阅册次、到馆人次和活动场次作为产出指标，'
    '运用数据包络分析方法测算各分馆的综合效率、纯技术效率和规模效率，并结合访谈资料分析效率差异的成因。'
)
P['abs3'] = (
    '研究发现：样本分馆的综合效率均值为 0.78，约三分之一的分馆处于效率前沿；效率损失主要来自纯技术效率不足，'
    '而不是规模不当；开放时间与居民作息的匹配程度、图书更新频率和志愿者参与程度是影响效率的三个主要因素。'
    '据此，本文从错峰开放、按需采购和志愿服务常态化三个方面提出了改进建议。'
)
P['absen1'] = (
    'Community libraries are the grassroots nodes of the urban public cultural service system, and the efficiency of their '
    'lending services determines whether public cultural resources are fully used by residents. Taking a central-branch '
    'system of twelve *community library* branches in a sample city as the case, this thesis collects three years of '
    'operating data and applies data envelopment analysis to measure the overall, pure technical and scale efficiency of each branch.'
)
P['absen2'] = (
    'The results show that the mean overall efficiency of the sample branches is 0.78 and that about one third of the '
    'branches lie on the efficiency frontier. Most of the efficiency loss comes from insufficient pure technical efficiency '
    'rather than from inappropriate scale. Opening hours, the frequency of collection renewal and volunteer participation '
    'are the three main factors behind the differences. Suggestions are made on staggered opening, demand-driven '
    'acquisition and regular volunteer service.'
)

P['c1a'] = (
    '　　随着城市公共文化服务体系建设的推进，社区图书馆的数量在过去十年间增长较快。'
    '与区级、市级图书馆相比，社区图书馆离居民更近、开放更灵活，被视为打通公共文化服务“最后一公里”的重要载体^[1]^。'
    '然而，馆舍和馆藏的增加并不必然带来服务产出的增加。已有调查显示，不少社区分馆的年均借阅量不足区级馆的十分之一，'
    '部分分馆工作日的到馆人次长期维持在个位数[2]。'
)
P['c1b'] = (
    '　　造成这种局面的原因是多方面的：一是分馆选址多服从于社区用房的现有条件，而不是居民的实际需求；'
    '二是分馆的开放时间往往与机关作息同步，居民下班后恰好闭馆；三是馆藏更新依赖总馆统一配送，'
    '难以反映各社区读者的不同偏好^[3,4]^。这些问题都指向同一个核心：在投入既定的条件下，分馆的服务效率还有多大的提升空间。'
)
P['c1c'] = (
    '　　从理论上看，公共图书馆效率评价的研究已有较多积累，但多数研究以区县级以上的图书馆为对象，'
    '针对社区分馆这一层级的研究相对较少[5-7]。社区分馆规模小、数据记录不完整，现有的指标体系未必适用。'
    '本文尝试在这一层级上做一次细致的案例分析，补充已有研究的不足{fn1}。'
)
P['c1d'] = (
    '　　从实践上看，本文的测算结果可以帮助基层文化管理部门识别效率偏低的分馆，并找到具体的改进方向。'
    '与简单比较借阅量相比，效率评价同时考虑投入和产出，能够区分“投入少所以产出少”和“投入不少但产出少”两种情况，'
    '从而为经费和人员的调配提供更有针对性的依据。'
)
P['c1e'] = (
    '　　本文的研究内容主要包括以下几个方面：'
)
P['c1f'] = (
    '　　本文采用案例研究与定量分析相结合的方法。定量部分使用数据包络分析，测算各分馆在规模报酬可变假设下的效率值；'
    '定性部分对总馆管理人员、分馆工作人员和读者共二十余人进行了半结构化访谈，用来解释定量结果。'
    '数据包络分析不需要预先设定生产函数的形式，适合处理多投入、多产出的公共服务机构，这是本文选择它的主要原因。'
)
P['c1g'] = (
    '　　本文的技术路线如图 1.1 所示。首先通过文献梳理确定评价指标，然后收集样本分馆的运营数据并测算效率，'
    '再结合访谈资料分析效率差异的成因，最后提出改进建议。'
)
P['c1h'] = (
    '　　全文共分三章。第一章为绪论，介绍研究背景、研究意义、研究内容与方法；第二章为文献综述与理论基础，'
    '梳理公共图书馆效率评价的相关研究，并介绍本文使用的分析框架；第三章为案例分析与实证检验，'
    '测算样本分馆的效率，分析影响因素，并给出结论与建议。'
)

P['c2a'] = (
    '国外对公共图书馆效率的研究起步较早。早期研究主要采用比率分析，例如人均借阅册次、每平方米借阅量等，'
    '这类指标直观易懂，但只能反映单一投入与单一产出之间的关系[8]。二十世纪九十年代以后，数据包络分析和随机前沿分析'
    '逐渐被引入图书馆领域，研究者开始同时考虑多种投入和产出^[9]^。'
)
P['c2b'] = (
    '国内的相关研究大致始于本世纪初。早期文献多以省级、市级公共图书馆为样本，讨论地区间的效率差异；'
    '近年来，随着总分馆制的推广，开始有研究关注区县级图书馆和乡镇分馆的效率问题[10]。'
    '总的来看，国内研究在指标选择上较为一致，投入端多选馆舍面积、馆藏和人员，产出端多选借阅量和到馆人次。'
)
P['c2c'] = (
    '已有研究的不足主要有两点。其一，研究对象集中在较高层级的图书馆，社区分馆的研究较少，'
    '而社区分馆在服务人群、运营方式上与大馆有明显不同；其二，多数研究止于效率测算，'
    '对效率差异成因的解释较为笼统，缺少来自一线的证据{fn2}。表 2.1 归纳了几类代表性研究的主要观点。'
)
P['c2d'] = (
    '数据包络分析由运筹学领域提出，用于评价一组决策单元的相对效率[11]。'
    '其基本思想是：根据所有决策单元的投入和产出数据构造一个生产前沿，落在前沿上的单元效率为 1，'
    '不在前沿上的单元效率小于 1，其与前沿的距离反映了效率损失的程度。'
)
P['c2e'] = (
    '在规模报酬不变的假设下得到的效率称为综合效率；在规模报酬可变的假设下得到的效率称为纯技术效率；'
    '两者之比称为规模效率。若用 θ{sub:j} 表示第 j 个分馆的综合效率，则 θ{sub:j} 可以分解为纯技术效率与规模效率的乘积。'
    '社区分馆的规模多由社区用房决定，管理者很难在短期内调整，因此本文更关注纯技术效率。'
)
P['c2f'] = (
    '新公共服务理论强调，公共服务的目标是满足公民的需要，而不仅仅是完成上级下达的指标^[12]^。'
    '这一理论为本文提供了解释框架：社区分馆的效率不仅取决于投入多少，还取决于服务供给与居民需求的匹配程度。'
    '开放时间、馆藏结构和活动安排，都可以看作供给与需求之间的匹配问题。'
)
P['c2g'] = (
    '在这一框架下，本文把影响分馆效率的因素分为三类：一是时间匹配，即开放时段与居民空闲时段的重合程度；'
    '二是内容匹配，即馆藏和活动与读者偏好的契合程度；三是参与程度，即居民和志愿者参与分馆运营的深度。'
    '第三章将用访谈资料逐一检验这三类因素。'
)

P['c3a'] = (
    '\t样本来自某市一个区的总分馆体系。该体系由一个区级总馆和十二个社区分馆组成，分馆由总馆统一采购和配送图书，'
    '各分馆的日常运营由街道和总馆共同负责。为保护受访者，文中各分馆以字母 A 至 L 代称。'
    '表 3.1 列出了样本分馆的基本情况。'
)
P['c3b'] = (
    '从表 3.1 可以看出，各分馆的规模差异较大：最大的分馆馆舍面积约为最小分馆的四倍，馆藏册数相差近三倍。'
    '这种差异主要来自社区用房条件的不同，而不是规划上的有意安排。'
)
P['c3c'] = (
    '    投入指标选取馆舍面积、馆藏册数、工作人员数和年度经费四项，产出指标选取年度借阅册次、到馆人次和活动场次三项。'
    '指标的选取参考了已有研究的通行做法，同时考虑了社区分馆的数据可得性。'
    '根据经验法则，决策单元的数量应不少于投入与产出指标数之和的两倍，本文的样本量满足这一要求。'
)
P['c3d1'] = '馆舍面积、馆藏册数反映物质条件，工作人员数和年度经费反映运营投入。其中年度经费只计日常运营经费，不含一次性的装修和设备投入。'
P['c3d2'] = '借阅册次和到馆人次来自总馆的管理系统，活动场次来自各分馆的工作台账。三项产出之间的相关系数在 0.6 左右，信息有一定重叠但不完全相同。'
P['c3e'] = (
    '效率测算的结果见表 3-2。三年间，样本分馆综合效率的均值分别为 0.74、0.77 和 0.82，呈逐年上升的趋势；'
    '处于效率前沿的分馆由三个增加到五个。纯技术效率的均值始终低于规模效率，说明效率损失主要来自管理和运营方面，'
    '而不是规模不当。'
)
P['c3f'] = (
    '表 3.2 的结果还显示，分馆 C、F、K 三年都处于效率前沿，而分馆 B、H 三年都排在最后。'
    '前者的共同特点是周末和晚间开放，后者则基本按工作日作息开放。图 3.1 给出了各分馆的年度借阅量。'
)
P['c3g'] = (
    '为了检验上述结论是否依赖于指标的选取，本文分别去掉一个投入指标或一个产出指标，重新测算效率。'
    '结果显示，各分馆效率值的排序基本不变，Spearman 秩相关系数均在 0.85 以上；回归的拟合优度 R{sup:2} 为 0.71。'
    '表 3.3 给出了主要的稳健性检验结果。'
)
P['c3h'] = (
    '访谈资料与定量结果相互印证。效率较高的分馆，工作人员普遍提到“下班后来的人最多”“周末带孩子来的家长多”，'
    '因此主动调整了开放时间；效率较低的分馆，工作人员则多表示开放时间由街道统一规定，自己无权调整。'
    '在馆藏方面，效率较高的分馆会定期向总馆提交读者的荐购清单，而效率较低的分馆基本被动接受配送。'
)
P['c3i'] = (
    '综上所述，本文得到三点结论：第一，样本分馆的效率总体处于中等水平，且逐年改善；'
    '第二，效率损失主要来自纯技术效率不足；第三，开放时间、馆藏更新和志愿者参与是影响效率的主要因素。'
    '根据这些结论，本文提出以下建议：'
)
P['c3j'] = (
    '本文的研究也有不足之处：样本只来自一个区，结论能否推广到其他地区还需要更多的检验；'
    '访谈对象以工作人员为主，读者的声音还不够充分。这些都留待以后的研究进一步完善。'
)

# ---- 补充段落（让篇幅接近真实的学位论文）
P['c1b2'] = (
    '　　从需求端看，居民对社区阅读空间的期待也在变化。过去，社区图书室的主要功能是借书还书；现在，'
    '家长希望有适合孩子的亲子阅读区，老年读者希望有大字本和报刊阅览，上班族则更看重晚间和周末能否进馆。'
    '需求的多样化意味着同样的馆舍和馆藏，在不同的开放安排和服务方式下，可能带来差别很大的服务产出。'
    '如果只看投入的增长而不看投入的使用情况，就难以判断新增的经费和人员是否用在了合适的地方。'
)
P['c1d2'] = (
    '　　此外，本文的分析框架也可以为其他类型的基层公共服务设施提供参考。社区文化活动中心、社区体育场地、'
    '社区卫生服务站等设施同样面临“建得多、用得少”的问题，它们的效率评价同样需要同时考虑投入与产出，'
    '同样需要区分规模因素和管理因素。本文在指标选择、数据处理和成因分析方面的做法，可以在这些领域加以借鉴。'
)
P['c1e2'] = (
    '　　上述四项内容之间是递进的关系：文献梳理为指标体系提供依据，指标体系决定了数据收集的范围，'
    '效率测算给出“哪些分馆效率低、低在哪里”的答案，成因分析则回答“为什么低、怎样改进”的问题。'
    '其中，效率测算和成因分析是本文的重点，分别在第三章的前后两部分展开。'
)
P['c1f2'] = (
    '　　访谈分两轮进行。第一轮在数据收集之前，主要了解各分馆的运营方式、开放时间和馆藏来源，'
    '用来修正指标的口径；第二轮在效率测算之后，选取效率最高和最低的各三个分馆，'
    '请工作人员解释本馆的服务安排，并请部分读者谈谈到馆的原因和不到馆的原因。每次访谈约四十分钟，'
    '访谈记录经整理后按主题编码。'
)
P['c1f3'] = (
    '　　定量数据来自三个渠道：总馆的图书管理系统提供借阅册次和到馆人次，各分馆的工作台账提供活动场次和志愿者服务时长，'
    '街道的财务报表提供年度运营经费。三个渠道的数据在统计口径上略有差异，例如部分分馆把总馆组织的流动服务计入本馆活动场次。'
    '对于这类情况，本文按总馆的统计口径统一调整，并在第三章说明调整的方法。'
)
P['c1h2'] = (
    '　　三章之间的逻辑是：第一章提出问题，说明为什么要研究社区分馆的效率；第二章准备工具，'
    '说明用什么方法、从哪些角度去研究；第三章回答问题，给出测算结果，并结合访谈资料解释结果。'
    '结论与建议放在第三章的最后一节，不再单列一章。'
)
P['c2a2'] = (
    '在指标选择方面，国外研究的投入指标通常包括馆藏量、工作人员数、开放时数和经费支出，'
    '产出指标通常包括借阅量、到馆人次、参考咨询次数和活动参与人次。也有研究把读者满意度作为产出，'
    '但满意度数据需要专门的问卷调查，获取成本较高，因而使用得并不普遍^[13]^。'
)
P['c2a3'] = (
    '在影响因素方面，国外研究较多关注地区的人口特征和图书馆的管理方式。一般认为，服务人口的受教育程度、'
    '年龄结构和收入水平会影响借阅需求；开放时间的长短和时段、馆藏更新的频率、是否提供数字服务等管理因素，'
    '则会影响需求能否转化为实际的借阅[14]。这些研究为本文分析社区分馆的效率差异提供了思路。'
)
P['c2b2'] = (
    '在研究方法上，国内研究大多采用数据包络分析的基本模型，也有研究使用超效率模型对多个有效单元进一步排序，'
    '或者使用 Malmquist 指数分析效率随时间的变化。在样本层级上，以省级和市级图书馆为样本的研究占多数，'
    '以街道、社区一级的分馆为样本的研究还很少见，这与分馆数据的可得性有直接关系。'
)
P['c2c2'] = (
    '从表 2.1 可以看出，几类研究各有侧重：比率分析简单直观，适合日常监测；前沿分析能够同时考虑多种投入和产出，'
    '适合横向比较；影响因素分析和总分馆研究则更关注效率差异背后的原因。'
    '本文以前沿分析为主，同时借鉴影响因素分析的思路，用访谈资料解释测算结果。'
)
P['c2d2'] = (
    '数据包络分析有投入导向和产出导向两种形式。投入导向关心的是：在产出不变的条件下，投入最多可以减少多少；'
    '产出导向关心的是：在投入不变的条件下，产出最多可以增加多少。社区分馆的馆舍、馆藏和人员在短期内很难减少，'
    '管理者真正能够努力的方向是在现有条件下多提供服务，因此本文采用**产出导向**的模型。'
)
P['c2f2'] = (
    '与强调效率和成本的传统管理理论不同，新公共服务理论更强调公共机构对公民需求的回应。'
    '对社区分馆而言，回应居民的需求不仅意味着开放更长的时间，还意味着在居民方便的时段开放、'
    '提供居民真正想读的图书、组织居民愿意参加的活动。这些做法未必增加投入，却可能显著增加服务产出。'
)
P['c2g2'] = (
    '需要说明的是，三类因素之间并不是相互独立的。例如，志愿者的参与往往使分馆有能力延长开放时间，'
    '读者荐购的图书往往会吸引更多读者到馆参加读书活动。因此，本文在分析时不追求精确地分离每一类因素的贡献，'
    '而是关注效率高的分馆和效率低的分馆在这三方面的做法有什么系统性的差异。'
)
P['c3a2'] = (
    '数据收集历时约四个月。研究者先向总馆提交了数据需求清单，由总馆从管理系统中导出各分馆的借阅和到馆数据；'
    '再逐一走访十二个分馆，核对工作台账中的活动记录，并向街道收集分馆的运营经费数据。'
    '对于缺失的个别月份数据，本文按相邻月份的平均值补齐，补齐的数据不超过全部数据的百分之三。'
)
P['c3c2'] = (
    '在数据处理上，本文对各项指标做了两点调整：一是把总馆组织、在分馆举办的活动计入所在分馆的活动场次，'
    '因为这类活动同样占用了分馆的场地和人员；二是把馆舍面积中不对读者开放的办公和仓储面积扣除，'
    '只计读者实际可用的面积。调整后的指标更能反映分馆为读者提供服务的真实条件。'
)
P['c3e2'] = (
    '从各分馆的情况看，效率值的分布比较分散：最高的分馆三年都处于效率前沿，最低的分馆综合效率只有 0.45 左右。'
    '规模效率的差异相对较小，绝大多数分馆的规模效率都在 0.9 以上，这说明分馆的规模本身并不是效率差异的主要来源，'
    '即使是面积最小的分馆，只要运营得当，同样可以处于效率前沿。'
)
P['c3f2'] = (
    '从图 3.1 可以看出，各分馆第三年的借阅量差异明显，借阅量最高的分馆约为最低分馆的五倍以上。'
    '值得注意的是，借阅量高的分馆并不都是规模大的分馆：分馆 C 的馆舍面积在样本中只排第五，'
    '借阅量却排在第一位。这与效率测算的结果是一致的，说明单看借阅量和单看规模都不足以评价分馆的表现。'
)
P['c3g2'] = (
    '此外，本文还用第三年的数据单独测算了一次效率，并与三年合并测算的结果比较。'
    '两者给出的前沿分馆基本相同，只有分馆 E 在单独测算时进入前沿，这与该分馆第三年延长了周末开放时间有关。'
    '总体来看，主要结论对指标选择和样本期间的变化并不敏感。'
)
P['c3h2'] = (
    '在志愿服务方面，效率较高的分馆大多建立了固定的志愿者队伍，志愿者承担了图书整理、借还服务和活动组织等工作，'
    '使分馆有能力在工作人员下班后继续开放；效率较低的分馆则主要依靠临时招募的志愿者，'
    '服务时间不固定，难以支撑常态化的晚间和周末开放。'
)
P['c3i2'] = (
    '这些建议的共同点是：不需要大幅增加投入，而是通过调整服务的时间、内容和方式，让现有的馆舍、馆藏和人员发挥更大的作用。'
    '对于基层文化管理部门而言，这类改进的成本较低，见效较快，可以优先在效率较低的分馆试行，'
    '再根据试行的效果逐步推广。'
)
P['c3j2'] = (
    '今后的研究可以在三个方面继续推进：一是扩大样本范围，比较不同城市、不同管理模式下社区分馆的效率；'
    '二是延长观察期间，分析开放时间调整、馆藏更新等改革措施对效率的长期影响；'
    '三是增加读者调查，把读者满意度纳入产出指标，使效率评价更全面地反映分馆的服务质量。'
)

P['fn1'] = '本文所称“社区图书馆”，指由街道或社区举办、纳入区级总分馆体系管理的基层图书馆，不含学校图书馆和企业图书室。'
P['fn2'] = '一线证据指来自分馆工作人员和读者的访谈、观察记录等一手资料，与统计年鉴等二手数据相对。'

P['ack1'] = (
    '　　论文完成之际，首先感谢我的导师。从选题、调研到写作，导师都给予了耐心的指导，'
    '每一稿都逐字批改，让我学会了如何把一个模糊的问题变成可以研究的问题。'
)
P['ack2'] = (
    '　　感谢样本分馆的各位工作人员和接受访谈的读者，没有他们的支持，本文的数据收集无法完成。'
    '感谢同门在写作期间的讨论和帮助。最后，感谢家人一直以来的理解和支持。'
)

REFS_ZH = [
    '赵某某. 社区图书馆服务效能评价研究[J]. 示例图书馆学刊, 2019, 38(5): 12-20.',
    '钱某某, 孙某某. 城市基层公共文化设施利用状况调查[J]. 示例公共服务评论, 2020, 12(2): 33-41.',
    '李某某. 总分馆制下分馆运营模式比较[J]. 示例图书情报研究, 2018, 29(4): 56-63.',
    '周某某, 吴某某. 公共图书馆开放时间与读者到馆行为[J]. 示例图书馆学刊, 2021, 40(1): 77-85.',
    '郑某某. 公共图书馆效率评价方法综述[J]. 示例情报科学, 2017, 35(9): 101-108.',
    '王某某. 基于数据包络分析的区县图书馆效率研究[D]. 示例市: 示例大学, 2022.',
]
REFS_EN = [
    'Doe J, Roe R. Measuring the efficiency of public library branches[J]. Journal of Example Library Studies, 2018, 12(3): 45-61.',
    'Moe K. Performance indicators for small public libraries[J]. Example Review of Information Services, 2016, 8(1): 9-22.',
    'Poe L, Doe J. Stochastic frontier analysis of municipal libraries[J]. Journal of Example Public Economics, 2019, 21(4): 300-318.',
    'Roe R. Branch libraries and neighbourhood use: a panel study[J]. Example Library Quarterly, 2021, 30(2): 120-139.',
    'Zoe M. Data envelopment analysis: a practical guide[M]. Example City: Example Press, 2015.',
    'Lowe T. Public service as service to citizens[J]. Example Administration Review, 2014, 18(6): 512-524.',
    'Hoe P, Moe K. Collection size, opening hours and library use[J]. Example Journal of Librarianship, 2017, 49(2): 88-101.',
    'Joe S. Determinants of public library circulation: evidence from branch data[J]. Example Library Research, 2020, 15(1): 33-52.',
]

# ------------------------------------------------------------------ 行内标记 → 片段
# ^[1]^ 上标的引用标注；{sup:x} 上标；{sub:x} 下标；{fn1} 脚注；*x* 斜体；**x** 加粗

TOKEN = re.compile(r'\^(.+?)\^|\{sup:(.+?)\}|\{sub:(.+?)\}|\{(fn\d+)\}|\*\*(.+?)\*\*|\*(.+?)\*')


def runs(s):
    """行内标记 → [(文字, 格式)]，格式是 '', 'sup', 'sub', 'b', 'i' 或 ('fn', 名字)。"""
    out, pos = [], 0
    for m in TOKEN.finditer(s):
        if m.start() > pos:
            out.append((s[pos:m.start()], ''))
        sup, sup2, sub, fn, b, i = m.groups()
        if sup or sup2:
            out.append((sup or sup2, 'sup'))
        elif sub:
            out.append((sub, 'sub'))
        elif fn:
            out.append(('', ('fn', fn)))
        elif b:
            out.append((b, 'b'))
        else:
            out.append((i, 'i'))
        pos = m.end()
    if pos < len(s):
        out.append((s[pos:], ''))
    return out


def plain(s):
    return ''.join(t for t, f in runs(s))


def norm(s):
    return re.sub(r'[\s ​-‍⁠　﻿]+', '', s)


def md_inline(s):
    out = []
    for t, f in runs(s):
        if f == 'sup':
            out.append(f'<sup>{t}</sup>')
        elif f == 'sub':
            out.append(f'<sub>{t}</sub>')
        elif f == 'b':
            out.append(f'**{t}**')
        elif f == 'i':
            out.append(f'*{t}*')
        elif isinstance(f, tuple):
            out.append(f'[^{f[1]}]')
        else:
            out.append(t.replace('\t', '').lstrip(' ') if not out else t)
    return ''.join(out)


# ------------------------------------------------------------------ docx 的 XML 片段

def rpr(b=False, i=False, sz=None, va=None, font=None, rstyle=None):
    x = ''
    if rstyle:
        x += f'<w:rStyle w:val="{rstyle}"/>'
    if font:
        x += f'<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="{font}"/>'
    if b:
        x += '<w:b/><w:bCs/>'
    if i:
        x += '<w:i/><w:iCs/>'
    if sz:
        x += f'<w:sz w:val="{int(sz * 2)}"/><w:szCs w:val="{int(sz * 2)}"/>'
    if va:
        x += f'<w:vertAlign w:val="{va}"/>'
    return f'<w:rPr>{x}</w:rPr>' if x else ''


def r(text, split=False, **kw):
    """一个或几个 run。split 时把文字随机切成 2～3 段同格式的 run（Word 经常这样）。"""
    if text == '':
        return ''
    pieces = [text]
    if split and len(text) > 12:
        k = rng.randint(1, 2)
        cuts = sorted(rng.sample(range(1, len(text)), k))
        pieces = [text[a:b] for a, b in zip([0] + cuts, cuts + [len(text)])]
    out = ''
    for piece in pieces:
        inner = ''
        for j, seg in enumerate(piece.split('\t')):
            if j:
                inner += '<w:tab/>'
            if seg:
                inner += f'<w:t xml:space="preserve">{escape(seg)}</w:t>'
        out += f'<w:r>{rpr(**kw)}{inner}</w:r>'
    return out


def field(instr, result, **kw):
    return (
        f'<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        f'<w:r><w:instrText xml:space="preserve"> {escape(instr)} </w:instrText></w:r>'
        f'<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
        f'{r(result, **kw)}'
        f'<w:r><w:fldChar w:fldCharType="end"/></w:r>'
    )


def ppr(style=None, align=None, num=None, first_chars=None, page_break=False, tabs=None, hanging=None):
    x = ''
    if style:
        x += f'<w:pStyle w:val="{style}"/>'
    if page_break:
        x += '<w:pageBreakBefore/>'
    if num:
        x += f'<w:numPr><w:ilvl w:val="{num[1]}"/><w:numId w:val="{num[0]}"/></w:numPr>'
    if tabs:
        x += f'<w:tabs><w:tab w:val="right" w:leader="dot" w:pos="{tabs}"/></w:tabs>'
    if first_chars:
        x += f'<w:ind w:firstLineChars="{first_chars}" w:firstLine="{first_chars * 12 // 5}"/>'
    if hanging:
        x += f'<w:ind w:left="{hanging}" w:hanging="{hanging}"/>'
    if align:
        x += f'<w:jc w:val="{align}"/>'
    return f'<w:pPr>{x}</w:pPr>' if x else ''


FN_IDS = {'fn1': 1, 'fn2': 2}


def body_runs(s, split=True, **kw):
    out = ''
    for t, f in runs(s):
        if f == 'sup':
            out += r(t, va='superscript', **kw)
        elif f == 'sub':
            out += r(t, va='subscript', **kw)
        elif f == 'b':
            out += r(t, b=True, **kw)
        elif f == 'i':
            out += r(t, i=True, **kw)
        elif isinstance(f, tuple):
            out += f'<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="{FN_IDS[f[1]]}"/></w:r>'
        else:
            out += r(t, split=split, **kw)
    return out


# ------------------------------------------------------------------ 逻辑块
# 每块：docx 的 XML（或图片/分节等动作）、md 的文字、两份答案

ITEMS = []  # dict(kind, role, xml|..., md, ans_docx, ans_md)


def add(role, xml, md, text, num=None, md_text=None, md_num=None, md_role=None):
    """一个段落块。text 是 docx 读入后正文文字（不含自动编号）；md 那边默认同 docx。"""
    ITEMS.append(dict(kind='p', role=role, xml=xml, md=md, ans_docx=dict(role=role, text=norm(text), **({'num': num} if num else {})),
                      ans_md=dict(role=md_role or role, text=norm(md_text if md_text is not None else text), **({'num': md_num} if md_num else {}))))


def blank(n=1, page_break=False):
    """空段落（排版用的空行、只装分页符的段落）。不成块。"""
    for k in range(n):
        br = '<w:r><w:br w:type="page"/></w:r>' if page_break and k == n - 1 else ''
        ITEMS.append(dict(kind='blank', xml=f'<w:p>{br}</w:p>'))


def cover(text, sz, b=False, align='center', font='黑体'):
    add('cover', f'<w:p>{ppr(align=align)}{r(text, b=b, sz=sz, font=font)}</w:p>', text, text)


def body(key, style=None, first_chars=None, role='body', md_key=None):
    s = P[key]
    xml = f'<w:p>{ppr(style=style, first_chars=first_chars)}{body_runs(s)}</w:p>'
    add(role, xml, md_inline(s), plain(s))
    m = re.search(r'\{(fn\d+)\}', s)
    if m:  # 脚注块紧跟在引用它的块后面
        fn = m.group(1)
        ITEMS.append(dict(kind='fn', role='footnote', ans_docx=dict(role='footnote', text=norm(P[fn])), ans_md=dict(role='footnote', text=norm(P[fn]))))


BOOKMARK = [0]
TOC = []  # (级别, 显示文字, 页码, 书签名)


def bm(text_xml, level, shown, page):
    BOOKMARK[0] += 1
    name = f'_Toc{20260000 + BOOKMARK[0]}'
    TOC.append((level, shown, page, name))
    return f'<w:bookmarkStart w:id="{BOOKMARK[0]}" w:name="{name}"/>{text_xml}<w:bookmarkEnd w:id="{BOOKMARK[0]}"/>'


def heading(role, text, *, page, level, style=None, num=None, numtext=None, sz=None, b=False, align=None, font=None, md_level=None, toc=True, page_break=False):
    """标题。num=(numId, ilvl) 时是自动编号，numtext 是它显示出来的样子；否则编号在 text 里手打。"""
    shown = (numtext + ' ' if numtext else '') + text
    runs_xml = r(text, b=b, sz=sz, font=font)
    if toc:
        runs_xml = bm(runs_xml, level, shown, page)
    xml = f'<w:p>{ppr(style=style, num=num, align=align, page_break=page_break)}{runs_xml}</w:p>'
    md = '#' * (md_level or level) + ' ' + shown
    add(role, xml, md, text, num=numtext, md_text=shown)


# 自动编号的 numId（numbering.xml 里另加）
NUM_CHAP = 90   # 多级：第%1章 / %1.%2 / %1.%2.%3，从第二章开始
NUM_LIST = 91   # （%1）
NUM_REF = 92    # [%1]，从 7 开始
NUM_BUL = 93    # 项目符号（Symbol 字体的 F0B7）

# ---- 封面
cover('示例大学', 26, b=True)
cover('硕士学位论文', 22, b=True)
cover('（专业学位）', 16, b=False, font='宋体')
blank(3)
cover(TITLE, 18, b=True)
cover(SUBTITLE, 16, b=False)
add('cover', f'<w:p>{ppr(align="center")}{r(TITLE_EN, sz=14)}</w:p>', TITLE_EN, TITLE_EN)
blank(4)
for line in ['作者姓名：示例作者', '指导教师：示例导师　教授', '专业名称：公共管理', '论文提交日期：二〇二六年四月', '学位授予单位：示例大学']:
    add('cover', f'<w:p>{ppr(first_chars=600)}{r(line, sz=14, font="宋体")}</w:p>', line, line)
blank(1, page_break=True)

# ---- 声明
DECL1 = '本人呈交的学位论文是本人在导师指导下独立完成的研究成果。除文中已经注明引用的内容外，本论文不含任何其他个人或集体已经发表或撰写过的研究成果。对本文的研究作出重要贡献的个人和集体，均已在文中以明确方式标明。本声明的法律结果由本人承担。'
DECL2 = '本人同意学校根据有关规定保留并向有关部门送交论文的纸质版和电子版，允许论文被查阅和借阅。本人授权学校将本论文的全部或部分内容编入有关数据库进行检索，可以采用影印、缩印或扫描等复制手段保存和汇编本论文。'
for title, txt, sig in [('学位论文原创性声明', DECL1, ['声明人（签名）：', '年　　月　　日']), ('学位论文使用授权声明', DECL2, ['声明人（签名）：　　　　　　　导师（签名）：', '年　　月　　日'])]:
    add('declaration-title', f'<w:p>{ppr(align="center")}{r(title, b=True, sz=16, font="黑体")}</w:p>', '**' + title + '**', title)
    blank(1)
    add('body', f'<w:p>{ppr(first_chars=200)}{r(txt, split=True)}</w:p>', txt, txt)
    blank(2)
    add('signature', f'<w:p>{ppr(align="right")}{r(sig[0] + "　　　　　　")}</w:p>', sig[0], sig[0])
    add('signature', f'<w:p>{ppr(align="right")}{r("　　" + sig[1])}</w:p>', sig[1], sig[1])
    blank(3)
ITEMS[-1] = dict(kind='blank', xml='<w:p><w:r><w:br w:type="page"/></w:r></w:p>')

# ---- 中文摘要：正文样式直接改字号加粗
add('abstract-title', f'<w:p>{ppr(align="center")}{r("摘　要", b=True, sz=16, font="黑体")}</w:p>', '# 摘　要', '摘　要')
for k in ['abs1', 'abs2', 'abs3']:
    body(k, first_chars=200)
KW = '社区图书馆；借阅服务；效率评价；数据包络分析'
add('keywords', f'<w:p>{r("关键词：", b=True, font="黑体")}{r(KW)}</w:p>', '**关键词：**' + KW, '关键词：' + KW)

# ---- 英文摘要：用了标题 1 样式，内容控件外的普通段落
add('abstract-en-title', f'<w:p>{ppr(style="Heading1", align="center", page_break=True)}{r("ABSTRACT")}</w:p>', '# ABSTRACT', 'ABSTRACT')
for k in ['absen1', 'absen2']:
    body(k)
KWE = 'Community Library; Lending Service; Efficiency Evaluation; Data Envelopment Analysis'
add('keywords-en', f'<w:p>{r("Key Words: ", b=True)}{r(KWE)}</w:p>', '**Key Words:** ' + KWE, 'Key Words: ' + KWE)

# 目录放在后面生成（要等标题都登记了页码），先占位
ITEMS.append(dict(kind='toc'))
ITEMS.append(dict(kind='section'))  # 分节符：前置部分和正文分节（页码另起）

# ---- 第一章：标题 1 样式 + 手打编号（全角空格）
heading('heading1', '第一章　绪论', page=1, level=1, style='Heading1')
heading('heading2', '1.1 研究背景与意义', page=1, level=2, style='Heading2')
heading('heading3', '1.1.1 研究背景', page=1, level=3, style='Heading3')
body('c1a')
body('c1b')
body('c1b2')
# 直接格式：正文样式，小四加粗
heading('heading3', '1.1.2　研究意义', page=2, level=3, sz=12, b=True, font='黑体')
body('c1c')
body('c1d')
body('c1d2')
# 直接格式：四号加粗
heading('heading2', '1.2 研究内容与方法', page=3, level=2, sz=14, b=True, font='黑体')
heading('heading3', '1.2.1 研究内容', page=2, level=3, style='ThesisH3')
body('c1e')
LIST = [
    '梳理公共图书馆效率评价的相关文献，归纳常用的评价方法和指标；',
    '收集样本分馆连续三年的运营数据，构建投入产出指标体系；',
    '运用数据包络分析测算各分馆的效率，比较不同分馆之间的差异；',
    '结合访谈资料分析效率差异的成因，并提出改进建议。',
]
for k, t in enumerate(LIST):
    add('list-item', f'<w:p>{ppr(style="ListParagraph", num=(NUM_LIST, 0))}{r(t, split=True)}</w:p>', f'{k + 1}. {t}', t, num=f'（{k + 1}）', md_num=f'{k + 1}.')
body('c1e2')
heading('heading3', '1.2.2 研究方法', page=3, level=3, style='Heading3')
body('c1f')
body('c1f2')
body('c1f3')
heading('heading3', '1.2.3 技术路线', page=3, level=3, style='Heading3')
body('c1g')
ITEMS.append(dict(kind='img', role='figure', file='fig1.png', width=Cm(13), ans=dict(role='figure', text='')))
add('figure-caption', f'<w:p>{ppr(align="center")}{r("图 1.", sz=10.5, font="黑体")}<w:fldSimple w:instr=" SEQ 图 \\* ARABIC \\s 1 ">{r("1", sz=10.5, font="黑体")}</w:fldSimple>{r(" 本文的技术路线", sz=10.5, font="黑体")}</w:p>',
    '图 1.1 本文的技术路线', '图 1.1 本文的技术路线')
heading('heading2', '1.3 论文结构安排', page=5, level=2, style='Heading2')
body('c1h')
body('c1h2')

# ---- 第二章：正文样式直接改成三号加粗居中 + 自动编号（多级列表从“第二章”起）
heading('heading1', '文献综述与理论基础', page=6, level=1, num=(NUM_CHAP, 0), numtext='第二章', sz=16, b=True, align='center', font='黑体', page_break=True)
heading('heading2', '国内外研究现状', page=6, level=2, style='Heading2', num=(NUM_CHAP, 1), numtext='2.1')
heading('heading3', '国外研究现状', page=5, level=3, style='Heading3', num=(NUM_CHAP, 2), numtext='2.1.1')
body('c2a', first_chars=200)
body('c2a2', first_chars=200)
body('c2a3', first_chars=200)
heading('heading3', '国内研究现状', page=5, level=3, style='Heading3', num=(NUM_CHAP, 2), numtext='2.1.2')
body('c2b', first_chars=200)
body('c2b2', first_chars=200)
heading('heading3', '研究述评', page=6, level=3, sz=12, b=True, font='黑体', num=(NUM_CHAP, 2), numtext='2.1.3')
body('c2c', first_chars=200)

TABLES = {}
TABLES['t21'] = dict(
    widths=[2000, 2600, 3700],
    header=1,
    rows=[
        ['研究类型', '常用方法', '主要观点'],
        ['比率分析', '人均指标、单位面积指标', '直观易懂，只反映单一投入与单一产出的关系'],
        ['前沿分析', '数据包络分析、随机前沿分析', '同时考虑多种投入和产出，可以识别效率损失'],
        ['影响因素分析', '回归分析、案例访谈', '开放时间、馆藏更新和服务方式影响效率'],
        ['总分馆研究', '比较研究、问卷调查', '分馆运营受总馆配送和街道管理的双重约束'],
    ],
)
add('table-caption', f'<w:p>{ppr(align="center")}{r("表 2.1 公共图书馆效率研究的主要类型", sz=10.5, font="黑体")}</w:p>', '表 2.1 公共图书馆效率研究的主要类型', '表 2.1 公共图书馆效率研究的主要类型')
ITEMS.append(dict(kind='tbl', key='t21'))
add('table-source', f'<w:p>{r("资料来源：作者根据文献整理。", sz=10.5)}</w:p>', '资料来源：作者根据文献整理。', '资料来源：作者根据文献整理。')
body('c2c2', first_chars=200)

heading('heading2', '理论基础', page=8, level=2, style='Heading2', num=(NUM_CHAP, 1), numtext='2.2')
heading('heading3', '数据包络分析', page=6, level=3, sz=12, b=True, font='黑体', num=(NUM_CHAP, 2), numtext='2.2.1')
body('c2d', first_chars=200)
body('c2e', first_chars=200)
body('c2d2', first_chars=200)
heading('heading3', '新公共服务理论', page=7, level=3, sz=12, b=True, font='黑体', num=(NUM_CHAP, 2), numtext='2.2.2')
body('c2f', first_chars=200)
body('c2f2', first_chars=200)
heading('heading2', '分析框架', page=9, level=2, style='Heading2', num=(NUM_CHAP, 1), numtext='2.3')
body('c2g', first_chars=200)
body('c2g2', first_chars=200)

# ---- 第三章：标题 1 样式 + 自动编号（同一个多级列表接着编）
heading('heading1', '案例分析与实证检验', page=10, level=1, style='Heading1', num=(NUM_CHAP, 0), numtext='第三章', page_break=True)
heading('heading2', '样本与数据', page=10, level=2, style='Heading2', num=(NUM_CHAP, 1), numtext='3.1')
heading('heading3', '3.1.1 样本选择', page=8, level=3, style='ThesisH3')
body('c3a', style='ThesisBody')
body('c3a2', style='ThesisBody')

TABLES['t31'] = dict(
    widths=[1300, 1500, 1500, 1500, 1500, 1500],
    header=2,
    rows=[
        [dict(t='分馆', vm='restart'), dict(t='馆舍面积', vm='restart'), dict(t='馆藏', vm='restart'), dict(t='年度借阅', span=3)],
        [dict(t='', vm='cont'), dict(t='', vm='cont'), dict(t='', vm='cont'), '第一年', '第二年', '第三年'],
        ['A', '420', '2.1', '1.8', '2.0', '2.3'],
        ['B', '260', '1.2', '0.6', '0.7', '0.7'],
        ['C', '510', '2.6', '3.1', '3.4', '3.9'],
        ['D', '330', '1.5', '1.2', '1.3', '1.5'],
        [dict(t='合计', span=2), '7.4', '6.7', '7.4', '8.4'],
    ],
)
TABLES['t32'] = dict(
    widths=[1800, 2100, 2100, 2100],
    header=1,
    rows=[
        ['年份', '综合效率', '纯技术效率', '规模效率'],
        ['第一年', '0.74', '0.80', '0.93'],
        ['第二年', '0.77', '0.82', '0.94'],
        ['第三年', '0.82', '0.86', '0.95'],
    ],
)
TABLES['t33'] = dict(
    widths=[3200, 2400, 2400],
    header=1,
    rows=[
        ['检验方式', '秩相关系数', '前沿分馆数'],
        ['去掉年度经费', '0.91', '5'],
        ['去掉活动场次', '0.87', '4'],
        ['只用第三年数据', '0.89', '5'],
    ],
)
# 题注域：表 {STYLEREF}.{SEQ} 题名
cap31 = f'<w:p>{ppr(style="Caption", align="center")}{r("表 ")}{field("STYLEREF 1 \\s", "3")}{r(".")}{field("SEQ 表 \\* ARABIC \\s 1", "1")}{r(" 样本分馆的基本情况（节选）")}</w:p>'
add('table-caption', cap31, '表 3.1 样本分馆的基本情况（节选）', '表 3.1 样本分馆的基本情况（节选）')
add('table-unit', f'<w:p>{ppr(align="right")}{r("单位：平方米、万册、万册次", sz=10.5)}</w:p>', '单位：平方米、万册、万册次', '单位：平方米、万册、万册次')
ITEMS.append(dict(kind='tbl', key='t31'))
add('table-source', f'<w:p>{r("资料来源：作者根据样本分馆的工作台账整理。", sz=10.5)}</w:p>', '资料来源：作者根据样本分馆的工作台账整理。', '资料来源：作者根据样本分馆的工作台账整理。')
add('table-note', f'<w:p>{r("注：限于篇幅，表中只列出四个分馆，其余分馆的数据见正文说明。", sz=10.5)}</w:p>', '注：限于篇幅，表中只列出四个分馆，其余分馆的数据见正文说明。', '注：限于篇幅，表中只列出四个分馆，其余分馆的数据见正文说明。')
body('c3b', style='ThesisBody')
# 手打编号 + 直接格式
heading('heading3', '3.1.2 指标选取', page=9, level=3, sz=12, b=True, font='黑体')
body('c3c', style='ThesisBody')
body('c3c2', style='ThesisBody')
for t, k in [('（一）投入指标', 'c3d1'), ('（二）产出指标', 'c3d2')]:
    add('heading4', f'<w:p>{r(t, b=True)}</w:p>', '#### ' + t, t)
    body(k, style='ThesisBody')

heading('heading2', '效率测算结果', page=12, level=2, style='Heading2', num=(NUM_CHAP, 1), numtext='3.2')
body('c3e', style='ThesisBody')
body('c3e2', style='ThesisBody')
add('table-caption', f'<w:p>{ppr(align="center")}{r("表3-2 样本分馆效率均值", sz=10.5, b=True)}</w:p>', '表3-2 样本分馆效率均值', '表3-2 样本分馆效率均值')
ITEMS.append(dict(kind='tbl', key='t32'))
add('table-source', f'<w:p>{r("数据来源：作者测算。", sz=10.5)}</w:p>', '数据来源：作者测算。', '数据来源：作者测算。')
body('c3f', style='ThesisBody')
ITEMS.append(dict(kind='img', role='figure', file='fig2.png', width=Cm(12), ans=dict(role='figure', text='')))
add('figure-caption', f'<w:p>{ppr(align="center")}{r("图 3.1 各分馆第三年的借阅量", sz=10.5, font="黑体")}</w:p>', '图 3.1 各分馆第三年的借阅量', '图 3.1 各分馆第三年的借阅量')
add('figure-source', f'<w:p>{ppr(align="center")}{r("资料来源：作者根据总馆管理系统的数据绘制。", sz=10.5)}</w:p>', '资料来源：作者根据总馆管理系统的数据绘制。', '资料来源：作者根据总馆管理系统的数据绘制。')
body('c3f2', style='ThesisBody')

heading('heading2', '稳健性检验', page=13, level=2, style='Heading2', num=(NUM_CHAP, 1), numtext='3.3')
body('c3g', style='ThesisBody')
body('c3g2', style='ThesisBody')
# 表名放在了表下方（学生常见的乱）
ITEMS.append(dict(kind='tbl', key='t33'))
add('table-caption', f'<w:p>{ppr(align="center")}{r("表 3.3 稳健性检验结果", sz=10.5, font="黑体")}</w:p>', '表 3.3 稳健性检验结果', '表 3.3 稳健性检验结果')
body('c3h', style='ThesisBody')
body('c3h2', style='ThesisBody')

heading('heading2', '结论与建议', page=14, level=2, style='Heading2', num=(NUM_CHAP, 1), numtext='3.4')
body('c3i', style='ThesisBody')
BUL = [
    '错峰开放：允许分馆根据居民作息调整开放时间，把晚间和周末作为主要服务时段；',
    '按需采购：建立读者荐购和分馆选书机制，提高馆藏与社区读者偏好的契合程度；',
    '志愿服务常态化：把志愿者纳入分馆的日常运营，弥补工作人员的不足。',
]
for t in BUL:
    add('list-item', f'<w:p>{ppr(style="ListParagraph", num=(NUM_BUL, 0))}{r(t)}</w:p>', '- ' + t, t, num='•', md_num='•')
body('c3i2', style='ThesisBody')
body('c3j', style='ThesisBody')
body('c3j2', style='ThesisBody')

# ---- 参考文献：标题 1 样式；中文手打 [n]，英文用自动编号 [%1]（从 7 起）
heading('references-title', '参考文献', page=15, level=1, style='Heading1', page_break=True, md_level=1)
for k, t in enumerate(REFS_ZH):
    s = f'[{k + 1}] {t}'
    add('ref-entry', f'<w:p>{ppr(hanging=420)}{r(s, split=True, sz=10.5)}</w:p>', s, s)
for k, t in enumerate(REFS_EN):
    s = f'[{k + 7}] {t}'  # 自动编号：从 [7] 一直排到 [14]
    add('ref-entry', f'<w:p>{ppr(num=(NUM_REF, 0))}{r(t, sz=10.5)}</w:p>', s, t, num=f'[{k + 7}]', md_text=s)

# ---- 致谢：标题 1 样式，文末右对齐的署名和日期
heading('acknowledgements-title', '致　谢', page=17, level=1, style='Heading1', page_break=True)
body('ack1')
body('ack2')
add('signature', f'<w:p>{ppr(align="right")}{r("示例作者")}</w:p>', '示例作者', '示例作者')
add('signature', f'<w:p>{ppr(align="right")}{r("二〇二六年四月")}</w:p>', '二〇二六年四月', '二〇二六年四月')

# ------------------------------------------------------------------ 目录（TOC 域，外面包着内容控件）


def toc_items():
    out = []
    title = dict(kind='p', role='toc-title', xml=f'<w:p>{ppr(align="center", page_break=True)}{r("目　录", b=True, sz=16, font="黑体")}</w:p>',
                 md='# 目　录', ans_docx=dict(role='toc-title', text='目录'), ans_md=dict(role='toc-title', text='目录'))
    out.append(title)
    entries = [e for e in TOC if e[0] <= 2]
    for k, (level, shown, page, name) in enumerate(entries):
        begin = field_begin('TOC \\o "1-2" \\h \\z \\u') if k == 0 else ''
        link = (f'<w:hyperlink w:anchor="{name}" w:history="1">{r(shown)}<w:r><w:tab/></w:r>'
                f'{field("PAGEREF " + name + " \\h", str(page))}</w:hyperlink>')
        xml = f'<w:p>{ppr(style=f"TOC{level}", tabs=8296)}{begin}{link}</w:p>'
        out.append(dict(kind='p', role='toc-entry', xml=xml, md=f'{shown} …… {page}',
                        ans_docx=dict(role='toc-entry', text=norm(shown + str(page))), ans_md=dict(role='toc-entry', text=norm(f'{shown}……{page}'))))
    out.append(dict(kind='blank', xml='<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'))
    return out


def field_begin(instr):
    return (f'<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> {escape(instr)} </w:instrText></w:r>'
            f'<w:r><w:fldChar w:fldCharType="separate"/></w:r>')


k = next(i for i, it in enumerate(ITEMS) if it['kind'] == 'toc')
ITEMS[k:k + 1] = toc_items()

# ------------------------------------------------------------------ 图片（合成的示意图，不含文字）


def make_images():
    img = Image.new('RGB', (1300, 520), 'white')
    d = ImageDraw.Draw(img)
    for k in range(4):
        x = 40 + k * 320
        d.rectangle([x, 200, x + 240, 320], outline='black', width=4)
        if k < 3:
            d.line([x + 240, 260, x + 320, 260], fill='black', width=4)
            d.polygon([(x + 320, 260), (x + 300, 248), (x + 300, 272)], fill='black')
    img.save(os.path.join(OUT, 'fig1.png'))
    img = Image.new('RGB', (1200, 700), 'white')
    d = ImageDraw.Draw(img)
    d.line([80, 620, 1160, 620], fill='black', width=3)
    d.line([80, 620, 80, 40], fill='black', width=3)
    vals = [2.3, 0.7, 3.9, 1.5, 2.8, 3.2, 1.1, 0.9, 2.0, 3.5, 3.6, 1.7]
    for k, v in enumerate(vals):
        x = 110 + k * 88
        d.rectangle([x, 620 - v * 140, x + 56, 620], fill=(90, 90, 90))
    img.save(os.path.join(OUT, 'fig2.png'))


# ------------------------------------------------------------------ 写 docx

STYLES_XML = [
    f'<w:style {W} w:type="paragraph" w:customStyle="1" w:styleId="ThesisBody"><w:name w:val="论文正文"/><w:basedOn w:val="Normal"/><w:qFormat/>'
    '<w:pPr><w:ind w:firstLineChars="200" w:firstLine="480"/><w:jc w:val="both"/></w:pPr></w:style>',
    f'<w:style {W} w:type="paragraph" w:customStyle="1" w:styleId="ThesisH3"><w:name w:val="论文三级标题"/><w:basedOn w:val="Heading3"/><w:next w:val="ThesisBody"/><w:qFormat/>'
    '<w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:color w:val="000000"/><w:sz w:val="24"/></w:rPr></w:style>',
    f'<w:style {W} w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="39"/></w:style>',
    f'<w:style {W} w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="39"/><w:pPr><w:ind w:leftChars="200" w:left="420"/></w:pPr></w:style>',
    f'<w:style {W} w:type="paragraph" w:styleId="TOC3"><w:name w:val="toc 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="39"/><w:pPr><w:ind w:leftChars="400" w:left="840"/></w:pPr></w:style>',
    f'<w:style {W} w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="18"/></w:rPr></w:style>',
    f'<w:style {W} w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>',
]

NUMBERING_XML = [
    # 多级：第%1章 / %1.%2 / %1.%2.%3（后两级“正规形式编号”isLgl，把中文的章号显示成阿拉伯数字）
    f'<w:abstractNum {W} w:abstractNumId="90"><w:multiLevelType w:val="multilevel"/>'
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:suff w:val="space"/><w:lvlText w:val="第%1章"/><w:lvlJc w:val="left"/></w:lvl>'
    '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:isLgl/><w:suff w:val="space"/><w:lvlText w:val="%1.%2"/><w:lvlJc w:val="left"/></w:lvl>'
    '<w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:isLgl/><w:suff w:val="space"/><w:lvlText w:val="%1.%2.%3"/><w:lvlJc w:val="left"/></w:lvl>'
    '</w:abstractNum>',
    f'<w:abstractNum {W} w:abstractNumId="91"><w:multiLevelType w:val="hybridMultilevel"/>'
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="（%1）"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="840" w:hanging="420"/></w:pPr></w:lvl>'
    '</w:abstractNum>',
    f'<w:abstractNum {W} w:abstractNumId="92"><w:multiLevelType w:val="singleLevel"/>'
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="[%1]"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="420" w:hanging="420"/></w:pPr></w:lvl>'
    '</w:abstractNum>',
    f'<w:abstractNum {W} w:abstractNumId="93"><w:multiLevelType w:val="hybridMultilevel"/>'
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val=""/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="840" w:hanging="420"/></w:pPr>'
    '<w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol" w:hint="default"/></w:rPr></w:lvl>'
    '</w:abstractNum>',
]
NUMS_XML = [
    f'<w:num {W} w:numId="90"><w:abstractNumId w:val="90"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="2"/></w:lvlOverride></w:num>',
    f'<w:num {W} w:numId="91"><w:abstractNumId w:val="91"/></w:num>',
    f'<w:num {W} w:numId="92"><w:abstractNumId w:val="92"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="7"/></w:lvlOverride></w:num>',
    f'<w:num {W} w:numId="93"><w:abstractNumId w:val="93"/></w:num>',
]


def tbl_xml(spec):
    widths = spec['widths']
    grid = ''.join(f'<w:gridCol w:w="{w}"/>' for w in widths)
    rows = ''
    for ri, row in enumerate(spec['rows']):
        trpr = '<w:trPr><w:tblHeader/></w:trPr>' if ri < spec['header'] else ''
        cells, col = '', 0
        for c in row:
            c = c if isinstance(c, dict) else dict(t=c)
            span = c.get('span', 1)
            w = sum(widths[col:col + span])
            tcpr = f'<w:tcW w:w="{w}" w:type="dxa"/>'
            if span > 1:
                tcpr += f'<w:gridSpan w:val="{span}"/>'
            if c.get('vm') == 'restart':
                tcpr += '<w:vMerge w:val="restart"/>'
            elif c.get('vm') == 'cont':
                tcpr += '<w:vMerge/>'
            tcpr += '<w:vAlign w:val="center"/>'
            cells += f'<w:tc><w:tcPr>{tcpr}</w:tcPr><w:p>{ppr(align="center")}{r(c["t"], sz=10.5, b=ri < spec["header"])}</w:p></w:tc>'
            col += span
        rows += f'<w:tr>{trpr}{cells}</w:tr>'
    borders = ('<w:tblBorders><w:top w:val="single" w:sz="12" w:space="0" w:color="000000"/>'
               '<w:bottom w:val="single" w:sz="12" w:space="0" w:color="000000"/>'
               '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="000000"/></w:tblBorders>')
    return (f'<w:tbl {W}><w:tblPr><w:tblW w:w="{sum(widths)}" w:type="dxa"/><w:jc w:val="center"/>{borders}</w:tblPr>'
            f'<w:tblGrid>{grid}</w:tblGrid>{rows}</w:tbl>')


def tbl_text(spec):
    return norm(''.join((c['t'] if isinstance(c, dict) else c) for row in spec['rows'] for c in row))


def footnotes_xml():
    def note(i, text):
        return (f'<w:footnote w:id="{i}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr>'
                f'<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>{r(" " + text)}</w:p></w:footnote>')
    return (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:footnotes {W}>'
            '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>'
            '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>'
            + ''.join(note(FN_IDS[k], P[k]) for k in ['fn1', 'fn2']) + '</w:footnotes>').encode('utf-8')


def write_docx(path):
    doc = Document()
    styles = doc.styles.element
    for x in STYLES_XML:
        styles.append(parse_xml(x))
    # 正文样式：小四宋体
    normal = styles.find('.//{*}style[@{http://schemas.openxmlformats.org/wordprocessingml/2006/main}styleId="Normal"]')
    normal.append(parse_xml(f'<w:rPr {W}><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>'))
    numbering = doc.part.numbering_part.element
    first_num = numbering.find('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}num')
    for x in NUMBERING_XML:
        first_num.addprevious(parse_xml(x))
    for x in NUMS_XML:
        numbering.append(parse_xml(x))
    fn_part = Part(PackURI('/word/footnotes.xml'), CT.WML_FOOTNOTES, footnotes_xml(), doc.part.package)
    doc.part.relate_to(fn_part, RT.FOOTNOTES)

    body = doc.element.body
    sect = body[-1]

    def put(xml):
        sect.addprevious(parse_xml(xml.replace('<w:p>', f'<w:p {W}>', 1) if xml.startswith('<w:p>') else xml))

    for it in ITEMS:
        if it['kind'] in ('p', 'blank'):
            put(it['xml'])
        elif it['kind'] == 'tbl':
            put(tbl_xml(TABLES[it['key']]))
        elif it['kind'] == 'img':
            doc.add_picture(os.path.join(OUT, it['file']), width=it['width'])
            pic_p = body[-2]
            pic_p.insert(0, parse_xml(f'<w:pPr {W}><w:jc w:val="center"/></w:pPr>'))
        elif it['kind'] == 'section':
            doc.add_section(WD_SECTION.NEW_PAGE)
    # 每节的页脚放页码域（读入器不读页眉页脚）
    for s in doc.sections:
        fp = s.footer.paragraphs[0]
        fp._p.append(parse_xml(f'<w:fldSimple {W} w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>'))
        s.header.paragraphs[0].text = '示例大学硕士学位论文'
    # TOC 包进内容控件（Word 插入目录时的样子）：从“目录”标题到 TOC 域结束的那个空段落
    ps = list(body)
    wt = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}t'
    text = lambda e: ''.join(t.text or '' for t in e.iter(wt))  # python-docx 的元素改写了 itertext，这里自己取
    start = next(i for i, e in enumerate(ps) if e.tag.endswith('}p') and text(e) == '目　录')
    end = next(i for i in range(start + 1, len(ps)) if ps[i].tag.endswith('}p') and ps[i].find('.//{*}fldChar') is not None and text(ps[i]) == '')
    sdt = parse_xml(f'<w:sdt {W}><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent/></w:sdt>')
    ps[start].addprevious(sdt)
    content = sdt[1]
    for e in ps[start:end + 1]:
        content.append(e)
    doc.core_properties.author = '示例作者'
    doc.core_properties.title = TITLE
    doc.save(path)


# ------------------------------------------------------------------ 写 md 和答案


def write_md(path):
    lines = []
    for it in ITEMS:
        if it['kind'] == 'p':
            lines.append(it['md'])
        elif it['kind'] == 'tbl':
            spec = TABLES[it['key']]
            rows = [[(c['t'] if isinstance(c, dict) else c) for c in row] for row in spec['rows']]
            # Markdown 表格没有合并单元格：横向合并的格子后面补空格子；只保留第一行表头
            for row, src in zip(rows, spec['rows']):
                k = 0
                for c in src:
                    if isinstance(c, dict) and c.get('span', 1) > 1:
                        k += 1
                        row[k:k] = [''] * (c['span'] - 1)
                        k += c['span'] - 1
                    else:
                        k += 1
            n = max(len(x) for x in rows)
            out = ['| ' + ' | '.join(rows[0]) + ' |', '|' + '---|' * n]
            out += ['| ' + ' | '.join(x) + ' |' for x in rows[1:]]
            lines.append('\n'.join(out))
        elif it['kind'] == 'img':
            lines.append(f'![]({it["file"]})')
    notes = [f'[^{k}]: {P[k]}' for k in ['fn1', 'fn2']]
    with open(path, 'w', encoding='utf-8') as f:
        f.write('\n\n'.join(lines + notes) + '\n')


def answers():
    a_docx, a_md = [], []
    for it in ITEMS:
        if it['kind'] in ('p', 'fn'):
            a_docx.append(it['ans_docx'])
            a_md.append(it['ans_md'])
        elif it['kind'] == 'tbl':
            a_docx.append(dict(role='table', text=tbl_text(TABLES[it['key']])))
            a_md.append(dict(role='table', text=tbl_text(TABLES[it['key']])))
        elif it['kind'] == 'img':
            a_docx.append(it['ans'])
            a_md.append(it['ans'])
    return a_docx, a_md


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    make_images()
    write_docx(os.path.join(OUT, 'sample.docx'))
    write_md(os.path.join(OUT, 'sample.md'))
    a_docx, a_md = answers()
    for name, a in [('answer-docx.json', a_docx), ('answer-md.json', a_md)]:
        with open(os.path.join(OUT, name), 'w', encoding='utf-8') as f:
            f.write('[\n' + ',\n'.join(json.dumps(x, ensure_ascii=False) for x in a) + '\n]\n')
    roles = {}
    for x in a_docx:
        roles[x['role']] = roles.get(x['role'], 0) + 1
    print(f'{len(a_docx)} 块；' + '，'.join(f'{k} {v}' for k, v in roles.items()))
