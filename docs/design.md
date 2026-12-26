# 设计取舍

[← 返回 README](../README.zh-CN.md) · [English](en/design.md)

本插件不在 DSH 本体上做侵入式改造，而是在官方预置旁边叠加一层可卸载的工作方法与仅对 `lead-*` 根会话生效的控制面保护。下面说明作用域隔离边界，以及两个 Lead 预置与官方基线之间的逐项差异。需要了解动机与兼容背景，见 [why.md](why.md)。

## 作用域隔离与不干扰官方

- **预置只增不改**：`cordis.patch.yml` 全文仅包含三条 `insert`：插件本体（`dsh-lead-mode`）以及两个新建预置（`lead-ptc`、`lead-cordis`）。官方 `standard`、`ptc`、`cordis` 预置一字未改，补丁本身不注册任何全局工具。
- **提示词按根/子分流且保护 Prefix Cache**：`lead-mode:role`（`order: 610`，宿主 `TEAM_POLICY` 之后第 10 位）对官方预置返回空串，只对 `lead-*` 根会话注入 466 字的 `LEAD_ROLE_SECTION`，对 `subagent`/`subagent_fork` 后代改注入 199 字的 `TEAMMATE_CLOSING_SECTION`（避免子代理继承「不改代码」规则）。`lead-mode:decisions`（`order: 90`）只在 `lead-*` 根且存在待决项时输出一行计数，无待决时返回空串以维持 Prompt Prefix Cache。
- **全局写守卫按 `isLeadRoot` 过滤**：DSH 的 `ctx.tools.guard` 是宿主插件级接口，因此 `lib/guard.js` 在插件级安装一条守卫并在执行期立刻检查 `isLeadRoot(execution.agent)`。非 Lead 根（官方预置与所有子代理）直接返回 `undefined` 放行；只有 `lead-*` 根会话的 `write`、`edit`、`str_replace_editor`、`apply_patch` 与 PTC `run_code` / CUA `cua_run_code`（DSH `0.3.0-rc.3` 起 CUA 默认开启，`cua_run_code` 与 `run_code` 走同一套静态扫描：先剥离 JS 注释再追踪最多 3 层简单变量绑定，读取 `code` 并兼容旧探针 `program`，拒绝文案带实际工具名）被限制在 `<cwd>/.scratch/` 之内。`bash` / `pwsh` 刻意不拦截，保留 Lead 的只读核证能力。
- **7 个控制面工具子树隔离**：`lead_activity`、`lead_job_kill`、`lead_compact`、`lead_switch_model`、`lead_decision_post` / `lead_decision_list` / `lead_decision_clear` 只挂载在 `lead-*` 根会话的 `rootAgent.ctx.tools` 上，不进全局工具表；涉及成员的操作均先经 `collectDescendantSessions` / `resolveDescendantTarget` 校验目标属于当前 Lead 子树，跨树与盲杀一律拒绝。
- **生命周期钩子非阻塞**：插件监听 `agent/created`、`agent-preset/selected`、`agent/status` 与 `agent/inbox/claimed`，用于自动开启官方 Team（`lead-*` 根会话）和排空延迟压缩/切模型队列。`agent/created` 内严禁同步 `await agent.whenIdle()`，延迟动作一律转入微任务队列，防止宿主启动死锁。
- **冲突让位与服务降级**：`skills`、`commands`、`agentTeams` 等各自通过独立 `ctx.inject()` 挂载，缺哪一项只打 warning 并跳过对应能力；若同名 skill 或命令已存在，DSH 按先到先得保留前者，本插件让位。

## 与官方预置的差异

Lead 层只改变工作方式，不增减工具集，因此两个预置各自逐字段镜像官方预置，只留必要差异：

| 预置 | 插件行数 | 官方基线 | 与基线的差异 |
|---|---|---|---|
| `lead-ptc` | 26（24 基线 + 2 双版本条件行） | `ptc` | `skill-filesystem` 去掉 `customSkillDirs`；`tool-subagent` 加 `agentPreset: ptc`；两对跨版本改名包用 `!!js` 条件行 |
| `lead-cordis` | 23 | `cordis`（创造） | `skill-filesystem` 去掉 `customSkillDirs`；`tool-subagent` 加 `agentPreset: cordis` |

persona 与官方英文基线逐字相同，不是差异项。`tool-plugin-manager` 行与 `skill-filesystem` 的 `excludedSkills`（仅 `lead-cordis`）在官方预置里本来就有，同样不算差异：`test/fixtures/` 里三份官方预置 fixture 留作结构对照基线。

常驻 Lead 指令（`LEAD_ROLE_SECTION`，466 字，上限 479 字、达到 480 报错）分六段锚定核心动作：

1. 只做决策、拆活与派活，调查派成员，验收按风险分级（低风险自验核证直通，中高风险派独立成员），结论由自己判断并讲给用户；先保主目标、枝节记遗留，判据具体且返工不自己补位。
2. 派活前加载 `lead-mode` skill（覆盖两代差异、挑模型、任务板、写作用域、并行、验收、自规划与闭环、长程止损、难度升级）。
3. 派活先用 `list_subagent_models` 成对挑选 `provider/model`，禁止编造 id（只有一条时跟随父模型）。
4. 派完活立刻结束回合等通知，不调 `wait_agent`、不轮询，催人用 `send_message`；可并行的活一次全派完，别逐件等。
5. 开局核对 `team_task_*` 判断 Team 是否开启，没开即停手并请用户敲 `/lead-mode`。
6. 要求成员第一步建 `.scratch/<effort>/worklog-<mate>.md`，收尾前补完最后一轮。

后代子代理的 `TEAMMATE_CLOSING_SECTION`（199 字）则明确成员可直接查证、改代码与跑测试，不用再向下拆活，并在收尾写明 4 态标签与四块内容。

### 各预置具体配置差异

- **`lead-ptc`**：完整镜像官方 `ptc` 相对 `standard` 的三处差异：`workflow-ptc` 与 `tool-workflow` 均 `disabled: true`、`tool-cordis` 换成 `tool-registry-ptc`，加上预置自身的 `id`/`order`。此外额外带两条 `!!js` 条件行，使 `tool-registry-ptc` / `tool-executor-ptc` 与 `tool-document` / `tool-office` 在 `0.2.2-rc.5` 和 `0.2.3-alpha.3+` 上自动选中宿主已安装的那一方。只有 `run_code` 可直调（CUA 默认开启后的 `cua_run_code` 是 `tools.cua_run_code` 程序绑定，不在直调工具面），其余工具均在沙箱 TypeScript 中通过 `tools.xxx()` 调用。
- **`lead-cordis`**：完整镜像官方 `cordis` 形态：包含 `tool-cordis` 与 `planning` 分组，工具可直调，启用 workflow 两行，且按官方基线不含 `tool-registry-ptc` 与 `tool-document` / `tool-office`。
- **`customSkillDirs` 的唯一省略**：官方 `cordis` 与 `ptc` 的 `skill-filesystem` 行都带有 `!!js` 表达式，按 `cordis.patch.yml` 自身的 `baseUrl` 解析 `@deepseek-ai/dsh-agent-preset/package.json` 来拼 `skills` 目录。官方预置的 `baseUrl` 位于 `app.asar` 内，而本插件在 profile 的 `node_modules/dsh-lead-mode/` 下加载，解析不到宿主包会直接抛错，因此该行去掉 config；代价是 `dsh-doc` 不在两个预置的 filesystem skill 目录里。
- **保持官方打断配置**：`tool-subagent-control` 的 `config.interrupt: false` 两个预置与官方基线同步保留，因此 skill 中的硬打断动作全部写成有条件触发。
- **保持 classic subagent 启用**：`tool-subagent-control`、`tool-subagent`、`tool-subagent-fork` 保持启用（`list_agents` 已随 0.2.2 并入 `tool-subagent-control`），Team 工具本身始终由宿主运行时控制，不由预置决定。
