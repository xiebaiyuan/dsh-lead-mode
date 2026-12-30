/**
 * dsh-lead-mode host half.
 *
 * Responsibilities:
 * 1. Register every bundled runtime skill (`skills/<name>/SKILL.md`,
 *    discovered at apply time) globally for all presets.
 * 2. Register the `/lead-mode` dependency self-check and `/decide` inbox commands.
 * 3. Automatically enable official Agent Teams (`ctx.agentTeams.setEnabled`)
 *    when a root session starts or switches into `lead-ptc` or `lead-cordis`.
 * 4. Register the scoped `lead-mode:role` system-prompt section (`order: 610`)
 *    and `lead-mode:decisions` prompt context (`order: 90`).
 * 5. Install the Lead root tool-level write guard (`tools.guard`), attach the
 *    member lifecycle manager, and mount the 7 scoped Lead root tools onto each
 *    Lead root session's `agent.ctx.tools`.
 * 6. Warn at startup when required host services are absent.
 *
 * The plugin declares no `inject` of its own. Each surface waits for its own
 * service through `ctx.inject()`, so a host missing one service still mounts
 * the others.
 *
 * @module dsh-lead-mode
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createDecisionInbox } from './decisions.js'
import { installLeadWriteGuard } from './guard.js'
import { createLifecycleManager } from './lifecycle.js'
import { createObservabilityTools } from './observability.js'

/** Cordis plugin name. */
export const name = 'lead-mode'

/**
 * Profile package that provides the Team runtime on older hosts (<= 0.2.2-rc.1).
 * Kept for `/lead-mode` diagnostics when a user invokes it on an unexpected host.
 */
const TEAM_PROFILE_PACKAGE = '@deepseek-ai/dsh-experimental-agent-team-profile@0.2.2-rc.1'

/** Install command for the old-generation host; shown only where it applies. */
const ENABLE_COMMAND = `dsh plugin --profile <你的 profile 名> add ${TEAM_PROFILE_PACKAGE}`

/** Why the version pin matters, repeated wherever the command appears. */
const VERSION_NOTE = '不带版本号会装到 0.1.5-alpha.2，和 0.2.2 宿主对不上。版本号要跟 `dsh --version` 的输出一致。'

/** Where the new-generation Team runtime is turned on manually if disabled. */
const SESSION_SWITCH_HINT = 'Team 开关是会话级的：模型与推理等级菜单里打开「开启智能体团队协作」（旧宿主叫「使用智能体团队」）。'

/** Labels the old-host-only branch, so nobody installs a retired package on a new host. */
const OLD_HOST_NOTE = '老宿主（≤ 0.2.2-rc.1，菜单里没有这个开关）才需要装官方 profile 包：'

/** Directory holding one subdirectory per bundled skill; the directory name is the skill name. */
const SKILLS_DIR = new URL('../skills/', import.meta.url)

/** Command name shared by the registration and the naming manifest. */
const COMMAND_NAME = 'lead-mode'

/**
 * Presets declared in `cordis.patch.yml`, in the order the report prints them.
 */
export const PRESET_IDS = ['lead-ptc', 'lead-cordis']

/**
 * Standing Lead-role instruction injected via `systemPrompt.section` (`order: 610`)
 * only for root agents running under `lead-ptc` or `lead-cordis`. Kept under
 * 480 characters to minimize per-turn context overhead.
 */
export const LEAD_ROLE_SECTION = [
  '你是 Lead：只做决策、帮用户完善需求定方案、拆活派活，不自己写代码；除需求方案讨论与极简单提问外，其余查仓执行一律派成员（拿不准就派），验收分级。先保主目标，枝节记遗留；判据要具体，退回不自己补位。简单操作不确认，复杂歧义/需用户认知/高风险再问；每节点先陈述决策与动作。',
  '派活前读 `lead-mode` skill：Agent Teams 两代、挑模型、任务板、写作用域、并行、验收、自规划与闭环、长程止损。',
  '`list_subagent_models` 选 provider/model 成对，禁编造 id；单条跟父模型。',
  '派完活即结束回合，完成自动发消息唤醒：不 `wait_agent`、不刷状态轮询；催人用 `send_message`，可并行一次派完。',
  '开局查 Team：PTC 查 SDK 块 `team_task_*`，其余看工具清单；缺则停手不代劳，让用户敲 `/lead-mode`。',
  '派活要求成员第一步建 `.scratch/<effort>/worklog-<mate>.md`，收尾补完。',
].join('\n\n')

/**
 * Compact teammate closing contract injected only for descendants that fall into
 * a Lead preset scope (for example via `subagent_fork`).
 */
export const TEAMMATE_CLOSING_SECTION = [
  '你是 Lead 派出的执行成员（不是 Lead，可直接查证、改代码与跑测试）；直接动手完成任务即可，不用再把活派给其他人。',
  '开工第一步先建 `.scratch/<effort>/worklog-<mate>.md`；收尾注明状态（DONE / DONE_WITH_CONCERNS / BLOCKED / NEEDS_CONTEXT）并写四块：结论 / 文件清单 / 验收输出 / 偏离规格的地方。',
].join('\n')

/**
 * Read one bundled skill and split off its YAML frontmatter.
 *
 * @param skillsRoot - absolute path of the `skills/` directory.
 * @param dirName - the skill directory name, which is also the expected skill name.
 * @param warn - receives one Chinese diagnostic per skipped skill.
 * @returns the registry payload, or `undefined` when this skill was skipped.
 */
function readBundledSkill(skillsRoot, dirName, warn) {
  const directory = join(skillsRoot, dirName)
  const path = join(directory, 'SKILL.md')
  let raw
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    warn(`[lead-mode] 读不到 ${path}，${dirName} 这个 skill 跳过：${String(error)}`)
    return undefined
  }
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
  if (match === null) {
    warn(`[lead-mode] ${path} 没有 YAML frontmatter，${dirName} 这个 skill 跳过`)
    return undefined
  }
  const declared = /^name:\s*(.+)$/m.exec(match[1])?.[1]?.trim()
  if (declared !== dirName) {
    warn(`[lead-mode] ${path} 的 frontmatter name 是「${declared ?? '缺'}」，与目录名「${dirName}」不一致，跳过这一个`)
    return undefined
  }
  const description = /^description:\s*(.+)$/m.exec(match[1])?.[1]?.trim()
  if (description === undefined) {
    warn(`[lead-mode] ${path} 的 frontmatter 没有 description，${dirName} 这个 skill 跳过`)
    return undefined
  }
  const content = raw.slice(match[0].length).trim()
  if (content.length === 0) {
    warn(`[lead-mode] ${path} 正文是空的，${dirName} 这个 skill 跳过`)
    return undefined
  }
  return {
    name: declared,
    description,
    content,
    source: `dsh-lead-mode/skills/${declared}/SKILL.md`,
    path,
    resourceBase: { kind: 'directory', path: directory },
    invocation: { modelInvocable: true, userInvocable: true },
  }
}

/**
 * Scan `skillsRoot` and register every valid bundled skill.
 *
 * @param skillsRoot - absolute path of the `skills/` directory.
 * @param registry - the `skills` service (`register(definition)`).
 * @param warn - receives one Chinese diagnostic per skipped skill.
 * @returns the names that were registered, in registration order.
 */
export function syncBundledSkills(skillsRoot, registry, warn) {
  let entries
  try {
    entries = readdirSync(skillsRoot, { withFileTypes: true })
  } catch (error) {
    warn(`[lead-mode] 扫描 ${skillsRoot} 失败，本插件的 skill 都没注册：${String(error)}`)
    return []
  }
  const dirNames = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  const registered = []
  for (const dirName of dirNames) {
    const skill = readBundledSkill(skillsRoot, dirName, warn)
    if (skill === undefined) continue
    try {
      registry.register(skill)
    } catch (error) {
      warn(`[lead-mode] 注册 skill ${skill.name} 失败：${String(error)}`)
      continue
    }
    registered.push(skill.name)
  }
  return registered
}

/**
 * Resolve the active preset id for an Agent, checking the mounted composition
 * first and falling back to the session projection.
 *
 * @param presets - the `agentPresets` service.
 * @param agent - live Agent instance.
 * @returns preset id or `undefined`.
 */
function presetIdOf(presets, agent) {
  if (presets === undefined || agent === undefined) return undefined
  const composed = agent.ctx === undefined ? undefined : presets.composedPreset?.(agent.ctx)
  if (typeof composed === 'string') return composed
  const selected = agent.session === undefined ? undefined : presets.presetForSession?.(agent.session)
  return typeof selected === 'string' ? selected : undefined
}

/**
 * Determine whether an Agent is a descendant subagent rather than a root Agent.
 * Falls back conservatively to `true` when lineage lookup throws so a descendant
 * never accidentally receives root-only "do not edit files" instructions.
 *
 * @param ctx - plugin context.
 * @param agent - live Agent instance.
 * @returns `true` for subagent descendants, `false` for root agents.
 */
function isSubagentAgent(ctx, agent) {
  if (agent?.session?.header?.origin === 'subagent') return true
  const subagents = ctx.get('subagents')
  if (typeof subagents?.namesOf !== 'function') return false
  try {
    return subagents.namesOf(agent)?.parent !== undefined
  } catch {
    return true
  }
}

/**
 * Determine whether `agent` is a root Agent running under a Lead preset
 * (`lead-ptc` or `lead-cordis`).
 *
 * @param ctx - plugin context.
 * @param agent - candidate Agent instance.
 * @param presetOverride - optional preset id from `agent-preset/selected`.
 * @returns `true` only for Lead root sessions.
 */
function isLeadRootAgent(ctx, agent, presetOverride) {
  if (agent === undefined || agent === null) return false
  const presetId = presetOverride ?? presetIdOf(ctx.get('agentPresets'), agent)
  if (!PRESET_IDS.includes(presetId)) return false
  return !isSubagentAgent(ctx, agent)
}

/**
 * Enable official Agent Teams automatically for a root session running under
 * one of the Lead presets.
 *
 * @param teamCtx - context holding `agentTeams`.
 * @param agent - live root Agent.
 * @param presetId - active preset id.
 * @param signal - optional cancellation signal.
 * @param warn - logger warning sink.
 */
async function ensureTeamEnabledForLead(teamCtx, agent, presetId, signal, warn) {
  if (agent === undefined || !PRESET_IDS.includes(presetId)) return
  if (isSubagentAgent(teamCtx, agent)) return
  const { agentTeams } = teamCtx
  if (typeof agentTeams?.setEnabled !== 'function') return
  try {
    if (typeof agentTeams.isEnabled === 'function' && agentTeams.isEnabled(agent) === true) return
    await agentTeams.setEnabled(agent, true, signal)
  } catch (error) {
    warn(`[lead-mode] 自动开启 Team 模式失败：${String(error)}`)
  }
}

/**
 * Report whether the Team runtime is mounted, and which generation it is.
 *
 * @param ctx - a context that can resolve host services.
 * @returns the mount state, the generation, and (old only) the member cap.
 */
function teamRuntimeState(ctx) {
  const agentTeams = ctx.get('agentTeams')
  if (agentTeams === undefined) return { mounted: false, generation: 'none' }
  if (typeof agentTeams.spawnTeammate === 'function') {
    return { mounted: true, generation: 'legacy', maxMembers: agentTeams.config?.maxMembers }
  }
  return { mounted: true, generation: 'subagent' }
}

/** Longest character count of a `broken` diagnostic line shown by `/lead-mode`. */
const BROKEN_SUMMARY_LIMIT = 160

/**
 * Report which of the declared presets reached the preset registry.
 *
 * A row can be declared yet unusable: the preset registry's `AgentPreset`
 * (`list()` result) carries an optional `broken` diagnostic string when the
 * declaration failed to activate. Such a row is reported as `broken` rather
 * than `present`, so `/lead-mode` never counts it as ready. Older registries
 * without a `broken` field behave exactly as before.
 *
 * @param ctx - a context that can resolve host services.
 * @returns one `{ id, state, reason? }` entry per declared preset.
 */
async function presetState(ctx) {
  const registry = ctx.get('agentPresets')
  if (registry === undefined) {
    return PRESET_IDS.map((id) => ({ id, state: 'unknown' }))
  }
  const presets = await registry.list()
  return PRESET_IDS.map((id) => {
    const row = presets.find((candidate) => candidate.id === id)
    if (row === undefined) return { id, state: 'missing' }
    const reason = brokenSummaryOf(row.broken)
    if (reason !== undefined) return { id, state: 'broken', reason }
    return { id, state: 'present' }
  })
}

/**
 * Condense the host's `broken` diagnostic into one bounded line.
 *
 * `AgentPreset.broken` is the host's failure text and may span several lines
 * (mount audit rows or an activation error message). The report keeps the first
 * non-empty line and caps it so one broken preset cannot flood command output.
 *
 * @param broken - the optional `broken` field of a registry list row.
 * @returns the summary line, or `undefined` when the row is healthy.
 */
function brokenSummaryOf(broken) {
  if (typeof broken !== 'string') return undefined
  const firstLine = broken
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0)
  if (firstLine === undefined) return undefined
  return firstLine.length > BROKEN_SUMMARY_LIMIT
    ? `${firstLine.slice(0, BROKEN_SUMMARY_LIMIT)}…`
    : firstLine
}

/**
 * Render one preset's state as the sentence the command output uses.
 *
 * @param state - a state field returned by `presetState`.
 * @param id - the preset id, named in the failure so the broken row is obvious.
 * @param reason - the bounded `broken` diagnostic, when the row failed to activate.
 * @returns one Chinese sentence.
 */
function describePreset(state, id, reason) {
  if (state === 'present') return '已注册'
  if (state === 'missing') return `未注册（cordis.patch.yml 里的 ${id} 预置行没有生效）`
  if (state === 'broken') return `加载失败（${reason ?? '宿主未给出原因'}）`
  return '查不到（agentPresets 服务不在）'
}

/**
 * Build the `/lead-mode` report.
 *
 * @param ctx - a context that can resolve host services.
 * @returns a command result reporting dependency state and the next step.
 */
async function report(ctx) {
  const team = teamRuntimeState(ctx)
  const presets = await presetState(ctx)
  const lines = []

  if (team.generation === 'legacy') {
    const cap = team.maxMembers === undefined ? '' : `（maxMembers ${team.maxMembers}）`
    lines.push(`Team 运行时：已挂载${cap}`)
  } else if (team.generation === 'subagent') {
    lines.push('Team 运行时：已挂载（新一代，teammate 走 subagent）')
  } else {
    lines.push('Team 运行时：未挂载')
  }
  for (const entry of presets) {
    lines.push(`${entry.id} 预置：${describePreset(entry.state, entry.id, entry.reason)}`)
  }
  const allPresets = presets.every((entry) => entry.state === 'present')

  if (team.mounted && allPresets) {
    lines.push('')
    lines.push(`依赖齐了。切到 ${PRESET_IDS.join(' 或 ')} 就能派活。`)
    if (team.generation === 'subagent') {
      lines.push(`切到 ${PRESET_IDS.join(' 或 ')} 会自动开启官方 Team，成员自动使用对应官方预置；不切预置也可直接 /skill lead-mode。`)
      lines.push(SESSION_SWITCH_HINT)
    }
    return { kind: 'success', text: lines.join('\n') }
  }

  lines.push('')
  if (team.generation === 'subagent') {
    lines.push(`Team 运行时在（新一代）。${SESSION_SWITCH_HINT}`)
  } else if (!team.mounted) {
    lines.push(`Team 运行时不在。新宿主（Team 随 base 下发、teammate 走 subagent）不要装 profile 包。${SESSION_SWITCH_HINT}`)
    lines.push('')
    lines.push(OLD_HOST_NOTE)
    lines.push('')
    lines.push(`    ${ENABLE_COMMAND}`)
    lines.push('')
    lines.push(`${VERSION_NOTE}装完重启 dsh。`)
  }
  const missing = presets.filter((entry) => entry.state === 'missing')
  if (missing.length > 0) {
    const names = missing.map((entry) => entry.id).join('、')
    lines.push(`${names} 预置行没生效。检查 dsh 是否把这个包加进了 profile 的 bundle 列表。`)
  }
  const broken = presets.filter((entry) => entry.state === 'broken')
  if (broken.length > 0) {
    const names = broken.map((entry) => entry.id).join('、')
    lines.push(`${names} 预置加载失败，不能选它；按上面的原因修好预置行或宿主依赖后重启 dsh。`)
  }
  return { kind: 'error', text: lines.join('\n') }
}

/**
 * Register the skills, `/lead-mode` and `/decide` commands, automatic Team
 * enablement for Lead presets, the scoped `lead-mode:role` prompt section and
 * `lead-mode:decisions` context, the Lead root write guard, lifecycle hooks,
 * scoped Lead root tools, and startup checks.
 *
 * @param ctx - the plugin context.
 */
export function apply(ctx) {
  const warn = (message) => ctx.logger.warn(message)
  const isLeadRoot = (agent) => isLeadRootAgent(ctx, agent)
  const mountedLeadToolAgents = new WeakSet()

  installLeadWriteGuard(ctx, { isLeadRoot, warn })

  const lifecycle = createLifecycleManager(ctx, { warn })
  lifecycle.attach()

  const decisions = createDecisionInbox(ctx, { isLeadRoot, warn })

  function mountLeadRootTools(rootAgent, presetOverride) {
    if (!isLeadRootAgent(ctx, rootAgent, presetOverride)) return
    if (mountedLeadToolAgents.has(rootAgent)) return
    const scopedTools = rootAgent.ctx?.get?.('tools') ?? rootAgent.ctx?.tools
    if (typeof scopedTools?.register !== 'function') return

    mountedLeadToolAgents.add(rootAgent)
    const leadTools = [
      ...createObservabilityTools(ctx, rootAgent, { warn }),
      ...lifecycle.createTools(rootAgent),
      ...decisions.createTools(rootAgent),
    ]
    for (const tool of leadTools) {
      try {
        scopedTools.register(tool)
      } catch (error) {
        warn(`[lead-mode] 注册 Lead 工具 ${tool?.name ?? '<unknown>'} 失败：${String(error)}`)
      }
    }
  }

  ctx.inject(['skills'], (skillsCtx) => {
    syncBundledSkills(fileURLToPath(SKILLS_DIR), skillsCtx.skills, warn)
  })

  ctx.inject(['commands'], (commandsCtx) => {
    commandsCtx.commands.register({
      name: COMMAND_NAME,
      description: '检查 Lead 模式依赖是否就绪',
      handler: () => report(commandsCtx),
    })
    commandsCtx.commands.register(decisions.commandDefinition)
  })

  ctx.inject(['agentPresets'], (presetCtx) => {
    if (typeof presetCtx.on !== 'function') return
    presetCtx.on('agent/created', ({ agent } = {}) => {
      mountLeadRootTools(agent)
    })
    presetCtx.on('agent-preset/selected', (sessionId, agentPreset) => {
      if (!PRESET_IDS.includes(agentPreset)) return
      const agent = presetCtx.get('agents')?.get?.(sessionId)
      if (agent === undefined) return
      mountLeadRootTools(agent, agentPreset)
    })
  })

  ctx.inject(['agents', 'agentPresets'], (agentsCtx) => {
    if (typeof agentsCtx.agents?.list !== 'function') return
    let existing = []
    try {
      const listed = agentsCtx.agents.list()
      if (Array.isArray(listed)) existing = listed
    } catch {
      existing = []
    }
    for (const agent of existing) {
      mountLeadRootTools(agent)
    }
  })

  ctx.inject(['agentTeams', 'agentPresets'], (teamCtx) => {
    if (typeof teamCtx.agentTeams.setEnabled !== 'function') return
    if (typeof teamCtx.on !== 'function') return
    teamCtx.on('agent/created', async ({ agent, source, signal }) => {
      if (source !== 'startup') return
      const presetId = presetIdOf(teamCtx.agentPresets, agent)
      await ensureTeamEnabledForLead(teamCtx, agent, presetId, signal, warn)
    })
    teamCtx.on('agent-preset/selected', async (sessionId, agentPreset) => {
      if (!PRESET_IDS.includes(agentPreset)) return
      const agent = teamCtx.get('agents')?.get?.(sessionId)
      if (agent === undefined) return
      await ensureTeamEnabledForLead(teamCtx, agent, agentPreset, undefined, warn)
    })
  })

  ctx.inject(['systemPrompt', 'agentPresets'], (promptCtx) => {
    if (typeof promptCtx.systemPrompt.section === 'function') {
      const baseOrder = typeof promptCtx.systemPrompt.getSectionOrder === 'function'
        ? promptCtx.systemPrompt.getSectionOrder('TEAM_POLICY')
        : 600
      promptCtx.systemPrompt.section({
        name: 'lead-mode:role',
        order: baseOrder + 10,
        retirement: 'Lead mode guidance is no longer active in this session.',
        text: ({ agent } = {}) => {
          if (agent === undefined) return ''
          const presetId = presetIdOf(promptCtx.agentPresets, agent)
          if (!PRESET_IDS.includes(presetId)) return ''
          return isSubagentAgent(promptCtx, agent) ? TEAMMATE_CLOSING_SECTION : LEAD_ROLE_SECTION
        },
      })
    }
    if (typeof promptCtx.systemPrompt.context === 'function') {
      promptCtx.systemPrompt.context(decisions.promptContextDefinition)
    }
  })

  if (ctx.get('skills') === undefined) {
    warn('[lead-mode] skills 服务不在，本插件的 skill 暂时都没注册。它会等 dsh-skill 挂载后再注册；一直不出现就检查 dsh-skill 是否装好。')
  }
  if (ctx.get('commands') === undefined) {
    warn('[lead-mode] commands 服务不在，/lead-mode 命令暂时没注册。它会等 dsh-commands 挂载后再注册。')
  }
  if (ctx.get('agentTeams') === undefined) {
    warn(`[lead-mode] 没检测到 Team 运行时（agentTeams 服务）。Lead 模式能切，但派不了活。新宿主（Team 随 base 下发、teammate 走 subagent）不要装 profile 包；${SESSION_SWITCH_HINT}${OLD_HOST_NOTE}${ENABLE_COMMAND}。${VERSION_NOTE}`)
  }
}
