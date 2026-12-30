# PTC 下的调用形状

仅 PTC 会话读取；native 会话直调工具，跳过本文件。`0.6.0` 只支持 DSH `0.4.0-rc.2` 与 `0.4.1-alpha.1`。

## 预置

本插件提供两个预置：`lead-ptc` 走 PTC（镜像 0.4.1 官方 `ptc`，29 行），`lead-cordis` 重基线到 0.4.1 官方 `standard`（28 行，工具可直调；保留 `lead-cordis` id 与展示名「Lead · 创造」，旧官方 `cordis` 已移除）。判别规则见主文件 §2.1，本文件只说明 PTC 调用方式。

## scoped-repl 执行规范（0.2.3+ 默认，0.4.x 仍适用）

DSH `0.2.3` 起，Node PTC 默认以 `persistent-in-memory` 下的 **`scoped-repl`** 模式运行：

- **禁止顶层 `return`**：顶层 `return` 会被运行时拒绝，改用**最后一条顶层表达式语句**作为返回值。
- **跨次调用保留绑定**：同一存活 Agent 内，顶层变量与函数声明会保留到后续 `run_code` 调用。
- **模块导入**：使用 `await import(...)` 替代 `require`。

## 调用形状只有一种

```ts
run_code({ code: "await tools.team_task_list({})", description: "看任务板" })
```

- 直调 `team_task_list` 会被拒，报错原文是 `only run_code is callable directly`（`0.2.3-alpha.2+` 为 `unknown tool "<name>"; tools you can call directly: run_code`）。
- `team_task_*`、`subagent`、`subagent_fork`、`send_message`、`wait_agent` 都在 system prompt 的 SDK 块中（判据见主文件 §2.2），程序内写 `await tools.xxx(args)`。
- 参数照 SDK 声明传入。工具失败抛 `ToolCallError`，用 `try/catch` 捕获即可继续执行。
- 只将最后表达式或 `console.log` 控制在所需摘要，不将完整结果原样返回上下文。

一次程序里建任务、派活（注意末尾用圆括号包裹对象表达式，不用 `return`）：

```ts
run_code({
  code: `
    const t1 = await tools.team_task_create({ subject: "改 A 模块", description: "验收：单测全绿" })
    const t2 = await tools.team_task_create({ subject: "改 B 模块", description: "验收：单测全绿" })
    const a = await tools.subagent({ name: "mate-a", description: "A 模块", prompt: "..." })
    const b = await tools.subagent({ name: "mate-b", description: "B 模块", prompt: "..." })
    ({ tasks: [t1.id, t2.id], members: [a, b] })
  `,
  description: "建两个任务并派两个成员",
})
```

`subagent` 调用立即返回名称，不等成员完成，可在同一次 `run_code` 中连续派发多个成员。

## CUA 调用（按宿主代际）

- **`0.4.1-alpha.1`（预置 opt-in）**：`lead-ptc` 的条件 `tool-cua` 行用 `exposedTool: cua`，在 `run_code` 内调用 raw 动作工具 `await tools.cua({ ... })`（动作请求，不是 `{ code, description }` 程序；没有 JS 写盘载荷，不在 Lead 写守卫静态扫描面，与不拦 `bash` 同取舍，不得借 CUA 或桌面方式绕过写守卫）。
- **`0.4.0-rc.2`（提供方自动注册）**：`cua_run_code` 作为 `tools.cua_run_code` 程序绑定，在 `run_code` 内调用 `await tools.cua_run_code({ code, description })`，参数兼容旧探针 `{ program }`；与 `run_code` 同受静态写守卫扫描。
- `lead-cordis` 在两个版本上都直调 `cua_run_code`（`{ code, description }`），仍受静态扫描，不属于本文件范围。

## 并发读

`team_task_list`、`team_task_get`、`list_agents` 这几个读工具并发安全，程序内可用 `Promise.all` 并发读取。

## 两项硬边界

禁止在 `run_code` 中调用 `wait_agent`：`wait_agent` 在此完全无效且 `run_code` 单次执行默认 120 秒、上限 600 秒，等待只会耗尽沙箱预算。派完活结束回合，等待成员通知唤醒。

宿主自 0.4.x 起已移除 workflow，本插件两个预置都不再提供 workflow 行，也不再用它替代派活。
