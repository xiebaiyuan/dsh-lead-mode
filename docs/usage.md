# 安装与用法

[← 返回 README](../README.zh-CN.md) · [English](en/usage.md)

本篇覆盖从安装到日常使用的完整细节：两条安装路径、三步上手、完整能力清单（预置、两个 skill、`/lead-mode`、`/decide`、7 个作用域 `lead_*` 工具、写守卫与常驻指令）、官方依赖包清单，以及历史附录：老一代宿主安装命令为什么钉死版本号。如果想快速了解，看 README 里的「快速上手」即可；如果想了解设计取舍，见 [design.md](design.md)。

## 安装插件

任选一种安装方式：

从 npm 安装：

```bash
dsh plugin --profile <你的 profile 名> add dsh-lead-mode
```

从 GitHub 安装：

```bash
dsh plugin --profile <你的 profile 名> add https://github.com/xiebaiyuan/dsh-lead-mode
```

装完重启 DSH，在新会话的预置下拉列表里就能看到「Lead · PTC」与「Lead · 创造」。

> `0.6.0` 只支持 DSH `0.4.0-rc.2` 与 `0.4.1-alpha.1`。`0.2.x`/`0.3.x` 老宿主线（含 `spawn_teammate` 老一代 Team 形态与老 profile 包）不在本次发行支持范围，需要时请留用旧版插件。

## 三步上手

1. **切换 Lead 预置**：在新会话预置列表里选择「Lead · PTC」或「Lead · 创造」。切换后，插件会自动为该根会话开启官方 Team，按宿主服务注册 465 字的常驻 Lead 指令（`system prompt` 第 `order 610` 段，只对 `lead-*` 根会话注入），并挂载 7 个作用域 `lead_*` 控制工具与 Lead 根防误写守卫。两个预置的 persona 分别与官方 `ptc` / `standard` 英文基线逐字相同，不是差异项。
2. **输入 `/lead-mode` 检查依赖**：该命令不派活，只诊断当前会话的 Team 运行时与两个预置注册状态；依赖齐备返回 success，缺组件给出会话开关提示；若某个预置已加载失败（`broken`），报告 `加载失败（原因首行）` 并以 error 返回，不会误报依赖齐全。
3. **开始派活**：依赖齐备后，模型会自动拆解任务、并行派给成员、等通知验收并收尾；需要用户拍板的非阻塞取舍会写入待决策收件箱（可用 `/decide` 异步查看与批复）；若 Team 工具未挂载，模型第一句话就会停手并提示开启。

## 只用 skill，不切换预置

不换预置也能用这套方法。只要插件已安装，在 `standard`、`ptc` 或自定义预置的会话里输入 `/skill lead-mode` 即可加载工作法（模型认为需要时也会自己调用）。0.4.1-alpha.1 起 `standard` 改作传统模式（Legacy）、内置 `cordis` 已移除，旧会话记录的 `cordis` 会回退为 `standard`。

区别在于非 Lead 预置既不自动开启 Team，也不会注入常驻指令、`lead_*` 工具、`/decide` 计数上下文或 Lead 根写守卫（它们只对 `lead-*` 根会话生效），因此首次使用建议先确认会话 Team 开关已开并敲一次 `/lead-mode`。`team-digest` 同理，不绑定预置，任意会话收尾前均可按触发条件使用。

## 提供的能力清单

所有能力都不修改官方 `standard` / `ptc` 预置（0.4.1 起内置 `cordis` 已移除），运行时控制面严格限定在 `lead-*` 根会话（详见 [design.md](design.md)）：

| 能力 | 入口 | 你需要做什么 |
|---|---|---|
| Lead 预置（两个） | 预置下拉「Lead · PTC」或「Lead · 创造」 | 选择一个切换（自动开 Team） |
| Lead 工作法 skill | `/skill lead-mode`（模型可自动加载） | 不用管 |
| 团队汇总 skill | `/skill team-digest`（收尾前按条件加载） | 不用管 |
| 依赖自检命令 | `/lead-mode` | 怀疑缺依赖时运行 |
| 待决策收件箱命令 | `/decide`（配合 `lead_decision_*`） | 异步查看或批复待决策项 |
| 7 个作用域 `lead_*` 工具 | 仅挂载到 `lead-*` 根会话的 `agent.ctx.tools` | 自动挂载，缺服务时回退 |
| Lead 根防误写守卫 | 全局 `tools.guard`（按 `isLeadRoot` 过滤） | 自动生效，只放行 `.scratch/` 台账；对 `run_code` / `cua_run_code` 里的 Node 写盘做静态扫描（0.4.1 `lead-ptc` 的 raw `cua` 无代码载荷、不在扫描面） |
| 常驻 Lead 指令与待决提示 | `lead-mode:role`（`order 610`）与 `lead-mode:decisions`（`order 90`） | 自动生效 |

### 一、Lead 预置（两个）

Lead 不改变工具能力，因此两个预置分别镜像 0.4.1 官方预置，只留必要改动：

| 预置 | 插件行数 | 基线 | 差异 |
|---|---|---|---|
| `lead-ptc` | 29 | 官方 `ptc`（`0.4.1-alpha.1`）逐字段复制 | `skill-filesystem` 去掉 `customSkillDirs`；`tool-subagent` 加 `agentPreset: ptc`；`tool-cua`（`exposedTool: cua`）用包存在性 `!!js` 条件（0.4.1-alpha.1 启用、0.4.0-rc.2 禁用）；`tool-plugin-market` 保持 `disabled: true` |
| `lead-cordis` | 28 | 官方 `standard`（`0.4.1-alpha.1`）重基线 | `skill-filesystem` 去掉 `customSkillDirs`；`tool-subagent` 加 `agentPreset: standard`；`tool-cua`（`exposedTool: cua_run_code`）带同款条件；不抄 `availability: legacy`；无 workflow 行 |

persona 分别与官方 `ptc` / `standard` 英文基线逐字相同，不是差异项。`tool-plugin-manager` 行在两个官方预置里本来就有，同样不算差异；`progress-updates`、`tool-cordis`、`tool-document` 已随官方 0.4.1 基线补齐。

`lead-cordis` 保留 loader id `preset-lead-cordis`、config id `lead-cordis` 与展示名「Lead · 创造」以兼容旧会话；因为 DSH 0.4.1 删除内置 `cordis` 预置并新增 `standard` 的 `availability: legacy`，它重基线到 `standard` 且故意不设 `availability`，保持可见、可按 ID 选择（`order` 6 与 7，排在官方 1–4 之后）。`lead-ptc` 的 `tool-plugin-market` 有意保持 `disabled: true`，不照搬 0.4.1 官方 `ptc` 的条件启用。

- **`lead-ptc`**：PTC 形态。仍只有 `run_code` 能直接调用；bash、文件读写、搜索、web、todo、skill、goal、plan、compaction、subagent、`team_task_*` 等都在 TypeScript 程序里通过 `tools.xxx()` 调用。CUA 分代：0.4.1-alpha.1 上 CUA 由预置 opt-in，条件启用的 `tool-cua` 行（`exposedTool: cua`）让 PTC 根调用 raw `tools.cua` 动作工具（动作请求，不是 `{ code, description }` 程序）；0.4.0-rc.2 上该行因包不存在而 disabled，CUA 仍由提供方自动注册，PTC 根经 `tools.cua_run_code` 程序绑定调用。
- **`lead-cordis`**：native 直调形态，重基线到官方 `standard` 后仍保留 `tool-cordis`、`planning` 与 `compaction` 分组以及 `tool-document`、`progress-updates`；宿主已移除 workflow，两个预置都不再有 workflow 行。0.4.1-alpha.1 与 0.4.0-rc.2 上都直接暴露 `cua_run_code`。

两个预置都省略了 `skill-filesystem` 里的 `customSkillDirs`：官方表达式用 patch 文件自身的 `baseUrl` 去解析 `@deepseek-ai/dsh-agent-preset`，外部插件目录解析不到宿主包会加载抛错，因此去掉该配置（代价是 `dsh-doc` skill 不在两个预置的文件系统目录中）。

#### 常驻 Lead 指令里的四条硬边界

| 边界 | 落地方式 |
|---|---|
| 只判断、派活、讲结论 | 控制面（`list_subagent_models`、`list_agents`、`team_task_*`、`send_message` 与 7 个作用域 `lead_*` 工具）由 Lead 自调；代码、文件、日志、CI、包检查等业务面一律派给成员。缺 Team 即停手，不用 `subagent` 冒充团队成员 |
| 验收按风险分级 | 纯文档或低风险小改动且确定性命令全绿（L0）由 Lead 核证直通；中等改动（L1）派 Tier 3 轻模型只读核 diff 与防改标；高风险或复杂改动（L2）派未参与实现的独立成员带回命令与输出；若本轮只有实现者本人，则另派一个只读成员复跑，不退回 Lead 自己跑 |
| 标准定高，返工不自己补位 | 判据写成可执行命令、精确数字或 `路径:行号`；只说「已通过」不算证据。同一件事退回两次仍不通过，就换人、砍掉做不到的部分（判据不降）或停下来问用户 |
| 从可选清单挑成员模型 | 派活前先调 `list_subagent_models`，从返回清单成对挑选 `provider/model`（可带推理档），禁止编造 id；清单只有一条时不要传模型参数（走 `defaultModel` 或继承父路由），别强行指定 |

**关于按成员挑模型的前提**：宿主「设置 → 子智能体 → 模型选择」默认关闭。关闭状态下，若全局配置了 `defaultModel` 则优先走 `defaultModel`，否则所有成员继承 Lead 当前的模型与推理档，不会自动挑更便宜的模型。如需分模型派活，请打开「允许 Agent 为子智能体选择模型」并勾选允许列表；修改设置后下一条派单实时生效。0.4.1-alpha.1 起设置页新增首行「与父 Agent 相同」（`allowParentModel`，独立于提供方、跟随调用时的父模型）、按提供方分组的折叠/全选、默认项始终勾选且不可取消；旧配置需在设置页保存一次，默认项授权才生效，未在 `allowedModels` 里显式授权的默认模型在显式选择时可能被拒（零传参仍走 `defaultModel`）。

### 二、Lead 工作法 skill（`lead-mode`）

`skills/lead-mode/SKILL.md`（357 行）随包扫描注册，不绑定预置，覆盖整套 Lead 运转流程：

- **开工判型与自规划对齐**：先区分 PTC 还是 native、判断 Team 形态与开关状态、没开就停手；长程或信息不足任务先派只读探路再由 Lead 自主产出波次路线图与主目标 `#1..#M` 判据（兼容 `plan-mode` 的 `exit_plan_mode`），高风险任务先对齐 ≤10 行改动契约，长程任务落盘目标宪章 `.scratch/<effort>/anchor.md`（≤30 行，含 Non-Goals），变更目标时接受纠正优先并升级版本（`v1 → v2`）；每次决策或派单前紧跟锚点脉冲头用 1–3 句陈述意图、依据与下一步动作。
- **分级拆活与按收益并行（§12 & §9.2）**：先按主目标、支撑（必须写明阻塞判据与停止线）、枝节分级，再按「无产出依赖 + 写作用域不重叠 + 并行收益大于开销」派活；枝节和降级耗时验收不进并行队列，直接记入 `.scratch/<effort>/leftovers.md`（降级查法需为可粘贴命令、路径或「对象 + 入口 + 判据」走查步骤）。
- **消息驱动、成员复用与自闭环接力**：复用政策明确为 `fresh` / `amend-same` / `pool`（`subagent_fork` 开头写身份切换声明）；熟练运用 `team_task_*` `list/get/claim/complete`，醒来首行先打锚点脉冲头并核主目标进度（§9.3），不因枝节回报新派单；未达 `M/M` 且未止损时就地滚动重规划并续派下一波不断链，不空手停下请示「要不要继续」；成员向下再拆受宿主 `maxDepth` 与共享预算约束。
- **4 态回执、评审甄别与 L0/L1/L2 分级验收**：要求成员收尾带 4 态标签（`DONE` / `DONE_WITH_CONCERNS` / `BLOCKED` / `NEEDS_CONTEXT`），严禁成员私自拍板承重产品或架构决策，回报一律视为待核验主张；评审意见（含同模型专家）按 `Accept / Reject + 理由` 逐条甄别；验收按 L0/L1/L2 分级执行，独立验收（全量与增量合计）单轮最多 1 次、长程默认最多 2 次、整个 effort 因验收打回的返工总计最多 2 轮，默认按通过推定且仅命中阻塞白名单才允许打回，窄范围热修带绿证直通；遵循证据新鲜度按边界变更判定与语义验收高于代理信号；极端场景可按严格三条件与五限制触发一次同模型方案专家。
- **上下文交接与多轮控制**：涵盖压缩检测、交接四步、`anchor` / `worklog` / `handoff` 规范（含 `anchor.md` 三档更新边界），以及多轮长程控制（每 3 轮或阶段切换心跳重锚、反支撑膨胀熔断、5 轮中期战报、授权后 `create_goal` 宿主兜底、Prompt Prefix Cache 保护与跨会话冷启动）。

主文件之外配备五份按需参考指南与一份独立模型能力配置（位于 `skills/lead-mode/references/`，通过注册时传入的 `resourceBase: { kind: 'directory', path }` 基准目录解析，不占常驻上下文）：

| 参考文件 | 何时按需读取 | 核心内容 |
|---|---|---|
| `ptc-calls.md` | 处于 `lead-ptc` 会话 | PTC 下 `run_code`（`scoped-repl`）调用形状、安全并发读与 CUA 分代（0.4.1 raw `tools.cua` / 0.4.0-rc.2 `tools.cua_run_code`） |
| `old-gen.md` | 宿主仍有 `spawn_teammate`（历史资料，0.4.x 无此形态） | 老一代建成员参数、状态值与上限说明 |
| `member-models.md` | 需按任务挑成员模型 | 五角色三档路由、跨渠道模糊匹配、0.4.1 `allowParentModel`/按提供方分组/默认项锁定、异构验收、缺档回退与停滞升级/回落联动 |
| `model-roster.json` | 需按角色归档清单或调整主力版本 | 独立可维护的模型能力参考表（Opus / Gemini Carbon·Neon / GPT `sol`·`astra` 最大版、DeepSeek `4.1flash` / Gemini `h*`、MiniMax M4 跨 Tier 1 方案审美与 Tier 2 执行、轻档）与回退策略 |
| `tool-signatures.md` | 编写派活调用前 | 两代工具名与参数对照表 |
| `long-horizon.md` | 预计 ≥2 轮派单或跨模块长程任务 | 先探路自规划与波次路线图（含 `exit_plan_mode` 协同）、开局模型编队、一屏目标宪章 `anchor.md`（≤30 行、三档更新边界）、每轮锚点脉冲头与决策意图陈述、`N/M` 进度账与 Prefix Cache 保护、L0/L1/L2 分层验收（合计默认最多 2 次）与防静默改标、连续 2 轮无增长/反支撑膨胀切更强模型 `fresh` 跑 1 轮并回落、5 轮中期战报、心跳重锚、5 步自闭环与 `create_goal` 宿主兜底、跨会话冷启动 |

**读宿主源码确认的两条关键行为**：

| 宿主事实 | 操作含义 |
|---|---|
| 成员收工会自动触发结算通知，内含收尾消息（`Its closing message:`） | 派完活结束回合即可，不必挂着等待 |
| `team_task_*` 状态变更不会唤醒空闲的 Lead | 老一代只唤醒正在等 `wait_agent` 的调用方；新一代只看自己收件箱。不能指望靠任务标 complete 触发通知 |

因此 Lead **不调用 `wait_agent`**（它只等自己收件箱，还会空耗 `run_code` 的 120 秒默认预算），也不用 `list_agents` 轮询；需要催办直接发 `send_message`，并在派活 prompt 中要求成员把交付物写进收尾消息。

### 三、团队汇总 skill（`team-digest`）

多成员协作收尾时，产出容易分散在多条收尾消息和多份工作日志里。`team-digest` 将它们收拢为一份持久化的团队汇总：

| 项 | 规则 |
|---|---|
| 触发条件 | 给最终答复前，本轮有 2 个以上成员或跨 2 轮以上 |
| 输出路径 | `reports/<YYYY-MM-DD>-<effort>.md`，收尾一次成型 |
| 六块固定骨架 | 结论 / 谁干了什么 / 验收证据 / 偏离与未验证 / 死路与决策 / 未决与下一步 |
| 取材顺序 | 先读收尾消息搭骨架，工作日志补细节，会话日志兜底 |

第 1 块「结论」首行固定报 `主目标：达成/部分达成/未达成（N/M）`（单独调用缺主目标判据时降级写 `主目标：未验证（缺主目标判据）`），某块无内容写「无」。`reports/` 下两份早期样例（`2026-10-29-team-digest.md`、`2026-11-11-readme-redesign.md`）已标注历史说明横幅，不作为当前范例效仿。细节见 [skills/team-digest/SKILL.md](../skills/team-digest/SKILL.md)（共九节）。

### 四、依赖自检命令（`/lead-mode`）

| 检查项 | 报告内容 |
|---|---|
| Team 运行时 | 是否挂载；老一代已挂载时顺带报 `maxMembers` |
| 两个预置 | `lead-ptc` 与 `lead-cordis` 各自状态：已注册 / 未注册（点名是哪行没生效）/ 加载失败（`broken` 诊断首行摘要）；只生效一半会点名缺的那个 |
| 缺失指引 | 受支持的宿主提示会话开关；老一代提供带版本号的安装命令（历史分支，仅旧宿主出现） |

依赖齐全返回 success，缺失任一项返回 error，不静默跳过。任一预置加载失败（`broken`）同样按 error 处理，文案带原因并说明不能选它，不会误报依赖齐全。

### 五、常驻 Lead 指令、写守卫与作用域控制面

切换 Lead 预置后，插件只在 `lead-*` 根会话上激活以下运行时保护与控制工具（官方预置零输出、零拦截）：

1. **常驻 Lead 指令（`lead-mode:role`，`order: 610`）**：465 字，只注入 `lead-*` 根会话，Team 未开时要求模型停手并指向 `/lead-mode`；`subagent`/`subagent_fork` 后代改注入 199 字 `TEAMMATE_CLOSING_SECTION`（允许直接改代码并约定 4 态四块收尾）。
2. **Lead 根防误写守卫（`lib/guard.js`）**：在插件级 `ctx.tools.guard` 安装，执行时按 `isLeadRoot` 过滤（子代理与官方预置直接放行）。`lead-*` 根会话调用 `write`、`edit`、`str_replace_editor`、`apply_patch` 时只允许写入 `<cwd>/.scratch/`；PTC `run_code` 与 CUA `cua_run_code`（0.4.0-rc.2 自动注册形态与 `lead-cordis` 直调形态都存在）都会先剥离 JS 注释再静态检查 Node 写盘 API（读取 `code`，兼容旧探针 `program`；拒绝文案带实际工具名），目标越界或动态路径无法验证时拦截，只读或仅桌面观察的程序放行；0.4.1-alpha.1 起 `lead-ptc` 的 raw `tools.cua` 没有 JS 代码载荷、不在静态扫描面（与不拦 `bash` 相同取舍），不得借任何 CUA/桌面方式绕过写守卫；`bash` / `pwsh` 刻意不拦截，保留 Lead 的只读核证能力。
3. **7 个作用域 `lead_*` 工具（挂载到 `rootAgent.ctx.tools`）**：

| 工具 | 参数与核心行为 | 边界与退化 |
|---|---|---|
| `lead_activity` | `agent`、`limit?`（默认 20，最大 50）、`outcome?`（`all` \| `error`） | 在线成员内存倒扫 `session.eventAt`（最多 400 事件，零磁盘 IO），离线走 `sessionPersistence` 有限尾窗；只查当前子树 |
| `lead_job_kill` | `job_id`、`agent?`、`reason?` | 先经 `jobs.get(jobId, ownerSessionId)` 核实作业归属当前子树成员再终止，拒绝跨树与盲杀 |
| `lead_compact` | `agent`、`reason?` | 成员 `idle` 时立即压缩（优先 `compaction.compactNow`，隔离预置回退 `/compact`）；运行中或离线排入空闲延迟队列 |
| `lead_switch_model` | `agent`、`provider`、`model`、`reasoning_effort?` | 通过 `agents.turnBoundaryOf` 检查回合边界；回合中途或离线请求暂存到下一回合边界生效，避免跨模型重放 `reasoning_content` 报错 |
| `lead_decision_post` | `title`、`options`、`kind?`、`allow_custom?`、`reference?` | 立即返回 `D1`、`D2`…，不阻断当前回合 |
| `lead_decision_list` | `status?`（`pending` \| `answered` \| `cleared` \| `all`） | 查看待决项或已拍板结果 |
| `lead_decision_clear` | `id`、`reason?` | 消化后把对应项标为 `cleared` |

4. **`/decide` 命令与待决上下文（`lead-mode:decisions`，`order: 90`）**：
   - 无参数输入 `/decide` 列出所有待决项；输入 `/decide D1 1` 或 `/decide 1 自定义回答` 拍板后，按会话状态通过 `agent.inject`（运行中）或 `agent.followup`（空闲）投递回执唤醒 Lead。
   - 按根会话原子落盘到 `<cwd>/.scratch/.decisions/<sha256(rootSessionId)>.json`（临时文件 + `renameSync`，单会话上限 200 条）。
   - `lead-mode:decisions` 在待决条数为 0 或非 Lead 根时返回空串，保护 Prompt Prefix Cache。

另有启动 warning 与 `/lead-mode` 命令面向用户：

| 通道 | 读者 | 触发时机 |
|---|---|---|
| 常驻 Lead 指令（`order 610`）与待决计数（`order 90`） | 模型 | 切到 `lead-ptc` 或 `lead-cordis` 时自动进入 system prompt，仅 `lead-*` 根会话 |
| 启动 warning 与 `/lead-mode` | 用户 | 检测到 `skills`/`commands`/`agentTeams` 服务缺失或手动执行自检命令时 |

在受支持的 0.4.x 宿主上，成员通过 `subagent` 建立，但仍以 `team_task_*` 是否存在判断是否已开启团队协作开关；老一代宿主上模型遇到缺 Team 工具会立即停下（历史分支，0.6.0 不支持老宿主）。

## 依赖的官方 bundle 与版本

本插件不捆绑以下包，它们由 DSH 宿主提供：

| 包名 | 版本要求 | 提供方 | 缺失影响 |
|---|---|---|---|
| `@deepseek-ai/dsh` | `^0.4.0-rc.2 \|\| ^0.4.1-alpha.1` | 宿主 | 无法安装插件 |
| `@deepseek-ai/cordis` | `^4.0.5 \|\| ^4.2.0-alpha.2` | 宿主 | 无法安装插件 |
| `@deepseek-ai/schemastery` | `^3.18.5 \|\| ^3.20.0-alpha.2` | 宿主 | 无法安装插件 |
| `@deepseek-ai/dsh-agent-preset-registry` | `^0.4.0-rc.2 \|\| ^0.4.1-alpha.1` | 宿主 | 预置不生效，`/lead-mode` 报「查不到」/未注册/加载失败 |
| `@deepseek-ai/dsh-skill` | `^0.4.0-rc.2 \|\| ^0.4.1-alpha.1` | 宿主 | skill 无法注册，启动 warning |
| `@deepseek-ai/dsh-commands` | `^0.4.0-rc.2 \|\| ^0.4.1-alpha.1` | 宿主 | 命令无法注册，启动 warning |

`package.json` 中的 `dshTarget` 为 `0.4.0-rc.2 || 0.4.1-alpha.1`，`engines.node` 为 `>=24.9.0`；`engines.dsh` 与四条 `@deepseek-ai/dsh*` peer 范围均为 `^0.4.0-rc.2 || ^0.4.1-alpha.1`，目标宿主为 `0.4.0-rc.2` 与 `0.4.1-alpha.1`（两个目标均已在隔离 `DSH_HOME` 实测通过，见 [CHANGELOG.md](../CHANGELOG.md) 的 0.6.0 验证段）。老一代 `@deepseek-ai/dsh-experimental-agent-team-profile` 已不在 0.6.0 依赖或支持范围：它是旧版插件给 `<= 0.2.2-rc.1` 老宿主的安装包，0.4.x 宿主上还进了 `RETIRED_BUNDLES`，不要安装。

## 历史资料：老宿主为什么钉 `@0.2.2-rc.1`（0.6.0 不支持老宿主）

> 以下仅是老一代宿主（`<= 0.2.2-rc.1`）与旧版插件的兼容记录。`0.6.0` 只支持 `0.4.0-rc.2` 与 `0.4.1-alpha.1`，不再安装或支持 profile 包；这些内容只用于阅读旧会话与旧版本记录。

`@deepseek-ai/dsh-experimental-agent-team-profile` 在 npm 上有三个 dist-tag：

| dist-tag | 版本 | 适配宿主 |
|---|---|---|
| `latest` | `0.1.5-alpha.2` | 0.1.x |
| `alpha` | `0.2.2-alpha.3` | 0.2.2 线早期预览 |
| `next` | `0.2.2-rc.1` | 0.2.2 老一代 |

不带版本号安装会解析 `latest`（`0.1.5-alpha.2`），与 0.2.2 宿主完全不匹配，装完也无法挂载 Team 工具（2026-10-26 实测 `npm view @deepseek-ai/dsh-experimental-agent-team-profile version` 仍返回 `0.1.5-alpha.2`）。

因此本插件的老宿主指引（当前 `/lead-mode` 的历史诊断分支、旧版启动 warning 与 `SKILL.md` 的历史说明）都显式钉死 `@0.2.2-rc.1`，对应老一代最后发布线的 `next` 标签（而 `0.6.0` 的 `dshTarget: 0.4.0-rc.2 || 0.4.1-alpha.1` 只覆盖受支持的 0.4.x 宿主）；常驻 Lead 指令（465 字）故意不塞长命令，以节省每轮常驻上下文。

两代工具的具体参数、并行规则与老一代历史对照见 [agent-teams.md](agent-teams.md)。
