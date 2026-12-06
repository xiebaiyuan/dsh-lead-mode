/**
 * Non-blocking Decision Inbox for Lead root sessions.
 *
 * Allows Lead to post pending decisions without blocking the current turn while
 * continuing independent work, and lets the user resolve them asynchronously
 * via `/decide` (delivering the receipt via `agent.inject` when running or
 * `agent.followup` when idle).
 *
 * Persistence is atomic per root session (`sha256(rootSessionId).json` written via
 * temp file + `renameSync`), capped at 200 items per session.
 *
 * Zero third-party dependencies; compatible with DSH 0.2.2-rc.5 and 0.2.3-alpha.3/4.
 *
 * @module dsh-lead-mode/decisions
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const MAX_ITEMS_PER_SESSION = 200
const DEFAULT_TMP_SUBDIR = 'dsh-lead-mode-decisions'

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
 * Resolve working directory from an Agent or fallback context.
 *
 * @param {any} agent
 * @param {any} ctx
 * @returns {string | undefined}
 */
function cwdOf(agent, ctx) {
  const fromSession = agent?.session?.header?.cwd
  if (typeof fromSession === 'string' && fromSession.trim().length > 0) return fromSession.trim()
  if (typeof agent?.cwd === 'string' && agent.cwd.trim().length > 0) return agent.cwd.trim()
  if (typeof ctx?.baseDir === 'string' && ctx.baseDir.trim().length > 0) return ctx.baseDir.trim()
  return undefined
}

/**
 * Normalize option definitions passed to `lead_decision_post`.
 *
 * Accepts either `{ key?, label, recommended? }` objects or plain strings.
 *
 * @param {unknown} rawOptions
 * @returns {Array<{ key: string, label: string, recommended?: boolean }>}
 */
function normalizeOptions(rawOptions) {
  if (!Array.isArray(rawOptions)) return []
  const normalized = []
  const usedKeys = new Set()

  for (let i = 0; i < rawOptions.length; i += 1) {
    const entry = rawOptions[i]
    let key = String(i + 1)
    let label = ''
    let recommended = false

    if (typeof entry === 'string') {
      label = entry.trim()
    } else if (entry && typeof entry === 'object') {
      if (typeof entry.key === 'string' && entry.key.trim().length > 0) {
        key = entry.key.trim()
      }
      if (typeof entry.label === 'string') {
        label = entry.label.trim()
      }
      recommended = entry.recommended === true
    }

    if (label.length === 0) continue
    while (usedKeys.has(key)) {
      key = `${key}_${i + 1}`
    }
    usedKeys.add(key)

    const option = { key, label }
    if (recommended) option.recommended = true
    normalized.push(option)
  }

  return normalized
}

/**
 * Compute the next sequential `D<n>` id from existing items.
 *
 * @param {Array<{ id?: string }>} items
 * @returns {string}
 */
function nextDecisionId(items) {
  let maxNum = 0
  for (const item of items) {
    const match = /^D(\d+)$/i.exec(String(item?.id ?? ''))
    if (match !== null) {
      const n = Number(match[1])
      if (Number.isFinite(n) && n > maxNum) maxNum = n
    }
  }
  return `D${maxNum + 1}`
}

/**
 * Resolve a user's `/decide <id> <rawAnswer>` against an item's declared options.
 *
 * @param {any} item
 * @param {string} rawAnswer
 * @returns {{ ok: true, answer: string } | { ok: false, error: string }}
 */
function resolveAnswerText(item, rawAnswer) {
  const trimmed = rawAnswer.trim()
  if (trimmed.length === 0) {
    return { ok: false, error: '回答内容不能为空。' }
  }

  const options = Array.isArray(item.options) ? item.options : []
  const findOption = (token) => {
    const lower = token.toLowerCase()
    const byKey = options.find((opt) => String(opt.key).toLowerCase() === lower)
    if (byKey) return byKey
    const idx = Number(token)
    if (Number.isInteger(idx) && idx >= 1 && idx <= options.length) {
      return options[idx - 1]
    }
    return undefined
  }

  if (item.kind === 'multi') {
    const tokens = trimmed.split(/[\s,，、]+/).filter(Boolean)
    if (tokens.length > 0) {
      const matched = tokens.map(findOption)
      if (matched.every((opt) => opt !== undefined)) {
        const unique = []
        const seen = new Set()
        for (const opt of matched) {
          if (!seen.has(opt.key)) {
            seen.add(opt.key)
            unique.push(`${opt.key}: ${opt.label}`)
          }
        }
        return { ok: true, answer: unique.join('；') }
      }
    }
  } else {
    const singleMatch = findOption(trimmed)
    if (singleMatch !== undefined) {
      return { ok: true, answer: `${singleMatch.key}: ${singleMatch.label}` }
    }
  }

  if (item.allowCustom === false) {
    const choices = options.map((opt) => `${opt.key}(${opt.label})`).join(' / ')
    return {
      ok: false,
      error: `决策项 ${item.id} 不允许自定义回答，请从选项中选择：${choices}`,
    }
  }

  return { ok: true, answer: trimmed }
}

/**
 * Format one decision item for human / model display.
 *
 * @param {any} item
 * @returns {string}
 */
function formatDecisionItem(item) {
  const kindLabel = item.kind === 'multi' ? '多选' : '单选'
  const lines = [`[${item.id}] (${item.status}｜${kindLabel}) ${item.title}`]
  if (Array.isArray(item.options) && item.options.length > 0) {
    for (const opt of item.options) {
      const rec = opt.recommended ? ' [推荐]' : ''
      lines.push(`  - ${opt.key}. ${opt.label}${rec}`)
    }
  }
  if (item.reference) {
    lines.push(`  关联：${item.reference}`)
  }
  if (item.status === 'answered' && item.answer) {
    lines.push(`  已拍板：${item.answer}`)
  } else if (item.status === 'cleared' && item.answer) {
    lines.push(`  清理备注：${item.answer}`)
  }
  return lines.join('\n')
}

/**
 * Create the non-blocking Decision Inbox: atomic file store, 3 scoped Lead tools,
 * `/decide` slash command definition, and `lead-mode:decisions` `systemPrompt.context`.
 *
 * @param {any} ctx - plugin context.
 * @param {{ isLeadRoot?: (agent: any) => boolean, storageDir?: string, warn?: (msg: string) => void }} [options]
 */
export function createDecisionInbox(ctx, { isLeadRoot, storageDir, warn } = {}) {
  const reportWarn = typeof warn === 'function' ? warn : () => {}

  /**
   * Resolve the persistence directory for a session.
   *
   * @param {string | undefined} cwd
   * @returns {string}
   */
  function resolveDir(cwd) {
    if (typeof storageDir === 'string' && storageDir.trim().length > 0) {
      return resolve(storageDir.trim())
    }
    if (typeof cwd === 'string' && cwd.trim().length > 0) {
      return resolve(cwd.trim(), '.scratch', '.decisions')
    }
    return join(tmpdir(), DEFAULT_TMP_SUBDIR)
  }

  /**
   * Compute the deterministic JSON file path for a root session id.
   *
   * @param {string} rootSessionId
   * @param {string | undefined} [cwd]
   * @returns {string}
   */
  function filePathFor(rootSessionId, cwd) {
    const hash = createHash('sha256').update(String(rootSessionId)).digest('hex')
    return join(resolveDir(cwd), `${hash}.json`)
  }

  /**
   * Load the decision document for `rootSessionId` (or an empty document if absent).
   *
   * @param {string} rootSessionId
   * @param {string | undefined} [cwd]
   * @returns {{ rootSessionId: string, items: Array<Record<string, any>> }}
   */
  function load(rootSessionId, cwd) {
    const filePath = filePathFor(rootSessionId, cwd)
    try {
      const raw = readFileSync(filePath, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.items)) {
        return {
          rootSessionId: typeof parsed.rootSessionId === 'string' ? parsed.rootSessionId : String(rootSessionId),
          items: parsed.items,
        }
      }
      reportWarn(`[lead-mode] 决策收件箱文件格式异常（${filePath}），已重置为空列表。`)
    } catch (error) {
      if (error && typeof error === 'object' && error.code !== 'ENOENT') {
        reportWarn(`[lead-mode] 读取决策收件箱失败（${filePath}）：${String(error)}`)
      }
    }
    return { rootSessionId: String(rootSessionId), items: [] }
  }

  /**
   * Persist the decision document atomically via temp file + `renameSync`.
   *
   * @param {string} rootSessionId
   * @param {{ rootSessionId: string, items: Array<Record<string, any>> }} doc
   * @param {string | undefined} [cwd]
   */
  function save(rootSessionId, doc, cwd) {
    const dir = resolveDir(cwd)
    mkdirSync(dir, { recursive: true })
    const filePath = filePathFor(rootSessionId, cwd)
    const hash = createHash('sha256').update(String(rootSessionId)).digest('hex')
    const tmpPath = join(dir, `.${hash}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`)

    try {
      writeFileSync(tmpPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf8')
      renameSync(tmpPath, filePath)
    } catch (error) {
      try {
        unlinkSync(tmpPath)
      } catch {
        // ignore cleanup errors
      }
      throw error
    }
  }

  /**
   * Post a new pending decision item and atomically persist it.
   *
   * @param {string} rootSessionId
   * @param {{ title: string, options: unknown[], kind?: 'single' | 'multi', allowCustom?: boolean, reference?: string }} input
   * @param {string | undefined} [cwd]
   */
  function post(rootSessionId, input, cwd) {
    const title = typeof input?.title === 'string' ? input.title.trim() : ''
    if (title.length === 0) {
      return { ok: false, error: '参数 title 不能为空。' }
    }
    const options = normalizeOptions(input?.options)
    if (options.length === 0) {
      return { ok: false, error: '参数 options 至少需要提供 1 个有效选项。' }
    }

    const doc = load(rootSessionId, cwd)
    if (doc.items.length >= MAX_ITEMS_PER_SESSION) {
      const evictIdx = doc.items.findIndex((it) => it.status !== 'pending')
      if (evictIdx === -1) {
        return {
          ok: false,
          error: `当前会话待决策项已达上限 ${MAX_ITEMS_PER_SESSION} 条，请先清理或等待用户拍板后再新增。`,
        }
      }
      doc.items.splice(evictIdx, 1)
    }

    const item = {
      id: nextDecisionId(doc.items),
      title,
      options,
      kind: input?.kind === 'multi' ? 'multi' : 'single',
      allowCustom: input?.allowCustom !== false,
      ...(typeof input?.reference === 'string' && input.reference.trim().length > 0
        ? { reference: input.reference.trim() }
        : {}),
      status: 'pending',
      createdAt: Date.now(),
    }

    doc.items.push(item)
    save(rootSessionId, doc, cwd)
    return { ok: true, item }
  }

  /**
   * List decision items filtered by status (`pending` | `answered` | `cleared` | `all`).
   *
   * @param {string} rootSessionId
   * @param {'pending' | 'answered' | 'cleared' | 'all'} [status]
   * @param {string | undefined} [cwd]
   */
  function list(rootSessionId, status = 'all', cwd) {
    const doc = load(rootSessionId, cwd)
    if (status === 'pending' || status === 'answered' || status === 'cleared') {
      return doc.items.filter((it) => it.status === status)
    }
    return doc.items.slice()
  }

  /**
   * Resolve a decision item by id (case-insensitive, supports bare number `1` -> `D1`).
   *
   * @param {string} rootSessionId
   * @param {string} idInput
   * @param {string} rawAnswer
   * @param {string | undefined} [cwd]
   */
  function answer(rootSessionId, idInput, rawAnswer, cwd) {
    const rawId = typeof idInput === 'string' ? idInput.trim() : ''
    if (rawId.length === 0) {
      return { ok: false, error: '请提供待决策项编号（如 D1）。' }
    }
    const normalizedId = /^\d+$/.test(rawId) ? `D${rawId}` : rawId.toUpperCase()

    const doc = load(rootSessionId, cwd)
    const item = doc.items.find((it) => String(it.id).toUpperCase() === normalizedId)
    if (!item) {
      return { ok: false, error: `未找到决策项 ${normalizedId}。输入 /decide 查看当前待决策列表。` }
    }
    if (item.status === 'cleared') {
      return { ok: false, error: `决策项 ${item.id} 已被清理（cleared），无法拍板。` }
    }

    const resolved = resolveAnswerText(item, rawAnswer)
    if (!resolved.ok) return resolved

    item.status = 'answered'
    item.answer = resolved.answer
    item.answeredAt = Date.now()
    save(rootSessionId, doc, cwd)
    return { ok: true, item }
  }

  /**
   * Mark a decision item as `cleared`.
   *
   * @param {string} rootSessionId
   * @param {string} idInput
   * @param {string | undefined} [reason]
   * @param {string | undefined} [cwd]
   */
  function clear(rootSessionId, idInput, reason, cwd) {
    const rawId = typeof idInput === 'string' ? idInput.trim() : ''
    if (rawId.length === 0) {
      return { ok: false, error: '参数 id 不能为空。' }
    }
    const normalizedId = /^\d+$/.test(rawId) ? `D${rawId}` : rawId.toUpperCase()

    const doc = load(rootSessionId, cwd)
    const item = doc.items.find((it) => String(it.id).toUpperCase() === normalizedId)
    if (!item) {
      return { ok: false, error: `未找到决策项 ${normalizedId}。` }
    }

    item.status = 'cleared'
    if (typeof reason === 'string' && reason.trim().length > 0) {
      item.answer = reason.trim()
    }
    item.clearedAt = Date.now()
    save(rootSessionId, doc, cwd)
    return { ok: true, item }
  }

  /**
   * Count pending decisions for `rootSessionId`.
   *
   * @param {string} rootSessionId
   * @param {string | undefined} [cwd]
   * @returns {number}
   */
  function pendingCount(rootSessionId, cwd) {
    return list(rootSessionId, 'pending', cwd).length
  }

  const store = {
    load,
    post,
    list,
    answer,
    clear,
    pendingCount,
    filePathFor,
  }

  /**
   * Create the 3 scoped Decision Inbox tools for a Lead root session.
   *
   * @param {any} rootAgent
   * @returns {[Record<string, unknown>, Record<string, unknown>, Record<string, unknown>]}
   */
  function createTools(rootAgent) {
    const leadDecisionPostTool = {
      name: 'lead_decision_post',
      description:
        '向当前会话的非阻塞待决策收件箱登记一条需要用户拍板的决策项，立即返回编号（D1、D2…）且不阻塞当前回合。用户可随时用 /decide 拍板。',
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: '决策问题标题，清晰说明需要用户决定的事项。',
          },
          options: {
            type: 'array',
            description: '候选方案列表。每项包含 label，可选 key 与 recommended。',
            items: {
              type: 'object',
              properties: {
                key: { type: 'string', description: '选项编号或短键，默认 1、2、3…' },
                label: { type: 'string', description: '选项说明文字。' },
                recommended: { type: 'boolean', description: '是否为推荐项。' },
              },
              required: ['label'],
              additionalProperties: false,
            },
          },
          kind: {
            type: 'string',
            enum: ['single', 'multi'],
            description: '单选（single，默认）或多选（multi）。',
          },
          allow_custom: {
            type: 'boolean',
            description: '是否允许用户输入选项之外的自定义回答，默认 true。',
          },
          reference: {
            type: 'string',
            description: '可选：关联文件路径、任务编号或背景定位。',
          },
        },
        required: ['title', 'options'],
        additionalProperties: false,
      },
      output: STRING_TOOL_OUTPUT,
      async execute(args, context) {
        try {
          const activeRoot = context?.agent ?? rootAgent
          const rootId = sessionIdOf(activeRoot)
          if (!rootId) return '无法识别当前 Lead 会话，未能登记待决策项。'

          const input = args && typeof args === 'object' ? args : {}
          const result = post(
            rootId,
            {
              title: input.title,
              options: input.options,
              kind: input.kind,
              allowCustom: input.allow_custom,
              reference: input.reference,
            },
            cwdOf(activeRoot, ctx),
          )
          if (!result.ok) return result.error

          return [
            `已登记待决策项 ${result.item.id}：${result.item.title}`,
            `（非阻塞：你可以继续推进其他无依赖工作；用户可输入 /decide ${result.item.id} <选项或说明> 拍板）`,
          ].join('\n')
        } catch (error) {
          reportWarn(`[lead-mode] lead_decision_post 执行异常：${String(error)}`)
          return `登记待决策项失败：${String(error)}`
        }
      },
    }

    const leadDecisionListTool = {
      name: 'lead_decision_list',
      description: '列出当前 Lead 会话待决策收件箱中的决策项与用户拍板结果。',
      parameters: {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: ['pending', 'answered', 'cleared', 'all'],
            description: '筛选状态：pending / answered / cleared / all（默认 all）。',
          },
        },
        additionalProperties: false,
      },
      output: STRING_TOOL_OUTPUT,
      async execute(args, context) {
        try {
          const activeRoot = context?.agent ?? rootAgent
          const rootId = sessionIdOf(activeRoot)
          if (!rootId) return '无法识别当前 Lead 会话，无法列出待决策项。'

          const input = args && typeof args === 'object' ? args : {}
          const status = input.status ?? 'all'
          const items = list(rootId, status, cwdOf(activeRoot, ctx))
          if (items.length === 0) {
            return `决策收件箱（筛选：${status}）当前为空。`
          }
          return items.map(formatDecisionItem).join('\n\n')
        } catch (error) {
          reportWarn(`[lead-mode] lead_decision_list 执行异常：${String(error)}`)
          return `读取决策列表失败：${String(error)}`
        }
      },
    }

    const leadDecisionClearTool = {
      name: 'lead_decision_clear',
      description: '将不再需要的待决策项标记为 cleared，移出待拍板队列。',
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: '待清理的决策项编号（如 D1）。',
          },
          reason: {
            type: 'string',
            description: '可选：清理原因说明。',
          },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: STRING_TOOL_OUTPUT,
      async execute(args, context) {
        try {
          const activeRoot = context?.agent ?? rootAgent
          const rootId = sessionIdOf(activeRoot)
          if (!rootId) return '无法识别当前 Lead 会话，无法清理待决策项。'

          const input = args && typeof args === 'object' ? args : {}
          const result = clear(rootId, input.id, input.reason, cwdOf(activeRoot, ctx))
          if (!result.ok) return result.error

          return `已将决策项 ${result.item.id}（${result.item.title}）标记为 cleared。`
        } catch (error) {
          reportWarn(`[lead-mode] lead_decision_clear 执行异常：${String(error)}`)
          return `清理待决策项失败：${String(error)}`
        }
      },
    }

    return [leadDecisionPostTool, leadDecisionListTool, leadDecisionClearTool]
  }

  /**
   * `/decide` slash command definition for `ctx.commands.register(...)`.
   */
  const commandDefinition = {
    name: 'decide',
    description: '查看或拍板 Lead 登记的待决策项',
    input: {
      hint: '[D1 1|自定义回答]',
    },
    handler(invocation) {
      const agent = invocation?.agent
      const rootId = sessionIdOf(agent)
      if (!rootId) {
        return { kind: 'error', text: '无法识别当前会话，无法访问待决策收件箱。' }
      }

      const cwd = cwdOf(agent, ctx)
      const rawInput = typeof invocation?.rawInput === 'string' ? invocation.rawInput.trim() : ''

      // `/decide` without arguments: list all pending items.
      if (rawInput.length === 0) {
        const pending = list(rootId, 'pending', cwd)
        if (pending.length === 0) {
          return { kind: 'success', text: '当前没有待决策项。' }
        }
        const body = pending.map(formatDecisionItem).join('\n\n')
        return {
          kind: 'success',
          text: `当前待决策项（${pending.length} 条）：\n\n${body}\n\n拍板用法：/decide <编号> <选项序号或自定义回答>`,
        }
      }

      // `/decide <id> <answer>`
      const spaceMatch = /^(\S+)\s+([\s\S]+)$/.exec(rawInput)
      if (spaceMatch === null) {
        return {
          kind: 'error',
          text: '用法：/decide <编号> <选项序号或自定义回答>（例如：/decide D1 1）。无参数运行 /decide 可查看待决策列表。',
        }
      }

      const [, idToken, answerText] = spaceMatch
      const result = answer(rootId, idToken, answerText, cwd)
      if (!result.ok) {
        return { kind: 'error', text: result.error }
      }

      const item = result.item
      const receiptText = [
        `[决策回执 ${item.id}] ${item.title}`,
        `用户拍板：${item.answer}`,
        ...(item.reference ? [`关联：${item.reference}`] : []),
      ].join('\n')

      const userMessage = {
        id: `lead-decision-${item.id}-${randomUUID()}`,
        role: 'user',
        content: [{ type: 'text', text: receiptText }],
        source: { kind: 'user' },
      }

      let deliveryNote = '已落盘保存（当前宿主代理未暴露 inject/followup，未自动投递回执）'
      try {
        if (agent?.status === 'running' && typeof agent?.inject === 'function') {
          agent.inject(userMessage)
          deliveryNote = '已通过 inject 投递到运行中的 Lead 会话'
        } else if (typeof agent?.followup === 'function') {
          agent.followup(userMessage)
          deliveryNote = '已通过 followup 唤醒 Lead 会话处理'
        } else if (typeof agent?.inject === 'function') {
          agent.inject(userMessage)
          deliveryNote = '已通过 inject 投递到 Lead 会话'
        }
      } catch (error) {
        reportWarn(`[lead-mode] 投递决策回执 ${item.id} 失败：${String(error)}`)
        deliveryNote = `已落盘保存，但投递回执失败：${String(error)}`
      }

      return {
        kind: 'success',
        text: `已拍板 ${item.id}（${item.title}）→ ${item.answer}\n${deliveryNote}。`,
      }
    },
  }

  /**
   * `systemPrompt.context` definition (`order: 90`).
   * Returns empty string when count === 0 or non-Lead-root to preserve Prefix Cache.
   */
  const promptContextDefinition = {
    name: 'lead-mode:decisions',
    order: 90,
    interpolate: false,
    text({ agent } = {}) {
      if (agent === undefined) return ''
      if (typeof isLeadRoot === 'function') {
        let leadRoot = false
        try {
          leadRoot = isLeadRoot(agent) === true
        } catch {
          return ''
        }
        if (!leadRoot) return ''
      }
      const rootId = sessionIdOf(agent)
      if (!rootId) return ''
      const count = pendingCount(rootId, cwdOf(agent, ctx))
      if (count <= 0) return ''
      return `Pending decisions: ${count}（用 lead_decision_list 查看，用户可用 /decide 拍板）`
    },
  }

  return {
    createTools,
    commandDefinition,
    promptContextDefinition,
    store,
  }
}
