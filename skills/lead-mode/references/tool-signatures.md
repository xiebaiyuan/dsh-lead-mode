# 两代工具名与参数差异

写调用前核对一次。完整签名由宿主工具清单或 SDK 块给出，此处不复述；下表差异基于宿主 `0.2.3-alpha.3` 实测，并在 `0.3.0-rc.2`、`0.3.0-rc.5`、`0.4.0-rc.2` 与 `0.4.1-alpha.1` 上对照工具清单复核；切换宿主版本后先再对照一次清单。`0.6.0` 只支持 `0.4.0-rc.2` 与 `0.4.1-alpha.1`，老一代一列仅作历史对照。

CUA 按宿主代际区分（0.6.0 支持的两个宿主）：

- **`0.4.1-alpha.1`（预置 opt-in）**：两个预置都加载条件启用的 `tool-cua`。`lead-ptc` 用 `exposedTool: cua`，PTC 里调用 raw 动作工具 `tools.cua`（动作请求，不是 `{ code, description }` 程序；没有 JS 写盘载荷，不在 Lead 写守卫静态扫描面，与不拦 `bash` 同取舍）；`lead-cordis` 用 `exposedTool: cua_run_code`，直接暴露 `cua_run_code`（参数 `{ code, description }`，兼容旧探针 `{ program }`），仍受静态扫描，不能借它绕过写守卫。
- **`0.4.0-rc.2`（提供方自动注册）**：`tool-cua` 包不存在，条件行保持禁用，CUA 仍自动注册。native 根（如 `lead-cordis`）直接多出 `cua_run_code` 直调工具；`lead-ptc` 在 `run_code` 内通过 `tools.cua_run_code` 调用。两种形态都受静态扫描。

| 用途 | 老一代（有 `spawn_teammate`，历史） | 新一代（有 `subagent`，0.6.0 支持） |
|---|---|---|
| 建成员 | `spawn_teammate({ name, description, prompt, context })` | `subagent({ name, description, prompt, provider, model, reasoning_effort, agent_preset })`（无 `cwd`，子级自动继承调用者工作区目录） |
| 继承历史 | `spawn_teammate({ context: 'fork' })` | `subagent_fork({ ... })`，本插件预置里无模型与 `agent_preset` 参数 |
| 发消息 | `send_message({ target, message })` | `send_message({ agent, message })` |
| 打断 | `interrupt_agent({ target })` | `interrupt_agent({ agent })`，默认关闭（`interrupt: false`） |
| 看名册 | `list_agents` 给成员 id、名字、状态 | `list_agents({})` 返回 `{ running, limit, agents }`（共享并发容量 + 名称/路径/状态） |
| 挑模型 | 不支持，只能整队换 Lead 模型 | `list_subagent_models` 查清单，成对传 `provider` + `model`；支持宿主 `defaultModel` 覆盖默认继承；0.4.1 起 `allowParentModel`（与父 Agent 相同）与默认项锁定见 `references/member-models.md` |
| 认领任务 | `team_task_update({ action: 'claim' })` | 同左 |
| 任务 owner 与作用域 | `ownerName` | 工具返回统一映射为 `owner`（服务底层为 `ownerId`）；`write_scopes` 限工作区相对路径，禁绝对路径与 `..` |

三条常见误用：

- 不存在 `team_task_claim` 独立工具；认领须调 `team_task_update` 并传 `action: 'claim'`。
- 新一代不存在 `spawn_teammate`；建成员调用 `subagent`（且不传 `cwd`）。
- `wait_agent` 等待的是你自己收件箱的下一条输入（成员消息、完成通知、用户插话），仅返回 `{ timedOut }`，无 `noProgress` 字段；`timeout_ms` 范围 10000 到 3600000（默认 30000）。本 skill 禁用 `wait_agent`，原因见主文件 §5.3。
