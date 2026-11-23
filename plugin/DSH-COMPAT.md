# DeepSeek Harness（dsh）兼容性说明

本插件基于`dsh 0.2.1-rc.2`接口开发并完整验证，同时兼容尚无`workingDirectory`宿主服务的`dsh 0.2.0.x`版本以及`0.2.2.x`版本（在有`workingDirectory`服务时优先调用`workingDirectory.ensure`，在`0.2.0.x`环境下自动回退读取`session.header.cwd`）。安装`dsh`本体请参考其官方发行说明。装好`dsh`后，在本仓库根目录执行以下命令完成构建与插件安装：

```bash
pnpm --dir engine install
pnpm --dir plugin install
pnpm --dir plugin typecheck
pnpm --dir plugin test
pnpm --dir plugin build
pnpm --dir plugin pack
dsh plugin --profile <你的profile> add "$PWD/plugin/dsh-plugin-no-longer-formatting-more-0.0.1.tgz"
```

重新构建打包后，对同一路径再次执行`dsh plugin --profile <你的profile> add ...`即可覆盖更新插件内容；日常使用无需手敲上述命令，可直接在网页新会话页底部点「**一键更新**」（或开启默认的「**自动更新**」），也可在仓库根目录运行`./nlfm update`一键拉取GitHub最新提交并自动升级所有已安装本插件的profile。

## 插件包结构与运行时寻址

- `plugin/package.json`通过`dsh.bundle.patch`挂载宿主补丁`cordis.patch.yml`，通过`dsh.client.inject`声明注入网页端的UI模块。
- 插件包分别导出宿主入口（`.`）、Agent端入口（`./agent`）和浏览器端入口（`./client`）。
- 排版引擎`engine/`不打包进`.tgz`，插件运行时按以下优先级定位`engine/src/index.ts`（依赖安装在`engine/node_modules`）：
  1. 环境变量`NLFM_ENGINE`指定的路径；
  2. 当前进程工作目录下的`engine/src/index.ts`；
  3. 插件包所在上层目录旁边的`engine/src/index.ts`。
- **本机字体自动查找与缓存**：未设置环境变量`NLFM_FONTS`时，插件先自动扫描跨平台系统字体目录、历史缓存及当前工作目录；若核心5项字体（宋体、黑体、楷体、仿宋、`Times New Roman`）缺失或仅有开源兼容替代，则自动派发1个限时60秒的只读`find-fonts`子Agent检索本机字库，返回路径逐一经二进制OpenType `name`表验真后写入`<DSH_HOME>/nlfm-fonts-cache.json`（权限`0600`，也可由`NLFM_FONTS_CACHE`指定路径），并物化到会话目录`<cwd>/.nlfm/<session>/auto-fonts`供引擎与子Agent调用。也可设`NLFM_FONTS`显式指定字体目录；浏览器可执行文件路径可通过`NLFM_CHROME`显式指定。
- **会话预览文件与左右两页范文对照**：宿主端`GET /api/nlfm/file`路由除安全提供会话内的`out.pdf`、`out.docx`、`input.pdf`外，还支持读取会话内的范文`sample.pdf`（解析`format-src/sample.pdf`或`sample.pdf`，严格校验真实路径并拒绝符号链接与路径穿越），供右侧工作台裁切垫在`单页 / 范文对照 / 双页并排`三种视图间实时切换核对。

## 三种功能对应三个Agent Preset

`cordis.patch.yml`在网页宿主中注册了三个独立preset（默认选中`nlfm-auto`）：

| Preset ID | 界面名称 | 用途说明 |
|---|---|---|
| `nlfm-auto` | **一键排完** | 提交论文原稿与格式要求，自动走完准备、排版循环与交付 |
| `nlfm-step` | **一步步来** | 在准备完成、初稿排完、正式交付三处停下供用户审阅微调 |
| `nlfm-check` | **只帮我查** | 只读测量已排好的PDF或Word文档，输出逐项检查报告 |

- **锁定机制**：宿主仅允许在会话发出第一条消息前切换preset（会话开始后切换会报`agent-preset/locked`）。插件在新会话卡片上方注明该规则，并在会话顶栏与右侧「排版」面板顶栏提供可点击的「换功能请新建会话」快捷入口。
- **隔离组结构**：`dsh-web-app`默认关闭了宿主级工作流引擎，因此每个preset将`dsh-workflow-ptc`与排版员Agent放在同一个`cordis:group`隔离组内；子Agent所需的`bash`、文件读写与搜索工具挂在同一preset下，而排版员本层通过工具掩码仅暴露`nlfm_*`系列工具。

## 子Agent调度与并发上限

- 插件通过`ctx.workflowEngine.start()`执行内置的固定工作流脚本，不让大模型临场编写编排脚本；每个子Agent独立运行并按JSON Schema返回结构化结果。
- 同一会话内所有活跃子Agent共享宿主的`maxActiveSubagents`配额（默认值为`8`，超限会直接报错而非排队）。插件内置会话级槽位池，严格将并发控制在上限以内。
- preset中的`maxConcurrentAgents`固定设为`8`；若需更高并发，需先在profile配置中调高宿主的`maxActiveSubagents`。
- 子Agent自动继承当前`dsh`会话所选的模型与推理强度（DeepSeek官方模型推理强度档位为`off`、`low`、`high`、`max`，无`xhigh`）。插件不在代码里写死模型名或供应商。

## 网页宿主行为边界与插件侧缓解（`0.2.1-rc.2`实测）

在不修改全局`dsh`安装包的前提下，插件针对网页宿主的5项原生行为做了体验兜底：

1. **无桌面Linux环境下交付物卡片缺少浏览器下载按钮（`dsh-client-ui-deliverables`）**
   - **宿主表现**：在无图形桌面的Linux服务器上，宿主检测到`host.available === false`，提示无法用外部程序打开文件，且原生卡片未提供HTTP直接下载按钮。
   - **插件缓解**：宿主端注册`GET /api/nlfm/download`安全下载路由（复用`dsh`登录Cookie鉴权，严格限定在当前会话`.nlfm/<session>`普通交付文件范围内，拒绝路径穿越、跨会话访问与符号链接，返回RFC 5987 UTF-8文件名，并支持将复核清单与检查报告动态转为易读Markdown）；前端同时在右侧「排版」面板顶栏、对话交付物卡片右侧（`deliverables.file.actions`）和右侧文档预览顶栏（`sidebar.right.tab.document.actions`）三处注入一键下载按钮。
2. **中途停止后无法从不完整轮次创建分支（`dsh-client-ui-chat`）**
   - **宿主表现**：点击停止按钮中断生成后，该轮次无完成态结尾，点击消息下方“在新对话中分支”会被宿主拒绝；但直接向原会话继续发送消息（`session.prompt(..., 'queue')`）完全可用，磁盘阶段产物也均完好。
   - **插件缓解**：右侧「排版」面板实时监听会话`running`状态，检测到未交付中断时自动切换为“已暂停，做完的进度都留着”，提供显眼的「继续往下走」一键恢复按钮。
3. **窄屏（`390×844`）三栏挤压与顶栏“子智能体”悬停浮层遮挡（`dsh-client-ui-workspace`、`dsh-client-ui-subagent`）**
   - **宿主表现**：窄屏下左栏采用挤压布局，点“新会话”后不自动收起；顶栏“N个子智能体”按钮默认150ms悬停即弹出高层级浮层，易遮挡对话与右侧面板按钮。
   - **插件缓解**：在会话顶栏注入自适应状态胶囊（「排版面板」「排版中·看面板」「排好了·看面板」）；压制非用户主动点击触发的子智能体悬停浮层并在切换或打开面板时自动收起；窄屏全屏右栏顶栏提供「← 回对话」按钮，交件区、翻页器、下载栏与封面表单全面适配移动端触控尺寸（预览容器宽度不足`640px`时自动收起双页核对胶囊并回退为单页自适应预览）。
4. **连按两次`Esc`无确认直接取消轮次（`dsh-client-shortcuts`）**
   - **宿主表现**：焦点在对话区且无模态框时，500ms内连按两次`Escape`会直接中止当前运行轮次。
   - **插件缓解**：在排版运行态下于`window`捕获阶段拦截裸`Escape`（排除左侧常驻会话树`[role="tree"]`），在顶栏弹出「正在排版，确定要停止吗？［确认停止］［继续排］」确认条，防止误触中断十几分钟的排版任务；点击停止按钮时同步给出即时收尾提示。
5. **网页服务重启后历史会话面板冷启动恢复（`dsh-session-query`）**
   - **宿主表现**：`dsh`进程重启后，插件内存不再持有历史会话的工作目录映射。
   - **插件缓解**：`/api/nlfm/state`、`/api/nlfm/file`与`/api/nlfm/download`在内存未命中时通过`sessionQuery`读取持久化会话头中的`cwd`，自动找回`<cwd>/.nlfm/<session>`并补齐`state.json`、`honest.json`、`check.json`及会话内`sample.pdf`预览地址，重启后打开历史会话仍可直接进行双页对照预览与下载。

6. **新建Web Profile默认路由停在无密钥`deepseek-official`导致`HTTP 401`及失败后缺少一键重试（`0.2.2-rc.5`实测）**
   - **宿主表现**：`dsh-base`的`agent-default-model`默认指向`provider: deepseek-official`（API Key路由）。当用户在其他profile已登录DeepSeek账号、再新建`thesis`等profile时，默认路由未切至`deepseek-account`，启动后`llm-deepseek-api-key`请求`/models`返回`HTTP 401`，会话直接报「本轮运行失败 API 密钥无效」，且对话区无原位重试入口。
   - **插件缓解**：新增`POST /api/nlfm/preflight`开排前连通性预检与路由自动对齐。点击「开始排 / 开始 / 开始检查」时，插件先在插件层发起极小1-token流式实测：若会话未显式锁定`deepseek-official`且本机`deepseek-account`已登录可用，自动将本会话与profile默认路由对齐至`deepseek-account`；若所有路由均不可用（密钥无效、未登录、欠费或断网），当场在插件层拦截，保留交件区已选文件不发出半截消息，并给出「打开模型设置」按钮。若运行中途出现轮次失败，输入框正上方、会话顶栏与右侧面板同步弹出「一键重试」，复用已上传文件直接续跑，无需重建会话或重传。

## 无界面（Headless）模式配置

无界面命令行运行（`dsh --profile <profile> --json "<任务>"`）不经过网页端的preset注册表，需在对应无界面profile的`<DSH_HOME>/profiles/<你的无界面profile>/cordis.patch.yml`中将Agent入口挂到宿主级：

```yaml
- insert:
    - id: nlfm-agent
      name: dsh-plugin-no-longer-formatting-more/agent
      config:
        mode: !!js process.env.NLFM_MODE || 'auto'
```

- 建议同时将该profile中宿主级`workflow-ptc`的`maxConcurrentAgents`设为`8`（默认值为`min(16, CPU核数 - 2)`，在4核机器上仅为`2`）。
- 宿主级挂载时，排版员可见该无界面profile挂载的全部宿主工具（此行为与网页preset隔离模式不同）。
- 仓库提供的`plugin/scripts/run-headless.mjs`封装了完整调用：通过`NLFM_DSH_HEADLESS_PROFILE`指定profile，按`--mode`设置`NLFM_MODE`，通过`NLFM_BOUND_INPUTS`精确绑定输入文件，并在结束后写出`<out>/result.json`（请以`result.json`中的`ok`字段为准，`dsh`进程退出码`0`仅代表命令执行完毕）。

## 交件上传与防呆校验

- 网页交件区调用宿主的`fileUpload.upload(sessionId, file, name, signal?, onProgress?)`上传文件，字节存储由`dsh`附件服务管理，插件不在提示词里硬塞整篇论文全文。
- 「格式要求」槽支持同时上传**规范文档、格式模板与范文**（三者并存展示、可独立删除，绝不静默覆盖；PDF与`docx`文件可点击胶囊在「规范 / 模板 / 范文」间切换角色）。
- 前端（文件名、字节大小加浏览器端SHA-256哈希）与后端双重拦截将同一份文件同时传进「论文」与「格式要求」的误操作。

## 升级核验建议

上述接口与行为均基于`dsh 0.2.1-rc.2`实测整理。升级`dsh`版本后，请先运行`pnpm --dir plugin typecheck && pnpm --dir plugin test`，再在网页模式与无界面模式各做一次端到端冒烟验证。
