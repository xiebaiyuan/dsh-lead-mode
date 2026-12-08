# dsh-context 编队页（可选）

仅在需要全局可视化查看整队成员、任务板与通信记录时读取；未安装 `dsh-context` 跳过本文件。

工具调用只能逐条读取；要全局查看整队工作与通信，引导用户开启 **dsh-context** 编队页。

这是独立项目，不随本插件安装，也不是本插件依赖。仓库：https://github.com/bowenliang123/dsh-context（作者 bowenliang123，Apache-2.0）。

安装命令：`dsh plugin --profile <你的 profile 名> add dsh-context`

| 区块 | 看什么 |
|---|---|
| 概要 | 成员状态、实时上下文、预估花费、任务进度 |
| Agent Network | 当前 agent、父级、全部子代理，一人一张卡 |
| Fleet Members | 每个成员的角色、模型、最新回复、运行时长、步数、在办任务数 |
| Tasks | 团队任务与子代理派活集中展示，按 owner 分组并带 `blocked-by` 链 |
| Agent Comms | 成员间通信、邮箱投递与运行时结算通知 |

入口：任意会话点击 **编队 / Fleet** 标签页（位于 **Context** 右侧），右栏 **Context** 面板也有同一卡片。派活时可告知用户去此处看实时进度，比文字复述更直观。
