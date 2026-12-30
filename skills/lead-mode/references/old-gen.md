# 老一代：spawn_teammate 的细节（≤ 0.2.2-rc.1）

仅当本会话存在 `spawn_teammate` 时读本文件（宿主 ≤ `0.2.2-rc.1`，依赖官方 profile 包；受支持的 0.4.x 宿主走新一代 `subagent`，跳过本文件）。`0.6.0` 只支持 DSH `0.4.0-rc.2` 与 `0.4.1-alpha.1`，本文件仅作历史兼容参考，不向老宿主宣称支持。工具参数差异见 `references/tool-signatures.md`，状态取值见主文件 §7.3。

## 四条硬约束

1. **不能单独指定模型**：`spawn_teammate` 无 `model` 或 `provider` 参数。成员继承 Lead 在 spawn 那一刻的路由；整队换模型须切换 Lead 自身模型，按任务挑模型只能改用经典 `subagent`。
2. **名字永久，不可复用**：创建失败的名字同样占位，且计入 `maxMembers` 成员上限（可经 `/lead-mode` 查看）。
3. **`context` 只有 `fresh` 和 `fork`**：`fresh`（默认）看不到 Lead 历史；`fork` 继承 Lead 已完成回合，仅当任务依赖未落盘决策且 `prompt` 写不全时选用，并在 `prompt` 开头写明身份切换声明（见主文件 §5.1）。
4. **建成员前先 `list_agents`**：避开已占用名称，确认未触达 `maxMembers`。

## 四个参数

| 参数 | 要点 |
|---|---|
| `name` | 小写连字符，永久不可复用 |
| `description` | 一行职责，给用户看与后面对账 |
| `prompt` | 全部指令，写法见主文件 §5.1 |
| `context` | `fresh`（默认）或 `fork` |

## 模型：只能整队换

| 想要什么 | 怎么做 |
|---|---|
| 整队换模型 | 切换 Lead 自身模型，此后新 spawn 的成员跟着变 |
| 按任务挑模型 | 改用经典 `subagent` 工具（支持 `provider`、`model`、`reasoning_effort`、`agent_preset`） |

代价说明：经典 `subagent` 是一次性子代理，无共享任务板与持久身份；选用团队能力即需接受统一模型。此代价仅对老一代成立，新一代成员本身即 `subagent`，支持按成员挑模型。

## 名册、通信与上下文工具

- `list_agents` 返回整棵树，行内含成员 `id` 与状态（新一代不含 `id`）。
- 发消息与打断参数名均为 `target`（`send_message({ target, message })`、`interrupt_agent({ target })`），仅 Lead 可建人或打断，打断不清空排队消息。
- 建成员后立即返回名称，不等其完成；任务板视图字段为 `ownerName`（新一代为 `owner`）。
- 可选 `lead_*` 宿主工具在老宿主缺失服务时自然回退原流程。
- 成员会话被压缩时用 `session_event_search` 查 `compaction/start`，检测与交接四步见 `references/handoff-and-escalation.md`。

完成标准：建人前已调 `list_agents` 避重名并核对 `maxMembers`；`send_message` / `interrupt_agent` 使用 `target` 参数；未向 `spawn_teammate` 传 `model`/`provider`。
