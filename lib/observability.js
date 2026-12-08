/**
 * Lead observability & safe job-control tools: `lead_activity` and `lead_job_kill`.
 *
 * - Strictly scoped to the calling Lead root's descendant subtree (cross-tree access is denied).
 * - `lead_activity` reads live members directly from `session.eventAt(seq)` in reverse (zero disk IO,
 *   bounded to 400 raw events) and falls back to bounded tail-window chunk reads via
 *   `ctx.get('sessionPersistence')` for offline/cold members.
 * - `lead_job_kill` verifies job ownership within the Lead subtree via `jobs.get(jobId, ownerSessionId)`
 *   before calling `jobs.kill(jobId, ownerSessionId, reason)`.
 *
 * Zero third-party dependencies; compatible with DSH 0.2.2-rc.5 and 0.2.3-alpha.3/4.
 *
 * @module dsh-lead-mode/observability
 */

const DEFAULT_ACTIVITY_LIMIT = 20
const MAX_ACTIVITY_LIMIT = 50
const DEFAULT_MAX_SCAN = 400
const COLD_CHUNK_SIZE = 128
const MAX_COLD_PROBE_EVENTS = 1600
const MAX_ENTRY_CHARS = 240

/** Shared string output contract accepted by DSH `assertToolDefinition` (0.2.3+) and 0.2.2-rc.5. */
const STRING_TOOL_OUTPUT = Object.freeze({
  schema: Object.freeze({ type: 'string' }),
  render(_args, value) {
    return [{ type: 'text', text: typeof value === 'string' ? value : String(value ?? '') }]
  },
})

/**
 * Resolve session id from an Agent or session-like object.
 *
 * @param {any} agent
 * @returns {string | undefined}
 */
function sessionIdOf(agent) {
  if (typeof agent?.id === 'string' && agent.id.length > 0) return agent.id
  if (typeof agent?.session?.id === 'string' && agent.session.id.length > 0) return agent.session.id
  return undefined
}

/**
 * Truncate arbitrary text to a safe single-line bound to protect Lead context.
 *
 * @param {unknown} value
 * @param {number} [maxLen]
 * @returns {string}
 */
function truncateText(value, maxLen = MAX_ENTRY_CHARS) {
  const raw = typeof value === 'string' ? value : value == null ? '' : String(value)
  const singleLine = raw.replace(/\s+/g, ' ').trim()
  if (singleLine.length <= maxLen) return singleLine
  if (maxLen <= 1) return singleLine.slice(0, maxLen)
  return `${singleLine.slice(0, maxLen - 1)}…`
}

/**
 * Extract readable text from DSH `ContentBlock[]` or plain string payloads.
 *
 * @param {unknown} content
 * @returns {string}
 */
function extractContentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block)
    } else if (block && typeof block === 'object') {
      if (typeof block.text === 'string') {
        parts.push(block.text)
      } else if (block.type === 'tool_use' && typeof block.name === 'string') {
        parts.push(`[tool_use:${block.name}]`)
      } else if (typeof block.type === 'string') {
        parts.push(`[${block.type}]`)
      }
    }
  }
  return parts.join(' ')
}

/**
 * Serialize tool arguments safely into a compact preview string.
 *
 * @param {unknown} args
 * @returns {string}
 */
function stringifyArgs(args) {
  if (typeof args === 'string') return args
  if (args == null) return ''
  try {
    return JSON.stringify(args)
  } catch {
    return String(args)
  }
}

/**
 * Normalize a single DSH session event into a structured activity summary,
 * or return `undefined` if the event is outside the tracked activity vocabulary.
 *
 * Tracked event types:
 * `tool/call`, `tool/result`, `tool/ptc-dispatch-start`, `tool/ptc-dispatch`,
 * `job/registered`, `job/settled`, `llm/retry`, `assistant/message`, `turn/end`.
 *
 * @param {any} event
 * @returns {{ seq: number | undefined, time: number | undefined, type: string, isError: boolean, summary: string } | undefined}
 */
function parseActivityEvent(event) {
  if (!event || typeof event !== 'object' || typeof event.type !== 'string') return undefined
  const type = event.type
  const data = event.data && typeof event.data === 'object' ? event.data : {}
  const seq = typeof event.seq === 'number' ? event.seq : undefined
  const time = typeof event.time === 'number' ? event.time : undefined

  let isError = false
  let detail = ''

  switch (type) {
    case 'tool/call': {
      const name = typeof data.name === 'string' ? data.name : 'unknown'
      const argsPreview = truncateText(stringifyArgs(data.arguments), 150)
      detail = argsPreview.length > 0 ? `${name} args=${argsPreview}` : name
      break
    }
    case 'tool/result': {
      const msg = data.message && typeof data.message === 'object' ? data.message : {}
      const errObj = data.error && typeof data.error === 'object' ? data.error : undefined
      isError = Boolean(msg.isError ?? data.isError ?? errObj)
      const errCode = typeof errObj?.code === 'string' ? errObj.code : ''
      const contentText = extractContentText(msg.content ?? data.content)
      const errReason = typeof errObj?.reason === 'string' ? errObj.reason : ''
      const status = isError ? `ERROR${errCode ? `(${errCode})` : ''}` : 'ok'
      const body = truncateText(contentText || errReason, 170)
      detail = body.length > 0 ? `${status} ${body}` : status
      break
    }
    case 'tool/ptc-dispatch-start': {
      const name = typeof data.name === 'string' ? data.name : 'unknown'
      const argsPreview = truncateText(stringifyArgs(data.arguments), 150)
      detail = argsPreview.length > 0 ? `${name} args=${argsPreview}` : name
      break
    }
    case 'tool/ptc-dispatch': {
      const name = typeof data.name === 'string' ? data.name : 'unknown'
      const errObj = data.error && typeof data.error === 'object' ? data.error : undefined
      isError = Boolean(data.isError ?? errObj)
      const errCode = typeof errObj?.code === 'string' ? errObj.code : ''
      const contentText = extractContentText(data.content)
      const errReason = typeof errObj?.reason === 'string' ? errObj.reason : ''
      const status = isError ? `ERROR${errCode ? `(${errCode})` : ''}` : 'ok'
      const body = truncateText(contentText || errReason, 150)
      detail = body.length > 0 ? `${name} ${status} ${body}` : `${name} ${status}`
      break
    }
    case 'job/registered': {
      const jobId = typeof data.jobId === 'string' ? data.jobId : 'unknown'
      const kind = typeof data.kind === 'string' ? data.kind : ''
      const label = truncateText(data.label ?? '', 120)
      detail = `${jobId}${kind ? `(${kind})` : ''}${label ? ` ${label}` : ''}`
      break
    }
    case 'job/settled': {
      const jobId = typeof data.jobId === 'string' ? data.jobId : 'unknown'
      const status = typeof data.status === 'string' ? data.status : 'unknown'
      isError = status === 'failed'
      const extra = truncateText(data.detail ?? '', 130)
      detail = `${jobId} status=${status}${extra ? ` ${extra}` : ''}`
      break
    }
    case 'llm/retry': {
      isError = true
      const provider = typeof data.provider === 'string' ? data.provider : 'unknown'
      const retry = data.retry ?? '?'
      const maxRetries = data.maxRetries ?? '?'
      const delayMs = typeof data.delayMs === 'number' ? `${data.delayMs}ms` : ''
      const failure = data.failure && typeof data.failure === 'object' ? data.failure : {}
      const failureText = truncateText(
        [failure.code, failure.message].filter(Boolean).join(': '),
        120,
      )
      detail = `${provider} #${retry}/${maxRetries}${delayMs ? ` delay=${delayMs}` : ''}${failureText ? ` ${failureText}` : ''}`
      break
    }
    case 'assistant/message': {
      isError = Boolean(data.interrupted)
      const msg = data.message && typeof data.message === 'object' ? data.message : {}
      const text = truncateText(extractContentText(msg.content ?? data.content), 170)
      detail = `${isError ? '[interrupted] ' : ''}${text || '(no text)'}`
      break
    }
    case 'turn/end': {
      const turn = data.turn ?? '?'
      const reasonObj = data.reason && typeof data.reason === 'object' ? data.reason : undefined
      const reasonKind = typeof data.reason === 'string' ? data.reason : (reasonObj?.kind ?? 'unknown')
      isError = reasonKind === 'error' || reasonKind === 'aborted' || reasonKind === 'interrupted'
      const errMsg = reasonObj?.error
        ? truncateText([reasonObj.error.code, reasonObj.error.message].filter(Boolean).join(': '), 120)
        : ''
      detail = `turn=${turn} reason=${reasonKind}${errMsg ? ` ${errMsg}` : ''}`
      break
    }
    default:
      return undefined
  }

  const prefix = seq !== undefined ? `[#${seq}] ${type}` : type
  return {
    seq,
    time,
    type,
    isError,
    summary: truncateText(`${prefix}: ${detail}`, MAX_ENTRY_CHARS),
  }
}

/**
 * Collect all descendant sessions belonging to `rootAgent`'s subtree.
 *
 * Combines durable catalog discovery (`subagents.listDescendants`) with live
 * `agents.list()` lineage checks so both cold and hot descendants are covered.
 *
 * @param {any} ctx - plugin context.
 * @param {any} rootAgent - Lead root Agent instance.
 * @param {AbortSignal | undefined} [signal] - optional cancellation signal.
 * @returns {Promise<Array<{ sessionId: string, name?: string, path?: string, parentId?: string, depth?: number, online: boolean, status?: string }>>}
 */
export async function collectDescendantSessions(ctx, rootAgent, signal) {
  const rootId = sessionIdOf(rootAgent)
  if (!rootId) return []

  const byId = new Map()
  const agents = ctx?.get?.('agents')
  const subagents = ctx?.get?.('subagents')

  // 1. Durable catalog descendants via `subagents.listDescendants`
  if (typeof subagents?.listDescendants === 'function') {
    try {
      const rows = await subagents.listDescendants(rootId, signal)
      if (Array.isArray(rows)) {
        for (const row of rows) {
          if (!row || typeof row !== 'object' || row.kind === 'diagnostic') continue
          const id = row.id ?? row.sessionId ?? row.childSessionId
          if (typeof id !== 'string' || id.length === 0 || id === rootId) continue
          const live = typeof agents?.get === 'function' ? agents.get(id) : undefined
          byId.set(id, {
            sessionId: id,
            name: typeof row.name === 'string' ? row.name : undefined,
            path: typeof row.path === 'string' ? row.path : undefined,
            parentId: typeof row.parentId === 'string' ? row.parentId : undefined,
            depth: typeof row.depth === 'number' ? row.depth : undefined,
            online: live !== undefined,
            status: live?.status ?? (row.activity === 'running' ? 'running' : undefined),
          })
        }
      }
    } catch {
      // Fall through to live agent registry inspection when catalog query is unavailable.
    }
  }

  // 2. Live registry supplement via `agents.list()` parent chain + `subagents.namesOf`
  if (typeof agents?.list === 'function') {
    let liveAgents = []
    try {
      const listed = agents.list()
      if (Array.isArray(listed)) liveAgents = listed
    } catch {
      liveAgents = []
    }

    const liveById = new Map()
    for (const candidate of liveAgents) {
      const id = sessionIdOf(candidate)
      if (id) liveById.set(id, candidate)
    }

    const parentOf = (id) => {
      const known = byId.get(id)
      if (known?.parentId) return known.parentId
      const candidate = liveById.get(id)
      const headerParent = candidate?.session?.header?.parentSession
      if (typeof headerParent === 'string' && headerParent.length > 0) return headerParent
      if (candidate && typeof subagents?.namesOf === 'function') {
        try {
          const names = subagents.namesOf(candidate)
          if (typeof names?.parentSession === 'string') return names.parentSession
          if (typeof names?.parentId === 'string') return names.parentId
        } catch {
          // ignore
        }
      }
      return undefined
    }

    const isUnderRoot = (startId) => {
      if (startId === rootId) return false
      if (byId.has(startId)) return true
      const visited = new Set([startId])
      let cur = parentOf(startId)
      let hops = 0
      while (cur && hops < 32) {
        if (cur === rootId) return true
        if (byId.has(cur)) return true
        if (visited.has(cur)) return false
        visited.add(cur)
        cur = parentOf(cur)
        hops += 1
      }
      return false
    }

    for (const candidate of liveAgents) {
      const id = sessionIdOf(candidate)
      if (!id || id === rootId) continue
      if (!isUnderRoot(id)) continue

      let nameInfo
      if (typeof subagents?.namesOf === 'function') {
        try {
          nameInfo = subagents.namesOf(candidate)
        } catch {
          nameInfo = undefined
        }
      }

      const existing = byId.get(id)
      byId.set(id, {
        sessionId: id,
        name: existing?.name ?? (typeof nameInfo?.self === 'string' ? nameInfo.self : undefined),
        path: existing?.path ?? (typeof nameInfo?.fullName === 'string' ? nameInfo.fullName : undefined),
        parentId: existing?.parentId ?? candidate?.session?.header?.parentSession,
        depth: existing?.depth ?? candidate?.session?.header?.delegationDepth,
        online: true,
        status: candidate?.status ?? existing?.status,
      })
    }
  }

  return Array.from(byId.values())
}

/**
 * Resolve a member reference (member name, slash path, or sessionId) and verify
 * that it belongs to `rootAgent`'s descendant subtree.
 *
 * @param {any} ctx
 * @param {any} rootAgent
 * @param {string} targetRef
 * @param {AbortSignal | undefined} [signal]
 * @returns {Promise<{ ok: true, sessionId: string, entry?: { sessionId: string, name?: string, path?: string, online: boolean, status?: string } } | { ok: false, error: string }>}
 */
export async function resolveDescendantTarget(ctx, rootAgent, targetRef, signal) {
  const rootId = sessionIdOf(rootAgent)
  if (!rootId) {
    return { ok: false, error: '无法识别当前 Lead 根会话。' }
  }
  if (typeof targetRef !== 'string' || targetRef.trim().length === 0) {
    return { ok: false, error: '参数 agent 不能为空（请提供成员名或 sessionId）。' }
  }

  const ref = targetRef.trim()
  const descendants = await collectDescendantSessions(ctx, rootAgent, signal)
  const descendantById = new Map(descendants.map((d) => [d.sessionId, d]))

  // 1. Direct match by sessionId
  if (descendantById.has(ref)) {
    return { ok: true, sessionId: ref, entry: descendantById.get(ref) }
  }

  // 2. Direct match by full path or unambiguous short name
  const byPath = descendants.find((d) => d.path === ref)
  if (byPath) {
    return { ok: true, sessionId: byPath.sessionId, entry: byPath }
  }
  const byNameMatches = descendants.filter((d) => d.name === ref)
  if (byNameMatches.length === 1) {
    return { ok: true, sessionId: byNameMatches[0].sessionId, entry: byNameMatches[0] }
  }
  if (byNameMatches.length > 1) {
    const ids = byNameMatches.map((d) => `${d.path ?? d.name}(${d.sessionId})`).join('、')
    return { ok: false, error: `成员名「${ref}」在当前子树下不唯一，请改用完整路径或 sessionId：${ids}` }
  }

  // 3. Fallback to `subagents.resolveName(rootAgent, ref, signal)` and verify subtree ownership
  const subagents = ctx?.get?.('subagents')
  if (typeof subagents?.resolveName === 'function') {
    try {
      const resolved = await subagents.resolveName(rootAgent, ref, signal)
      if (typeof resolved === 'string' && resolved.length > 0 && resolved !== rootId) {
        if (descendantById.has(resolved)) {
          return { ok: true, sessionId: resolved, entry: descendantById.get(resolved) }
        }
        // When `listDescendants` is unavailable on an older host, verify the live agent isn't foreign.
        if (typeof subagents?.listDescendants !== 'function') {
          const live = ctx?.get?.('agents')?.get?.(resolved)
          const parent = live?.session?.header?.parentSession
          if (parent === undefined || parent === rootId || descendantById.has(parent)) {
            return {
              ok: true,
              sessionId: resolved,
              entry: { sessionId: resolved, online: live !== undefined, status: live?.status },
            }
          }
        }
      }
    } catch {
      // Treat failed name resolution as out-of-subtree / not found.
    }
  }

  return {
    ok: false,
    error: `拒绝访问：目标「${ref}」不属于当前 Lead 会话（${rootId}）的子树，或成员不存在。`,
  }
}

/**
 * Read recent key activity events for `targetSessionId`.
 *
 * - Online target: reverse-scans `liveAgent.session.eventAt(seq)` in memory (zero disk IO),
 *   inspecting at most `maxScan` (default 400) raw events.
 * - Offline target: reads a bounded tail window via `ctx.get('sessionPersistence')`
 *   (`stat` + `open(id, 'read')` + chunked `read`, always closing the handle).
 *
 * @param {any} ctx - plugin context.
 * @param {string} targetSessionId - validated target session id.
 * @param {{ limit?: number, outcome?: 'all' | 'error', signal?: AbortSignal, maxScan?: number }} [options]
 * @returns {Promise<{ source: 'live' | 'cold' | 'unavailable', targetSessionId: string, scanned: number, totalEvents?: number, entries: Array<{ seq: number | undefined, time: number | undefined, type: string, isError: boolean, summary: string }>, note?: string }>}
 */
export async function readRecentActivity(ctx, targetSessionId, options = {}) {
  const rawLimit = Number(options.limit)
  const limit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(MAX_ACTIVITY_LIMIT, Math.floor(rawLimit)))
    : DEFAULT_ACTIVITY_LIMIT
  const outcome = options.outcome === 'error' ? 'error' : 'all'
  const maxScan = Number.isFinite(Number(options.maxScan)) && Number(options.maxScan) > 0
    ? Math.floor(Number(options.maxScan))
    : DEFAULT_MAX_SCAN
  const signal = options.signal

  const agents = ctx?.get?.('agents')
  const liveAgent = typeof agents?.get === 'function' ? agents.get(targetSessionId) : undefined

  // Fast path: live resident session — reverse memory scan with zero disk IO.
  if (liveAgent?.session && typeof liveAgent.session.eventAt === 'function') {
    const session = liveAgent.session
    const total =
      typeof session.seq === 'number'
        ? session.seq
        : typeof session.length === 'number'
          ? session.length
          : 0
    const floor = Math.max(0, total - maxScan)
    const matched = []
    let scanned = 0

    for (let seq = total - 1; seq >= floor && matched.length < limit; seq -= 1) {
      scanned += 1
      const ev = session.eventAt(seq)
      if (!ev) continue
      const parsed = parseActivityEvent(ev)
      if (!parsed) continue
      if (outcome === 'error' && !parsed.isError) continue
      matched.push(parsed)
    }

    matched.reverse()
    return {
      source: 'live',
      targetSessionId,
      scanned,
      totalEvents: total,
      entries: matched,
    }
  }

  // Cold path: bounded tail read via `sessionPersistence`.
  const persistence = ctx?.get?.('sessionPersistence')
  if (!persistence || typeof persistence.open !== 'function') {
    return {
      source: 'unavailable',
      targetSessionId,
      scanned: 0,
      entries: [],
      note: '目标成员当前不在线，且宿主未提供 sessionPersistence 服务，无法读取冷会话日志。',
    }
  }

  let stat
  if (typeof persistence.stat === 'function') {
    try {
      stat = await persistence.stat(targetSessionId, signal ? { signal } : undefined)
    } catch (error) {
      return {
        source: 'unavailable',
        targetSessionId,
        scanned: 0,
        entries: [],
        note: `读取冷会话元数据失败：${String(error)}`,
      }
    }
  }

  let handle
  try {
    handle = await persistence.open(targetSessionId, 'read', signal ? { signal } : undefined)
  } catch (error) {
    return {
      source: 'unavailable',
      targetSessionId,
      scanned: 0,
      entries: [],
      note: `打开冷会话日志失败：${String(error)}`,
    }
  }

  try {
    const matched = []
    let scanned = 0
    const knownCount = typeof stat?.eventCount === 'number' && stat.eventCount >= 0 ? stat.eventCount : undefined

    if (knownCount !== undefined) {
      let end = knownCount
      while (end > 0 && scanned < maxScan && matched.length < limit) {
        const chunkLen = Math.min(COLD_CHUNK_SIZE, end, maxScan - scanned)
        const start = end - chunkLen
        const res = await handle.read(start, chunkLen, signal ? { signal } : undefined)
        const events = Array.isArray(res) ? res : Array.isArray(res?.events) ? res.events : []
        if (events.length === 0) break

        for (let i = events.length - 1; i >= 0 && matched.length < limit; i -= 1) {
          scanned += 1
          const parsed = parseActivityEvent(events[i])
          if (!parsed) continue
          if (outcome === 'error' && !parsed.isError) continue
          matched.push(parsed)
        }
        end = start
      }
      matched.reverse()
      return {
        source: 'cold',
        targetSessionId,
        scanned,
        totalEvents: knownCount,
        entries: matched,
      }
    }

    // Backend omitted `eventCount` in `stat`: read bounded chunks into a rolling window.
    const windowBuf = []
    let offset = 0
    let totalRead = 0
    while (totalRead < MAX_COLD_PROBE_EVENTS) {
      const chunkLen = Math.min(COLD_CHUNK_SIZE, MAX_COLD_PROBE_EVENTS - totalRead)
      const res = await handle.read(offset, chunkLen, signal ? { signal } : undefined)
      const events = Array.isArray(res) ? res : Array.isArray(res?.events) ? res.events : []
      if (events.length === 0) break
      for (const ev of events) {
        windowBuf.push(ev)
        if (windowBuf.length > maxScan) windowBuf.shift()
      }
      offset += events.length
      totalRead += events.length
      if (events.length < chunkLen) break
    }

    for (let i = windowBuf.length - 1; i >= 0 && matched.length < limit; i -= 1) {
      scanned += 1
      const parsed = parseActivityEvent(windowBuf[i])
      if (!parsed) continue
      if (outcome === 'error' && !parsed.isError) continue
      matched.push(parsed)
    }
    matched.reverse()

    return {
      source: 'cold',
      targetSessionId,
      scanned,
      totalEvents: totalRead,
      entries: matched,
    }
  } finally {
    try {
      await handle?.close?.()
    } catch {
      // Never leak close errors to the host.
    }
  }
}

/**
 * Create the scoped observability tools (`lead_activity` and `lead_job_kill`)
 * bound to a Lead root session.
 *
 * @param {any} ctx - plugin context.
 * @param {any} rootAgent - Lead root Agent instance.
 * @param {{ warn?: (msg: string) => void }} [options]
 * @returns {[Record<string, unknown>, Record<string, unknown>]}
 */
export function createObservabilityTools(ctx, rootAgent, { warn } = {}) {
  const reportWarn = typeof warn === 'function' ? warn : () => {}

  const leadActivityTool = {
    name: 'lead_activity',
    description:
      '查看当前 Lead 子树内某个成员最近的关键执行轨迹（工具调用、PTC 子调用、后台作业、LLM 重试、助手回复与回合结束），支持仅筛选错误事件。仅在怀疑成员卡死或排障时按需调用，严禁用于常规刷新状态或轮询进度（成员完成会自动发消息唤醒 Lead）。',
    parameters: {
      type: 'object',
      properties: {
        agent: {
          type: 'string',
          description: '目标成员名称、相对路径或 sessionId（必须属于当前 Lead 子树）。',
        },
        limit: {
          type: 'integer',
          description: '返回的关键事件条数，默认 20，最大 50。',
        },
        outcome: {
          type: 'string',
          enum: ['all', 'error'],
          description: '过滤口径：all 返回全部关键事件，error 仅返回错误结果、失败作业与 LLM 重试。',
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

        const outcome = input.outcome === 'error' ? 'error' : 'all'
        const activity = await readRecentActivity(ctx, resolved.sessionId, {
          limit: input.limit,
          outcome,
          signal,
        })

        const label = resolved.entry?.path ?? resolved.entry?.name ?? resolved.sessionId
        if (activity.source === 'unavailable') {
          return `成员 ${label}（${resolved.sessionId}）：${activity.note ?? '暂时无法读取活动记录。'}`
        }

        const header = `成员 ${label}（${resolved.sessionId}）｜来源=${activity.source}｜扫描=${activity.scanned}条｜筛选=${outcome}｜命中=${activity.entries.length}条`
        if (activity.entries.length === 0) {
          return `${header}\n（最近窗口内无匹配事件）`
        }
        const lines = activity.entries.map((entry) => `- ${entry.summary}`)
        return `${header}\n${lines.join('\n')}`
      } catch (error) {
        reportWarn(`[lead-mode] lead_activity 执行异常：${String(error)}`)
        return `读取成员活动失败：${String(error)}`
      }
    },
  }

  const leadJobKillTool = {
    name: 'lead_job_kill',
    description:
      '安全终止当前 Lead 子树内某个成员拥有的后台作业。先验证作业归属权属于子树成员后再终止，拒绝越权或盲杀。',
    parameters: {
      type: 'object',
      properties: {
        job_id: {
          type: 'string',
          description: '要终止的后台作业 jobId。',
        },
        agent: {
          type: 'string',
          description: '可选提示：作业所属成员名或 sessionId，用于优先定位并校验子树归属。',
        },
        reason: {
          type: 'string',
          description: '终止原因说明，默认 killed by lead。',
        },
      },
      required: ['job_id'],
      additionalProperties: false,
    },
    output: STRING_TOOL_OUTPUT,
    async execute(args, context) {
      try {
        const activeRoot = context?.agent ?? rootAgent
        const signal = context?.signal
        const input = args && typeof args === 'object' ? args : {}
        const jobId = typeof input.job_id === 'string' ? input.job_id.trim() : ''
        if (jobId.length === 0) {
          return '参数 job_id 不能为空。'
        }

        const jobs = ctx?.get?.('jobs')
        if (!jobs || typeof jobs.get !== 'function' || typeof jobs.kill !== 'function') {
          return '宿主未挂载 jobs 服务，无法查询或终止后台作业。'
        }

        const descendants = await collectDescendantSessions(ctx, activeRoot, signal)
        const candidateOwners = []
        const seenOwners = new Set()

        if (typeof input.agent === 'string' && input.agent.trim().length > 0) {
          const hinted = await resolveDescendantTarget(ctx, activeRoot, input.agent, signal)
          if (!hinted.ok) {
            return hinted.error
          }
          candidateOwners.push(hinted.sessionId)
          seenOwners.add(hinted.sessionId)
        }

        for (const item of descendants) {
          if (!seenOwners.has(item.sessionId)) {
            candidateOwners.push(item.sessionId)
            seenOwners.add(item.sessionId)
          }
        }

        let ownerSessionId
        for (const candidateId of candidateOwners) {
          try {
            const view = jobs.get(jobId, candidateId)
            if (view && (view.owner === undefined || view.owner === candidateId)) {
              ownerSessionId = candidateId
              break
            }
          } catch {
            // `jobs.get` throws when the job is unknown or owned by another session.
          }
        }

        if (!ownerSessionId) {
          return `拒绝终止：未在当前 Lead 子树内找到作业 ${jobId}（不存在或属于子树外会话，禁止盲杀）。`
        }

        const reason =
          typeof input.reason === 'string' && input.reason.trim().length > 0
            ? input.reason.trim()
            : 'killed by lead'
        const status = await jobs.kill(jobId, ownerSessionId, reason)
        return `作业 ${jobId}（归属成员 ${ownerSessionId}）终止结果：${status}（原因：${reason}）`
      } catch (error) {
        reportWarn(`[lead-mode] lead_job_kill 执行异常：${String(error)}`)
        return `终止后台作业失败：${String(error)}`
      }
    },
  }

  return [leadActivityTool, leadJobKillTool]
}
