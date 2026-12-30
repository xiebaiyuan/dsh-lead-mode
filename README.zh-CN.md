<div align="center">

<img src="https://raw.githubusercontent.com/xiebaiyuan/dsh-lead-mode/main/assets/icon.svg" width="112" alt="dsh-lead-mode 图标">

# dsh-lead-mode

给 DeepSeek Harness（DSH）加上 Lead 工作法：模型只做判断、拆活、派活与讲结论，查证、写代码与独立验收交给成员。工具官方给，方法这里补。

[![npm 版本](https://img.shields.io/npm/v/dsh-lead-mode?color=4D6BFE)](https://www.npmjs.com/package/dsh-lead-mode)
[![dsh 版本](https://img.shields.io/badge/dsh-%5E0.4.0--rc.2%20%7C%7C%20%5E0.4.1--alpha.1-4D6BFE)](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/package.json)
[![许可](https://img.shields.io/badge/license-MITNC-1.0-3DA639)](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/LICENSE)
[![测试](https://img.shields.io/badge/tests-96%20passing-3DA639)](https://github.com/xiebaiyuan/dsh-lead-mode/actions/workflows/ci.yml)
[![下载量](https://img.shields.io/npm/dm/dsh-lead-mode)](https://www.npmjs.com/package/dsh-lead-mode)
[![CI](https://github.com/xiebaiyuan/dsh-lead-mode/actions/workflows/ci.yml/badge.svg)](https://github.com/xiebaiyuan/dsh-lead-mode/actions/workflows/ci.yml)

`dsh plugin --profile <你的 profile 名> add dsh-lead-mode`

中文 | [English](README.md)

</div>

## 这是什么

DSH（DeepSeek Harness）的 Lead 工作法插件。当前版本 `0.6.0`，要求宿主 `^0.4.0-rc.2 || ^0.4.1-alpha.1` 与 Node.js `>= 24.9.0`，目标宿主 `0.4.0-rc.2 || 0.4.1-alpha.1`（两个目标均已在隔离 `DSH_HOME` 实测通过，见 [CHANGELOG.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/CHANGELOG.md)）。只支持这两条 0.4.x 宿主线，老宿主线不再支持（需要时请留用旧版插件）。MITNC-1.0 许可（除 Anthropic, PBC 外按 MIT 条款授权）。

官方 Agent Teams 运行时只提供派活原语：受支持的 0.4.x 宿主用 `subagent` 建成员，保留 `send_message` 与 `team_task_*`，并由运行时自动投递收工通知，不需要 `wait_agent` 轮询。至于什么时候拆活、文件怎么隔离、怎么等齐、怎么独立验收、卡住何时止损，运行时不管。

装上本插件后多出这些能力：两个预置（「Lead · PTC」「Lead · 创造」）、两个运行时 skill（`lead-mode`、`team-digest`）、一条 `/lead-mode` 自检命令、7 个按宿主能力挂载且只作用于 `lead-*` 根会话的 `lead_*` 控制面工具（`lead_activity`、`lead_job_kill`、`lead_compact`、`lead_switch_model`、`lead_decision_post` / `lead_decision_list` / `lead_decision_clear`）与 `/decide` 待决策收件箱命令，以及一段仅注入 `lead-*` 根会话的常驻 Lead 指令。官方预置一字不改。

它和官方 Team 模式配合工作，不替代 Team 运行时。没开 Team 时，模型会停手并给出下一步操作，不会硬撑着自己干完。

## 为什么值得用

官方 Agent Teams 默认关闭；在受支持的 0.4.x 宿主上由会话开关控制（老宿主的 profile 包属于旧代际，0.6.0 不支持）。Team 工具没挂载时，会话常踩进两个坑：模型自己在单个上下文里串行干完，或者拿普通 `subagent` 顶替团队成员。两种都不对，用户也看不出究竟缺了哪一步。

本插件做三件事：

1. **两个不减能力的预置**：`lead-ptc` 镜像 0.4.1 官方 `ptc`（29 行），`lead-cordis` 重基线到 0.4.1 官方 `standard`（28 行），各自只留必要差异。`lead-ptc`：`skill-filesystem` 去掉 `customSkillDirs`；`tool-subagent` 设 `agentPreset: ptc`；`tool-cua`（`exposedTool: cua`）带包存在性 `!!js` 条件（0.4.1-alpha.1 启用，0.4.0-rc.2 禁用、CUA 由提供方自动注册）；`tool-plugin-market` 有意保持 `disabled: true`。`lead-cordis`：`skill-filesystem` 去掉 `customSkillDirs`；`tool-subagent` 设 `agentPreset: standard`；`tool-cua`（`exposedTool: cua_run_code`）带同款条件；保留自己的 `lead-cordis` id 与展示名「Lead · 创造」以兼容旧会话，不照抄 `standard` 的 `availability: legacy`，也不含宿主已移除的 workflow 行。persona 分别与官方英文基线逐字相同，工具集一点不少。
2. **可执行的团队工作法**：两个 skill 把主目标判级、写作用域隔离、共享任务板、L0/L1/L2 分级验收、长程止损和团队汇总写进固定流程，并配 7 个作用域 `lead_*` 控制工具与 Lead 根防误写守卫落到运行时。
3. **带下一步指引的自检**：一条 `/lead-mode` 命令，加上 `system prompt` 第 `order 610` 段那段 465 字的常驻 Lead 指令（仅 `lead-*` 根会话），缺 Team 时让模型停手，命令直接报出要开的会话开关；预置加载失败时报出原因，不再误报就绪。

愿景：

> 让你的 AI 团队明确你的需求，Lead 监督完整的拆解与执行过程，把模型的能力发挥到 200%。

200% 是目标，不是实测数字。

三条设计底线：

1. **方法比工具活得久。** 宿主 0.4 升级换掉了工具集与预置基线，Lead 工作法与常驻指令保持不变，这条底线照样成立。
2. **交付物落在文件里。** 工作日志、交接文档与团队汇总都写入磁盘，一周后照样能直接回看。
3. **缺依赖就给下一步。** 绝不静默跳过，也不拿临时方案凑合。

## 快速上手

两步完成配置：

1. **安装插件。**

```bash
dsh plugin --profile <你的 profile 名> add dsh-lead-mode
```

2. **开启官方 Team 运行时。** 在受支持的宿主（`0.4.0-rc.2` 与 `0.4.1-alpha.1`）上，打开会话右上「模型与推理等级」菜单里的**「开启智能体团队协作」**（旧版本叫「使用智能体团队」）。选中 **「Lead · PTC」** 或 **「Lead · 创造」** 时，本插件会自动为该根会话开启官方 Team；只有不切预置、直接 `/skill lead-mode` 时才需要手动打开这个开关。

重启 dsh，在新会话预置列表里选择 **「Lead · PTC」** 或 **「Lead · 创造」**，输入 `/lead-mode` 检查依赖。返回 success 即可派活。

> **历史说明：** `0.6.0` 只支持 DSH `0.4.0-rc.2` 与 `0.4.1-alpha.1`。老宿主线（`<= 0.3.x`，包括 `spawn_teammate` 老一代 Team 形态与 profile 包装法）不再支持；仍在使用老宿主时请留用旧版插件。

不切换预置也能用：任何会话直接敲 `/skill lead-mode` 或 `/skill team-digest` 即可加载方法，只是少了那段常驻 Lead 指令（它只对 `lead-*` 根会话生效）。

## 两个预置怎么选

Lead 只换工作法、不改能力面，因此两个预置各自镜像 0.4.1 官方预置：

| 预置 | 插件行数 | 官方基线 | 差异 |
|---|---|---|---|
| `lead-ptc` | 29 | 官方 `ptc`（`0.4.1-alpha.1`） | `skill-filesystem` 去掉 `customSkillDirs`；`tool-subagent` 设 `agentPreset: ptc`；`tool-cua`（`exposedTool: cua`）带包存在性 `!!js` 条件；`tool-plugin-market` 有意保持 `disabled: true` |
| `lead-cordis` | 28 | 官方 `standard`（`0.4.1-alpha.1`，重基线） | `skill-filesystem` 去掉 `customSkillDirs`；`tool-subagent` 设 `agentPreset: standard`；`tool-cua`（`exposedTool: cua_run_code`）带同款条件；不抄 `availability: legacy`；无 workflow 行 |

- **选 `lead-ptc`**：适合写代码、跑命令、批量改文件与数据处理。PTC 下仍只有 `run_code` 能直调；其余工具都在 TypeScript 代码里用 `tools.xxx()` 调用。0.4.1-alpha.1 起 CUA 改为预置 opt-in：条件启用的 `tool-cua` 行带 `exposedTool: cua`，PTC 里调用的是 raw `tools.cua` 动作工具（动作请求，不是 `{ code, description }` 程序）。0.4.0-rc.2 上 CUA 仍由提供方自动注册，以 `tools.cua_run_code` 程序绑定出现，继续受静态写守卫扫描。
- **选 `lead-cordis`**：工具可直调。它重基线到官方 `standard`，因为 DSH 0.4.1 已删除内置 `cordis` 预置；保留 `lead-cordis` id 与展示名「Lead · 创造」以兼容旧会话。0.4.1-alpha.1 与 0.4.0-rc.2 上都直接暴露 `cua_run_code`（仍受扫描）；宿主已移除 workflow，行里不再有 workflow。
- **自动开启 Team 与成员人设隔离**：选中 `lead-ptc` 或 `lead-cordis` 后，宿主插件会自动为该根会话开启官方 Agent Teams；Lead 指令仅通过作用域 `lead-mode:role` 注入根 Agent，spawn 成员自动走官方 `ptc` / `standard` 预置，`subagent_fork` 成员只拿极短收尾契约，不再收到「不自己写代码」的人设冲突。
- **不用预置也能用**：官方 `ptc` / `standard` 原样不动（0.4.1-alpha.1 起内置 `cordis` 预置已移除，旧会话记录的 `cordis` 回退为 `standard`），任何会话仍可直接敲 `/skill lead-mode` 或 `/skill team-digest` 加载方法。

两个预置都故意不带 `customSkillDirs`：官方那条 `!!js` 表达式按 `cordis.patch.yml` 自身位置解析 `@deepseek-ai/dsh-agent-preset`，外部插件包在加载期解析不到宿主包会直接报错。代价是 `dsh-doc` skill 不在两个预置的文件系统 skill 目录中。

两个预置均按 web-app 预置镜像，仅适用于桌面端或 Web profile；headless profile 缺少对应工具行，请勿切换。两个预置都不设 `availability`，所以保持可见、可按 ID 选择（`order` 6 与 7，排官方 1–4 之后）；0.4.1-alpha.1 起 Web/Desktop 新会话默认 `ptc`，`standard` 改作传统模式（Legacy）、默认隐藏，内置 `cordis` 预置已移除。

## 它怎么派活

![机制图：需求进入 Lead（控制面），Lead 分级拆活并通过共享任务板与工作日志派给并行成员（业务面），最后由独立成员验收并带回证据，收工通知驱动下一轮](https://raw.githubusercontent.com/xiebaiyuan/dsh-lead-mode/main/assets/diagram-zh.svg)

整套流程把**控制面**（Lead）和**业务面**（成员）彻底分开，分三块运转：

### 1. 控制面与业务面分离

Lead 只负责判断、拆活、派活和汇报结论。它只碰控制面工具（`list_subagent_models`、`list_agents`、`team_task_*`、`send_message`，以及按宿主能力挂载的 7 个作用域 `lead_*` 工具）；看代码、改文件、跑测试、看 CI 和查包全交给成员，`lead-*` 根会话并有全局 `tools.guard` 写守卫拦下 `.scratch/` 以外的直接改文件调用，包括 `run_code` 与 `cua_run_code` 里的 Node 写盘（0.4.1-alpha.1 起 `lead-ptc` 的 raw `tools.cua` 没有 JS 载荷、不在静态扫描面，与不拦 `bash`/`pwsh` 同取舍；不得借任何 CUA/桌面方式绕过写守卫）。

- 派活前先调 `list_subagent_models`，按返回值成对选择 `provider/model` 与推理档，不许编造 id；清单只有一条时不传模型参数（走宿主 `defaultModel` 或继承 Lead 路由），0.4.1-alpha.1 下 `allowParentModel` 设置与默认项锁定同样决定清单，详见 [member-models.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/skills/lead-mode/references/member-models.md)。
- 没开 Team 时停手并提示用户开启，不退回自己单干，也不拿普通 `subagent` 顶替团队成员。

### 2. 共享任务板、工作日志与主目标护栏

- **拆活先判级（§12）**：把事项分为**主目标**（`#1..#M` 必过判据）、**支撑**（阻塞主目标的前置活，必须写明停止线）和**枝节**。枝节即使文件不重叠也不进并行队列，直接记入 `.scratch/<effort>/leftovers.md`。
- **写作用域隔离与任务板**：互不依赖、文件不重叠的块一次并行全派；有先后依赖的用 `blocked_by` 串起来。成员第一步先建 `.scratch/<effort>/worklog-<mate>.md`（只追加轮次记录），防止上下文压缩丢过程。

### 3. 消息驱动、异步决策与分级验收

Lead 派完活立刻结束回合，绝不调 `wait_agent` 轮询。成员收工会自动触发带回 `Its closing message:` 的结算通知（收尾带 4 态标签：`DONE` / `DONE_WITH_CONCERNS` / `BLOCKED` / `NEEDS_CONTEXT`），中途催人用 `send_message`（受支持的 0.4.x 宿主传 `agent`）。不阻塞其余并行主线的承重取舍可写入 `lead_decision_post`，让用户随时用 `/decide` 异步拍板。

每条结论必须挂来源标记（`路径:行号`、可粘贴命令、工作日志段名或 `session-<id>#seq`）。验收按 L0/L1/L2 风险分级执行：L0（纯文档或低风险小代码改动且确定性命令全绿）由 Lead 核证直通；L1（中等改动且自动化测试完整）派 Tier 3 轻模型只读核 diff 与防改标；L2（高风险或复杂逻辑）派未参与实现的独立成员完整复跑（本轮只有实现者本人时另派只读成员），Lead 不自己下场跑检查。

## 实际效果

![预置下拉里的 Lead · PTC 与 Lead · 创造](https://raw.githubusercontent.com/xiebaiyuan/dsh-lead-mode/main/assets/screenshots/preset-picker.png)

*新会话的预置下拉列表，可直接切换「Lead · PTC」与「Lead · 创造」。*

![斜杠面板里的 /lead-mode：同时提供指令与技能两条入口](https://raw.githubusercontent.com/xiebaiyuan/dsh-lead-mode/main/assets/screenshots/lead-mode-command-panel.png)

*输入 `/lead-mode` 时，斜杠面板同时列出依赖自检指令与 `lead-mode` 技能。*

在受支持的 `0.4.x` 宿主上运行 `/lead-mode` 的实际输出：

```text
Team 运行时：已挂载（新一代，teammate 走 subagent）
lead-ptc 预置：已注册
lead-cordis 预置：已注册

依赖齐了。切到 lead-ptc 或 lead-cordis 就能派活。
切到 lead-ptc 或 lead-cordis 会自动开启官方 Team，成员自动使用对应官方预置；不切预置也可直接 /skill lead-mode。
Team 开关是会话级的：模型与推理等级菜单里打开「开启智能体团队协作」（旧宿主叫「使用智能体团队」）。
```

预置加载失败时，`/lead-mode` 会报 `lead-… 预置：加载失败（<原因首行>）`，底部追加「不能选它」的 error 行并返回 `error`，不再误报「依赖齐了」。

## 技能与任务工具

| 能力 | 入口 | 你要做什么 |
|---|---|---|
| Lead 预置 | 预置下拉里的「Lead · PTC」或「Lead · 创造」 | 挑一个切换 |
| Lead 工作法 skill | `/skill lead-mode`（模型也会按需加载） | 不用管 |
| 团队汇总 skill | `/skill team-digest`（收尾前自动触发） | 不用管 |
| 依赖自检命令 | `/lead-mode` | 怀疑依赖没配齐时敲一下 |
| 待决策收件箱命令 | `/decide`（配合 `lead_decision_*` 工具） | 有异步待决策项时查看或拍板 |
| 7 个作用域 `lead_*` 工具 | 仅挂载到 `lead-*` 根会话（`lead_activity`、`lead_job_kill`、`lead_compact`、`lead_switch_model`、`lead_decision_post`/`list`/`clear`） | 自动挂载，缺服务时回退 |
| Lead 根写守卫 | 全局 `tools.guard`（按 `isLeadRoot` 过滤） | 自动生效，只放行 `.scratch/` 台账；对 `run_code` 与 `cua_run_code` 里的 Node 写盘做静态扫描（0.4.1 `lead-ptc` 的 raw `cua` 无代码载荷、不在扫描面） |
| 常驻 Lead 指令与待决提示 | `lead-mode:role`（`order 610`，465 字，仅 `lead-*` 根）与 `lead-mode:decisions`（`order 90`，无待决时为空） | 自动生效 |

### `lead-mode` 技能与六份按需参考

[skills/lead-mode/SKILL.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/skills/lead-mode/SKILL.md)（357 行）规范了全套执行动作：定主目标、识别宿主代际、写自包含派单（附 4 态收尾模板）、隔离写作用域、操作 `team_task_*`、派完结束回合、上下文压缩四步交接、L0/L1/L2 分级验收与两轮返工上限（换人、不降判据缩范围或停下问用户）、评审逐条甄别（`Accept / Reject`），以及极端场景下一次同模型方案专家的受控升级。

`skills/lead-mode/references/` 下六份参考文件按场景按需加载，不占日常上下文：

| 参考文件 | 何时读取 | 主要内容 |
|---|---|---|
| `ptc-calls.md` | 使用 `lead-ptc` 时 | `run_code` 内 `tools.xxx()` 写法、`scoped-repl` 与 `Promise.all` 并发读，以及按宿主代际区分 raw `tools.cua` 与 `tools.cua_run_code` |
| `old-gen.md` | 宿主存在 `spawn_teammate` 时（历史资料，0.4.x 无此形态） | 老一代参数、成员状态值与限制 |
| `member-models.md` | 需要按任务挑模型时 | `list_subagent_models` 三档选型、0.4.1 `allowParentModel`/按提供方分组/默认项锁定、异构验收与停滞升级联动 |
| `model-roster.json` | 映射模型清单或调整主力版本 | 独立模型能力参考表（含 Opus / Gemini / GPT `sol`·`astra` / DeepSeek `4.1flash` / MiniMax M4 分档）与回退策略 |
| `tool-signatures.md` | 编写派活调用前 | 工具名与字段参数速查表（老一代历史对照 vs 0.4.x） |
| `long-horizon.md` | 跨模块或 `>= 2` 轮长程任务 | 先探路自规划与波次路线图、非终局不断链自闭环（含授权 `create_goal` 兜底）、`N/M` 进度账与 Prefix Cache 保护、分层验收（全量+增量合计默认最多 2 次）、连续 2 轮无增长切更强模型 `fresh` 跑 1 轮再止损、Lead 压缩后三步重锚 |

### `team-digest` 与常驻 Lead 指令

- **`team-digest`**（[skills/team-digest/SKILL.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/skills/team-digest/SKILL.md)）：本轮有 `>= 2` 个成员或跨 `>= 2` 轮时，在 `reports/<YYYY-MM-DD>-<effort>.md` 汇总六块固定骨架，首行固定报告 `主目标：达成/部分达成/未达成（N/M）`。
- **三组派活工具**：`subagent` / `subagent_fork` 建成员（老一代的 `spawn_teammate` 属于历史，不在受支持的 0.4.x 宿主上），`send_message` 续聊与催办，`team_task_create` / `team_task_get` / `team_task_list` / `team_task_update` 管任务板。
- **低上下文开销与零冲突**：两个预置的 persona 分别与官方 `ptc` / `standard` 英文基线逐字相同，Lead 指令单独走 `system prompt` 第 `order 610` 段（465 字，仅 `lead-*` 根会话；子代理改注入 199 字 `TEAMMATE_CLOSING_SECTION`），只在每轮锚定「先保主目标，枝节记遗留」、「自规划与闭环」与「长程止损」；`lead-mode:decisions`（`order 90`）在待决为 0 时返回空串保护 Prefix Cache。若同名 skill 或命令已存在，宿主先到先得，本插件自动让位。

## 兼容与限制

| 项 | 说明 |
|---|---|
| 宿主与 Node | 要求 `dsh ^0.4.0-rc.2 || ^0.4.1-alpha.1`（`engines.dsh`），Node.js `>= 24.9.0`；两个目标 `0.4.0-rc.2 || 0.4.1-alpha.1` 均已在隔离 `DSH_HOME` 实测通过；只支持 0.4.x 宿主（`0.2.x`/`0.3.x` 不支持） |
| Agent Teams | 0.4.x 的 `subagent` 形态；选 `lead-*` 预置自动开启官方 Team |
| CUA 与 `cua_run_code` | 0.4.1-alpha.1 起 CUA 改为预置 opt-in：`lead-ptc` 加载 `tool-cua`（`exposedTool: cua`），PTC 里调用 raw `tools.cua` 动作工具（无 JS 代码载荷、不在静态写守卫扫描面，与不拦 `bash`/`pwsh` 同取舍）；`lead-cordis` 直接暴露 `cua_run_code`（仍受扫描）。0.4.0-rc.2 上 CUA 自动注册：`lead-ptc` 经 `tools.cua_run_code` 绑定调用，`lead-cordis` 直调 `cua_run_code`；两种形态的 Node 写盘与 `run_code` 同走一套静态扫描，只允许写入 `.scratch/`，只读或仅桌面观察的程序放行。`tool-cua` 行在 0.4.0-rc.2 上因包不存在而保持 disabled |
| 预置适用面 | 镜像自 web-app 预置，只适用于桌面端与 Web profile |
| 子智能体模型 | 宿主「子智能体 → 模型选择」默认关闭；关着时未配置 `defaultModel` 跟随父路由，设了 `defaultModel` 时优先走 `defaultModel`（单条清单不传模型参数，走 `defaultModel` 或继承父路由）；0.4.1-alpha.1 的设置页新增「与父 Agent 相同」（`allowParentModel`）、按提供方分组与默认项锁定，旧配置保存一次后生效；修改设置实时生效 |
| 打断成员 | 工具自身的 `interrupt` 参数默认是 `true`，但官方 `ptc`/`standard` 基线与两个 `lead-*` 预置都显式写了 `interrupt: false`；硬打断前需请用户开启 |
| 宿主侵入边界 | `cordis.patch.yml` 只有三行 `insert`（插件本体 + 两个预置），补丁本身不注册全局工具；`tools.guard` 在插件级全局安装但按 `isLeadRoot` 过滤（只对 `lead-*` 根会话拦业务文件直写，子代理与官方预置直接放行），并对 `run_code` / `cua_run_code` 里的 Node 写盘做静态扫描（raw `cua` 无代码载荷、不在扫描面）；7 个 `lead_*` 工具与 `lead-mode:decisions` 仅挂载到 `lead-*` 根会话，不拦截请求 |
| 缺服务降级 | `skills`、`commands`、`agentTeams` 任一缺失时插件仍挂载，仅打 warning 并停用对应能力；宿主缺少可观测或会话持久化服务时 `lead_*` 自然回退原流程 |
| Team 开启边界 | 受支持的 0.4.x 宿主切到 `lead-ptc` 或 `lead-cordis` 会自动开启该根会话的官方 Team（非 Lead 预置用 `/skill lead-mode` 时需手动开会话开关）；旧代际装 profile 包已不在 0.6.0 支持范围 |

两代工具字段逐项对照见 [docs/agent-teams.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/agent-teams.md)，版本错配与兼容性 preflight 分析见 [docs/why.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/why.md)。

## 文档索引

| 主题 | 中文 | English |
|---|---|---|
| 动机、问题拆解与能力边界 | [docs/why.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/why.md) | [docs/en/why.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/en/why.md) |
| 安装、开启 Team、用法与依赖表 | [docs/usage.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/usage.md) | [docs/en/usage.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/en/usage.md) |
| 两代 Agent Teams 对照与并行规则 | [docs/agent-teams.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/agent-teams.md) | [docs/en/agent-teams.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/en/agent-teams.md) |
| 设计取舍与官方预置差异 | [docs/design.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/design.md) | [docs/en/design.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/en/design.md) |
| 仓库结构、本地测试与发布流程 | [docs/development.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/development.md) | [docs/en/development.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/en/development.md) |
| Lead 工作法全文 | [skills/lead-mode/SKILL.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/skills/lead-mode/SKILL.md) | — |
| 团队汇总规则全文 | [skills/team-digest/SKILL.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/skills/team-digest/SKILL.md) | — |
| 术语表、更新日志与汇总样例 | [GLOSSARY.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/GLOSSARY.md) · [CHANGELOG.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/CHANGELOG.md) · [reports/](https://github.com/xiebaiyuan/dsh-lead-mode/tree/main/reports) | — |

`docs/` 目录不打进 npm 发布包，所有链接均使用 GitHub 绝对地址，在 npmjs.com 页面同样可直接打开。

## 友链：dsh-context

本插件只管 Lead 工作法；整支团队的状态监控、花费与跨智能体通信可视化由独立项目 [dsh-context](https://github.com/bowenliang123/dsh-context) 提供。

| 项 | 值 |
|---|---|
| 仓库 | https://github.com/bowenliang123/dsh-context |
| 作者 | bowenliang123 |
| 许可 | Apache-2.0 |
| 装法 | `dsh plugin --profile <你的 profile 名> add dsh-context` |

它不随本插件安装，也不是本插件的依赖；只有单独安装它后，编队页面才会出现。

安装后每个会话在 Context 右侧增加「编队 / Fleet」标签页，右栏 Context 面板同步展示同一张卡片，包含五个区块：

| 区块 | 看什么 |
|---|---|
| 概要 | 成员状态、实时上下文用量、预估花费、任务进度 |
| Agent Network | 当前 agent、父级及所有下级成员（一人一张卡） |
| Fleet Members | 各成员角色、模型、最新回复、运行时长、步数与在办任务数 |
| Tasks | 团队任务与成员派活按 owner 分组展示，含 `blocked_by` 依赖链 |
| Agent Comms | 团队消息、邮箱投递与运行时结算通知流水 |

## 友链：LINUX DO

- [LINUX DO](https://linux.do/) — 开发者与极客交流社区。

## 许可

MIT + NO CLAUDE 许可（MITNC-1.0）。全文见 [LICENSE](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/LICENSE)。

除 Anthropic, PBC 及其关联方外，所有人按 MIT 条款获得授权。Anthropic, PBC 及其关联方不获得任何版权、专利或其他权利，包括不得访问、训练、评测、蒸馏或以数据挖掘方式使用本项目。
