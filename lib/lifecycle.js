/**
 * Lead member lifecycle control tools: `lead_compact` and `lead_switch_model`.
 *
 * - `lead_compact`: compacts an idle subtree member via `target.ctx.get('compaction').compactNow`
 *   with automatic fallback to `commands.find(target, 'compact')` + `commands.execute(target, '/compact', [], signal)`
 *   when preset isolation hides `compaction`. Running or offline members are queued in `pendingCompactions`
 *   and compacted asynchronously on `agent/status === 'idle'` or non-blocking `agent/created` -> `whenIdle()`.
 * - `lead_switch_model`: checks `agents.turnBoundaryOf(target.session)` before calling `target.model.select`.
 *   Mid-turn requests (`openTurnStartSeq !== null && lastStepStartSeq > openTurnStartSeq`) are held in
 *   `pendingRoutes` and applied at the next turn boundary (`agent/inbox/claimed` or `agent/status === 'idle'`)
 *   to avoid cross-model `reasoning_content` replay failures.
 *
 * Zero third-party dependencies; compatible with DSH 0.2.2-rc.5 and 0.2.3-alpha.3/4.
 *
 * @module dsh-lead-mode/lifecycle
 */
import { resolveDescendantTarget } from './observability.js'

/** Shared string output contract accepted by DSH `assertToolDefinition` (0.2.3+) and 0.2.2-rc.5. */
const STRING_TOOL_OUTPUT = Object.freeze({
  schema: Object.freeze({ type: 'string' }),
  render(_args, value) {
    return [{ type: 'text', text: typeof value === 'string' ? value : String(value ?? '') }]
  },
})

/**
 * Determine whether a live agent is currently mid-turn (an open turn already started a step).
 *
 * @param {any} ctx
 * @param {any} target
 * @returns {boolean}
 */
function isAgentMidTurn(ctx, target) {
  const agents = ctx?.get?.('agents')
  if (typeof agents?.turnBoundaryOf !== 'function' || !target?.session) {
    return false
  }
  try {
    const boundary = agents.turnBoundaryOf(target.session)
    if (!boundary || typeof boundary !== 'object') return false
    const openTurnStartSeq = boundary.openTurnStartSeq
    const lastStepStartSeq = boundary.lastStepStartSeq
    return (
      openTurnStartSeq !== null &&
      openTurnStartSeq !== undefined &&
      typeof openTurnStartSeq === 'number' &&
      typeof lastStepStartSeq === 'number' &&
      lastStepStartSeq > openTurnStartSeq
    )
  } catch {
    return false
  }
}

/**
 * Strip internal bookkeeping fields from a stored route entry to produce a clean `ModelSelection`.
 *
 * @param {{ provider: string, model: string, reasoningEffort?: string }} route
 * @returns {{ provider: string, model: string, reasoningEffort?: string }}
 */
function toModelSelection(route) {
  const selection = {
    provider: route.provider,
    model: route.model,
  }
  if (typeof route.reasoningEffort === 'string' && route.reasoningEffort.length > 0) {
    selection.reasoningEffort = route.reasoningEffort
  }
  return selection
}

/**
 * Create the Lead lifecycle manager controlling member compaction and model routing.
 *
 * @param {any} ctx - plugin context.
 * @param {{ warn?: (msg: string) => void }} [options]
 * @returns {{
 *   createTools: (rootAgent: any) => [Record<string, unknown>, Record<string, unknown>],
 *   attach: () => () => void,
 *   getPendingState: () => { compactions: Record<string, { requestedAt: number, reason: string }>, routes: Record<string, { provider: string, model: string, reasoningEffort?: string, requestedAt: number }> },
 * }}
 */
export function createLifecycleManager(ctx, { warn } = {}) {
  const reportWarn = typeof warn === 'function' ? warn : () => {}

  /** @type {Map<string, { requestedAt: number, reason: string }>} */
  const pendingCompactions = new Map()

  /** @type {Map<string, { provider: string, model: string, reasoningEffort?: string, requestedAt: number }>} */
  const pendingRoutes = new Map()

  /** @type {Array<() => void>} */
  let disposers = []
  let attached = false

  /**
   * Execute compaction against an idle live agent, preferring `target.ctx.get('compaction').compactNow`
   * and falling back to `/compact` via `ctx.get('commands')` when preset isolation hides `compaction`.
   *
   * @param {any} target
   * @param {AbortSignal | undefined} [signal]
   * @returns {Promise<{ ok: boolean, method: string, detail: string }>}
   */
  async function runCompactionNow(target, signal) {
    const effectiveSignal = signal ?? new AbortController().signal

    // 1. Primary path: agent-scoped `compaction.compactNow(target, signal)`
    const targetCompaction = typeof target?.ctx?.get === 'function' ? target.ctx.get('compaction') : undefined
    if (typeof targetCompaction?.compactNow === 'function') {
      const result = await targetCompaction.compactNow(target, effectiveSignal)
      if (result === null) {
        return { ok: true, method: 'compaction.compactNow', detail: '当前历史无需压缩（无可压缩区间）。' }
      }
      return { ok: true, method: 'compaction.compactNow', detail: '已完成上下文压缩。' }
    }

    // 2. Fallback path for isolated presets: `/compact` command
    const commands = ctx?.get?.('commands')
    if (typeof commands?.find === 'function' && typeof commands?.execute === 'function') {
      const compactCmd = commands.find(target, 'compact')
      if (compactCmd !== undefined) {
        const execResult = await commands.execute(target, '/compact', [], effectiveSignal)
        const outcome = execResult?.result
        if (outcome?.kind === 'error') {
          return {
            ok: false,
            method: 'commands:/compact',
            detail: outcome.text ?? '/compact 命令返回错误。',
          }
        }
        return {
          ok: true,
          method: 'commands:/compact',
          detail: outcome?.text ?? '已通过 /compact 命令完成压缩。',
        }
      }
    }

    return {
      ok: false,
      method: 'unavailable',
      detail: '目标成员上下文未提供 compaction.compactNow，且未找到可用的 /compact 命令。',
    }
  }

  /**
   * Apply a held route selection to a live agent.
   *
   * @param {any} agent
   * @param {{ provider: string, model: string, reasoningEffort?: string }} route
   * @returns {boolean}
   */
  function applyRoute(agent, route) {
    if (typeof agent?.model?.select !== 'function') {
      reportWarn(`[lead-mode] 成员 ${agent?.id ?? '<unknown>'} 缺少 model.select，无法应用延迟模型切换。`)
      return false
    }
    try {
      agent.model.select(toModelSelection(route))
      return true
    } catch (error) {
      reportWarn(`[lead-mode] 为成员 ${agent?.id ?? '<unknown>'} 应用延迟模型切换失败：${String(error)}`)
      return false
    }
  }

  /**
   * Trigger a deferred compaction once `agent` is idle. Never called synchronously inside `agent/created`.
   *
   * @param {any} agent
   * @param {{ requestedAt: number, reason: string }} entry
   */
  async function flushDeferredCompaction(agent, entry) {
    if (!agent?.id) return
    if (agent.status !== undefined && agent.status !== 'idle') {
      // Re-queue if another turn already started before our microtask ran.
      if (!pendingCompactions.has(agent.id)) {
        pendingCompactions.set(agent.id, entry)
      }
      return
    }
    try {
      const outcome = await runCompactionNow(agent, undefined)
      if (!outcome.ok) {
        reportWarn(`[lead-mode] 延迟压缩成员 ${agent.id} 未成功（${outcome.method}）：${outcome.detail}`)
      }
    } catch (error) {
      reportWarn(`[lead-mode] 延迟压缩成员 ${agent.id} 异常：${String(error)}`)
    }
  }

  /**
   * Subscribe to `agent/status`, `agent/inbox/claimed`, and `agent/created`
   * to drain deferred compactions and held model routes at safe boundaries.
   *
   * @returns {() => void} disposer that detaches all listeners.
   */
  function attach() {
    if (attached) {
      return detach
    }
    if (typeof ctx?.on !== 'function') {
      reportWarn('[lead-mode] ctx.on 不可用，生命周期延迟队列监听未挂载。')
      return () => {}
    }

    attached = true
    disposers = []

    const offStatus = ctx.on('agent/status', ({ agent, status } = {}) => {
      if (status !== 'idle' || !agent?.id) return

      const route = pendingRoutes.get(agent.id)
      if (route !== undefined) {
        pendingRoutes.delete(agent.id)
        applyRoute(agent, route)
      }

      const pendingCompaction = pendingCompactions.get(agent.id)
      if (pendingCompaction !== undefined) {
        pendingCompactions.delete(agent.id)
        Promise.resolve()
          .then(() => flushDeferredCompaction(agent, pendingCompaction))
          .catch((error) => {
            reportWarn(`[lead-mode] 触发成员 ${agent.id} 空闲压缩失败：${String(error)}`)
          })
      }
    })
    if (typeof offStatus === 'function') disposers.push(offStatus)

    const offClaimed = ctx.on('agent/inbox/claimed', ({ agent } = {}) => {
      if (!agent?.id) return
      const route = pendingRoutes.get(agent.id)
      if (route !== undefined) {
        pendingRoutes.delete(agent.id)
        applyRoute(agent, route)
      }
    })
    if (typeof offClaimed === 'function') disposers.push(offClaimed)

    // IMPORTANT: `agent/created` MUST return synchronously and NEVER await `agent.whenIdle()`
    // inside the listener, otherwise DSH agent creation deadlocks waiting for listeners to settle.
    const offCreated = ctx.on('agent/created', ({ agent } = {}) => {
      if (!agent?.id) return undefined

      const route = pendingRoutes.get(agent.id)
      if (route !== undefined && !isAgentMidTurn(ctx, agent)) {
        pendingRoutes.delete(agent.id)
        applyRoute(agent, route)
      }

      const pendingCompaction = pendingCompactions.get(agent.id)
      if (pendingCompaction !== undefined) {
        pendingCompactions.delete(agent.id)
        Promise.resolve()
          .then(() => (typeof agent.whenIdle === 'function' ? agent.whenIdle() : undefined))
          .then(() => flushDeferredCompaction(agent, pendingCompaction))
          .catch((error) => {
            reportWarn(`[lead-mode] 成员 ${agent.id} 恢复后延迟压缩失败：${String(error)}`)
          })
      }

      return undefined
    })
    if (typeof offCreated === 'function') disposers.push(offCreated)

    return detach
  }

  function detach() {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        // ignore listener cleanup failures
      }
    }
    disposers = []
    attached = false
  }

  /**
   * Return a detached snapshot of queued compactions and held model routes.
   */
  function getPendingState() {
    const compactions = {}
    for (const [id, entry] of pendingCompactions.entries()) {
      compactions[id] = { ...entry }
    }
    const routes = {}
    for (const [id, entry] of pendingRoutes.entries()) {
      routes[id] = { ...entry }
    }
    return { compactions, routes }
  }

  /**
   * Create the scoped lifecycle tools (`lead_compact` and `lead_switch_model`)
   * bound to a Lead root session.
   *
   * @param {any} rootAgent
   * @returns {[Record<string, unknown>, Record<string, unknown>]}
   */
  function createTools(rootAgent) {
    const leadCompactTool = {
      name: 'lead_compact',
      description:
        '触发当前 Lead 子树内某个成员的上下文压缩。成员空闲时立即压缩（优先 compaction.compactNow，隔离预置自动回退 /compact）；运行中或离线成员将排入空闲边界延迟队列。',
      parameters: {
        type: 'object',
        properties: {
          agent: {
            type: 'string',
            description: '目标成员名称、相对路径或 sessionId（必须属于当前 Lead 子树）。',
          },
          reason: {
            type: 'string',
            description: '可选：压缩原因备注。',
          },
        },
        required: ['agent'],
        additionalProperties: false,
      },
      output: STRING_TOOL_OUTPUT,
      async execute(args, context) {
        try {
          const activeRoot = context?.agent ?? rootAgent
          const signal = context?.signal
          const input = args && typeof args === 'object' ? args : {}
          const resolved = await resolveDescendantTarget(ctx, activeRoot, input.agent, signal)
          if (!resolved.ok) {
            return resolved.error
          }

          const targetId = resolved.sessionId
          const label = resolved.entry?.path ?? resolved.entry?.name ?? targetId
          const target = ctx?.get?.('agents')?.get?.(targetId)
          const reason =
            typeof input.reason === 'string' && input.reason.trim().length > 0
              ? input.reason.trim()
              : 'requested by lead'

          if (target !== undefined && target.status === 'idle') {
            pendingCompactions.delete(targetId)
            const outcome = await runCompactionNow(target, signal)
            if (outcome.ok) {
              return `成员 ${label}（${targetId}）压缩完成（方式：${outcome.method}）：${outcome.detail}`
            }
            return `成员 ${label}（${targetId}）压缩失败（方式：${outcome.method}）：${outcome.detail}`
          }

          pendingCompactions.set(targetId, {
            requestedAt: Date.now(),
            reason,
          })
          const stateText = target === undefined ? '离线未加载' : `当前状态为 ${target.status}`
          return `成员 ${label}（${targetId}）${stateText}，已排入空闲边界延迟压缩队列，将在其进入 idle 或恢复在线后自动执行。`
        } catch (error) {
          reportWarn(`[lead-mode] lead_compact 执行异常：${String(error)}`)
          return `触发成员压缩失败：${String(error)}`
        }
      },
    }

    const leadSwitchModelTool = {
      name: 'lead_switch_model',
      description:
        '切换当前 Lead 子树内某个成员后续步骤使用的 provider/model（可选 reasoning_effort）。若成员正处于打开回合中途，则暂存到下一回合边界自动生效，防止跨模型重放 reasoning_content 报错。',
      parameters: {
        type: 'object',
        properties: {
          agent: {
            type: 'string',
            description: '目标成员名称、相对路径或 sessionId（必须属于当前 Lead 子树）。',
          },
          provider: {
            type: 'string',
            description: '目标 provider 标识（必须与 list_subagent_models 成对）。',
          },
          model: {
            type: 'string',
            description: '目标 model 标识（必须与 provider 成对）。',
          },
          reasoning_effort: {
            type: 'string',
            description: '可选：推理强度等级（如 low / medium / high）。',
          },
        },
        required: ['agent', 'provider', 'model'],
        additionalProperties: false,
      },
      output: STRING_TOOL_OUTPUT,
      async execute(args, context) {
        try {
          const activeRoot = context?.agent ?? rootAgent
          const signal = context?.signal
          const input = args && typeof args === 'object' ? args : {}
          const provider = typeof input.provider === 'string' ? input.provider.trim() : ''
          const model = typeof input.model === 'string' ? input.model.trim() : ''
          if (provider.length === 0 || model.length === 0) {
            return '参数 provider 与 model 均不能为空。'
          }

          const resolved = await resolveDescendantTarget(ctx, activeRoot, input.agent, signal)
          if (!resolved.ok) {
            return resolved.error
          }

          const targetId = resolved.sessionId
          const label = resolved.entry?.path ?? resolved.entry?.name ?? targetId
          const reasoningEffort =
            typeof input.reasoning_effort === 'string' && input.reasoning_effort.trim().length > 0
              ? input.reasoning_effort.trim()
              : undefined

          const selection = {
            provider,
            model,
            ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
          }
          const routeLabel = `${provider}/${model}${reasoningEffort ? ` (effort=${reasoningEffort})` : ''}`
          const target = ctx?.get?.('agents')?.get?.(targetId)

          if (target === undefined) {
            pendingRoutes.set(targetId, { ...selection, requestedAt: Date.now() })
            return `成员 ${label}（${targetId}）当前离线，已将模型切换 ${routeLabel} 写入待应用队列，将在成员恢复在线（agent/created）后生效。`
          }

          if (isAgentMidTurn(ctx, target)) {
            pendingRoutes.set(targetId, { ...selection, requestedAt: Date.now() })
            return `成员 ${label}（${targetId}）正处于打开回合中途，已暂存模型切换 ${routeLabel}，将在下一回合边界（agent/inbox/claimed 或进入 idle）自动生效，避免跨模型重放 reasoning_content 报错。`
          }

          if (typeof target?.model?.select !== 'function') {
            return `成员 ${label}（${targetId}）未暴露 model.select 接口，无法切换模型。`
          }

          target.model.select(selection)
          pendingRoutes.delete(targetId)
          return `成员 ${label}（${targetId}）当前处于安全边界，已立即将后续步骤模型切换为 ${routeLabel}。`
        } catch (error) {
          reportWarn(`[lead-mode] lead_switch_model 执行异常：${String(error)}`)
          return `切换成员模型失败：${String(error)}`
        }
      },
    }

    return [leadCompactTool, leadSwitchModelTool]
  }

  return {
    createTools,
    attach,
    getPendingState,
  }
}
