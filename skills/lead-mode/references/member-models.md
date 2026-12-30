# 按活挑成员模型（新一代）

按活挑模型时读；默认继承跳过。`0.6.0` 支持 DSH `0.4.0-rc.2` 与 `0.4.1-alpha.1`。

## 两层开关

**按成员指定模型由两层开关共同决定，缺一层即只能跟随父模型。**

| 层 | 谁控制 | 默认 | 关着时传 `provider` 会怎样 |
|---|---|---|---|
| 工具实例 `modelSelection: true` | 插件预置，已开 | 开 | 报 `MODEL_SELECTION_DISABLED` |
| 宿主设置「子智能体 → 模型选择」 | 用户 | **关** | 只认父路由；其他路由报 `MODEL_ROUTE_NOT_ALLOWED` |

宿主设置路径：设置 → 子智能体 → 模型选择 → 打开「允许 Agent 为子智能体选择模型」，再到允许列表里勾选组合。`0.4.1-alpha.1` 起该页新增：

- 首行 **「与父 Agent 相同」**（`allowParentModel`）：独立于提供方，跟随调用时父 Agent 的当前模型；它是单独授权，不替代 `allowedModels`。
- 允许列表按提供方分组（可折叠、全选/全不选，重名显示 provider id）。
- **默认项锁定**：默认模型始终勾选且不可取消；改变默认模型后，原默认项恢复手动勾选。
- 旧配置开启模型选择后，需在设置页保存一次，默认项授权才生效；否则显式选择未在 `allowedModels` 里授权的默认模型会被拒（零传参仍走 `defaultModel`）。`0.4.0-rc.2` 没有该字段与界面。

`list_subagent_models` 与 `subagent` 每次调用均**实时读取当前设置**，编辑后对当前会话的下一次派活立即生效（不再会话钉死）。

## 默认子代理模型（`defaultModel`）

宿主在设置页（Plugins → Subagent）提供可选的 **默认子代理模型（`defaultModel`）**：

- 未传 `provider`/`model` 时，若宿主设置了 `defaultModel`，`subagent`（已开 `modelSelection: true`）会**优先使用 `defaultModel` 而非继承 Lead 父模型**；仅当未设置 `defaultModel` 时才继承 Lead 当前路由。
- `subagent_fork` 未开启 `modelSelection`，仍继承父级路由以复用前缀 KV Cache。
- **零传参分级编队**：可将 Lead 会话设为 Tier 1 旗舰模型（专注规划与终审），在宿主设置把 `defaultModel` 设为 Tier 2 主力执行模型，常规派活不传模型字段即可自动实现「旗舰 Lead + 主力执行成员」。
- **`allowParentModel` 语义**（手动改 profile 的 `subagent-model-selection-settings` 时）：写 `true` 会额外授权父模型（有固定默认时同时授权默认模型）；写 `false` 只授权默认模型 + 显式 `allowedModels`；省略则保持旧的显式列表语义（空列表仍报 `INVALID_MODEL_SELECTION_SETTINGS`）。该字段只由用户设置或手动改 profile 决定，插件不自动写。`list_subagent_models` 的工具 schema 与输出结构未变，允许清单可能多出默认模型与父路由。

## 判能不能挑

调 `list_subagent_models()`：

- 返回多条 = 有其他可选项，按清单挑选。
- 只返回一条 = 无其他可选项（可能开关未开，或仅授权了默认项/父路由一条）。两种情况均不编造其他 id；不传模型参数时按上节规则走 `defaultModel` 或继承父路由。`0.4.1-alpha.1` 打开设置且固定默认模型或 `allowParentModel` 时，单条可能是默认模型而非父模型，以清单实返为准。

当场核查已授权组合：派一名只读成员读取 `~/.dsh/profiles/<profile>/cordis.patch.yml` 中 `subagent-model-selection-settings` 一节，将 `enabled`、`allowedModels`、`defaultModel` 与（`0.4.1-alpha.1` 起的）`allowParentModel` 原文带回（设置页点保存会重写该文件）。

## 实时生效

`list_subagent_models` 与 `subagent` 每次调用实时读取当前设置，增删勾选后在当前会话下一次派活即生效，无需新开会话。老版本宿主（`<= 0.2.2-rc.5`）在会话开局把授权清单写入会话事件（`subagent/model-selection-policy`）的做法属于历史，`0.6.0` 不支持老宿主。

## 怎么挑

未设置 `defaultModel` 且不传 `provider`/`model` 时，成员继承 Lead 当前的 `provider`、`model` 与推理档；这是默认行为，不代表自动选用低价模型。清单只有 1 条时一般不传模型参数（遵循 `defaultModel` 或继承 Lead 同款），绝不编造 id（若同模型支持多档 `reasoning_effort`，则靠推理档拉开规划与查证深度）。

不同渠道的模型命名各异，可先调 `list_subagent_models()` 拿到实返清单，再对照独立可维护配置 `references/model-roster.json` 做**模糊匹配**（大小写不敏感、忽略渠道前缀与分隔符；同族多版本取数字最大者）：

- **规划/审美旗舰（Tier 1）**：`opus`（如 Opus 5.5）、Gemini `carbon`/`neon`、GPT 仅限 `sol` 或 `astra` 系列且取数字最大版本号、MiniMax M4（`minimax` + `m4`，忽略分隔符，如 `minimax-m4` / `MiniMax-M4` / `minimax/m4`，推理档给 `high`）。
- **主力执行（Tier 2）**：DeepSeek 当前暂定 `4.1flash`（如 `deepseek-4.1-flash` / `deepseek/4.1flash`）、Gemini 速执行档（`flash` 或以 `h` 开头的型号词段如 `hxxx`，排除 `thinking`/`high`/`carbon`/`neon`/`pro`/`lite`）、`sonnet`、MiniMax M4（`minimax` + `m4`，可同时承担主力执行与前端开发）。
- **只读轻量（Tier 3）**：`flash-lite`、`lite`、`haiku`、`mini`、`nano`、`fast`。

其中 MiniMax M4 跨两档路由：既可承担常规代码与前端实现的**主力执行（Tier 2）**，也可承担**前端审美开发**与**方案制定（Tier 1，推理档给 `high`）**；由它实现的代码做异构独立验收时，仍按「不同家族」原则换选其他家族模型。

`0.4.1-alpha.1` 起模型目录随 pi-ai 1.12 有调整（部分模型 id 被移除、部分容量下调），实际可选项一律以 `list_subagent_models()` 实返清单为准；升级宿主后先核对默认模型与清单。后续模型换代或主力版本调整时，直接更新 `references/model-roster.json` 即可。

| 成员角色 | 怎么挑 | 缺档回退 |
|---|---|---|
| 规划者 / 架构师（拆主目标、定契约、根因诊断） | Tier 1 旗舰（含 MiniMax M4），推理档给 `high` 或 `max` | 继承 Lead 同款 + 拉高推理档 |
| 审美 / UI 设计者（视觉层级、版式、交互走查） | Tier 1 审美旗舰（优先 Claude Opus / Gemini Carbon·Neon / MiniMax M4），推理档 `high` | 继承 Lead 同款 |
| 执行者 / 实现者（按契约改代码、带绿自验） | Tier 2 主力执行档（DeepSeek `4.1flash` / Gemini `h*` 或 `flash` / Sonnet / MiniMax M4），推理档 `medium` 或 `high` | 继承 Lead 同款，或 Tier 1 降一档推理档提速 |
| 独立验收者（一次扫全、核 diff、交叉核对） | 优先选与实现者**不同家族的异构** Tier 2（审美/架构终审可用 Tier 1） | 不同独立成员且不低于实现者档位 |
| 探路 / 查证 / 汇总（只读检索、读日志、写 `team-digest`） | Tier 3 极速便宜档，推理档给 `low` | 回退 Tier 2 或 Lead 降推理档 |

`provider` 与 `model` 成对传入；`reasoning_effort` 在二者均传的前提下使用。三项均逐字复制 `list_subagent_models` 返回原文，大小写与分隔符保持一致。遇到清单里未命中任何已知关键词的自定义渠道名时不瞎猜，先核对描述与推理档支持，仍难判定则保守按 Lead 同级处理或仅派只读查证。

**停滞升级联动与破局回落（见 `references/long-horizon.md`）**：长程任务连续 2 轮主目标判据无增长时，优先调 `list_subagent_models` 从清单中切比现用执行成员更强的模型（如 Opus 等旗舰推理模型或更高推理档）`fresh` 接手卡点跑 1 轮；切强模型前先看实返清单与 `defaultModel`/`allowParentModel`，不要假定父模型在清单内。卡点打通（`N` 增长）后，后续常规实现回落至 Tier 2 执行档；清单仅一条、已是最高档，或切换后仍无增长，则停下请示用户。

先查清单再传参，避免触发预检拒绝导致该次派活浪费（工具启动前会向 LLM 运行时预检 `provider` 和 `model`）。清单无 `list_subagent_models` 工具时，不传任何模型参数。
