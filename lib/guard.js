/**
 * Lead root tool-level write guard.
 *
 * Enforces the Lead discipline at the DSH tool execution boundary (`ctx.tools.guard`):
 * - Only intercepts calls made by a Lead root session (`isLeadRoot(execution.agent) === true`).
 * - Subagents and official presets are always passed through untouched (`undefined`).
 * - Lead root may only write/edit/patch control-plane ledgers inside `<cwd>/.scratch/...`.
 * - PTC `run_code` and the native/legacy CUA `cua_run_code` are statically inspected for
 *   direct Node filesystem write APIs targeting paths outside `.scratch/`. On DSH 0.4.1+
 *   the `lead-ptc` preset exposes CUA through `@deepseek-ai/dsh-tool-cua` with
 *   `exposedTool: cua`, so a PTC root reaches it as the raw `tools.cua` request tool; that
 *   tool carries no JS program payload and is intentionally outside this static scan (the
 *   same trade-off as not blocking `bash`). `lead-cordis` keeps `cua_run_code` on the native
 *   surface, and 0.4.0-rc.2's automatic CUA registration still binds `tools.cua_run_code`
 *   for `lead-ptc`; both remain scanned, accepting `{ code, description }` and the legacy
 *   `{ program }` probe shape.
 * - `bash` / `pwsh` are intentionally NOT blocked globally so Lead retains read-only
 *   verification capability.
 *
 * Zero third-party dependencies; compatible with DSH 0.4.0-rc.2 and 0.4.1-alpha.1.
 *
 * @module dsh-lead-mode/guard
 */
import { isAbsolute, posix, relative, resolve, sep } from 'node:path'

/** Direct file-mutation tools checked for `.scratch/` confinement. */
const FILE_WRITE_TOOLS = new Set(['write', 'edit', 'str_replace_editor'])

/**
 * Programmatic tools whose code payload is statically inspected for Node filesystem writes.
 *
 * `cua_run_code` reaches `lead-*` roots directly on the native surface (`lead-cordis`), and
 * reaches `lead-ptc` roots on 0.4.0-rc.2 via automatic CUA registration. It must go through
 * the same scan as `run_code` to keep the write guard unbypassable. On 0.4.1+ `lead-ptc`
 * uses raw `tools.cua` instead, which has no JS payload and is not statically scanned.
 */
export const PROGRAM_WRITE_TOOLS = new Set(['run_code', 'cua_run_code'])

/** Node filesystem write/delete/rename APIs checked inside `run_code` / `cua_run_code`. */
const NODE_WRITE_APIS = [
  'writeFileSync',
  'writeFile',
  'appendFileSync',
  'appendFile',
  'rmSync',
  'rm',
  'unlinkSync',
  'unlink',
  'renameSync',
  'rename',
  'createWriteStream',
]

const NODE_WRITE_API_PATTERN = NODE_WRITE_APIS.join('|')

/** Sentinel virtual working directory used when a relative path is checked without `cwd`. */
const VIRTUAL_CWD = '/__dsh_lead_virtual_cwd__'

/**
 * Check whether `filePath` resolves strictly inside `<cwd>/.scratch/`.
 *
 * Supports both absolute and relative paths, normalizes Windows backslashes,
 * and rejects `..` traversal escapes as well as `.scratch` directory itself
 * or sibling prefixes like `.scratch-other/`.
 *
 * @param {string} filePath - candidate file path.
 * @param {string | undefined} cwd - session working directory.
 * @returns {boolean} `true` only when the resolved path is strictly inside `.scratch/`.
 */
export function isScratchControlPath(filePath, cwd) {
  if (typeof filePath !== 'string') return false
  const trimmed = filePath.trim()
  if (trimmed.length === 0) return false

  // Normalize backslashes so traversal like `.scratch\..\src\a.js` is caught on POSIX too.
  const normalized = trimmed.replace(/\\/g, '/')

  if (typeof cwd === 'string' && cwd.trim().length > 0) {
    const baseCwd = resolve(cwd.trim())
    const scratchRoot = resolve(baseCwd, '.scratch')
    const resolvedTarget = resolve(baseCwd, normalized)
    const rel = relative(scratchRoot, resolvedTarget)
    return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
  }

  // Without `cwd`, an absolute path cannot be verified against `<cwd>/.scratch/`.
  if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)) {
    return false
  }

  const resolvedVirtual = posix.resolve(VIRTUAL_CWD, normalized)
  const relVirtual = posix.relative(`${VIRTUAL_CWD}/.scratch`, resolvedVirtual)
  return (
    relVirtual.length > 0 &&
    relVirtual !== '..' &&
    !relVirtual.startsWith('../') &&
    !posix.isAbsolute(relVirtual)
  )
}

/**
 * Extract all file paths touched by an `apply_patch` payload.
 *
 * Matches `*** (Add|Update|Delete) File: <path>` and `*** Move to: <path>`.
 *
 * @param {string} patchText - raw patch text from `arguments.input` or `arguments.patch`.
 * @returns {string[]} unique target paths in appearance order.
 */
export function extractPatchPaths(patchText) {
  if (typeof patchText !== 'string' || patchText.length === 0) return []
  const seen = new Set()
  const paths = []
  const lines = patchText.split(/\r?\n/)
  const fileHeaderRe = /^\*\*\*\s+(?:Add|Update|Delete)\s+File:\s*(.+?)\s*$/
  const moveHeaderRe = /^\*\*\*\s+Move\s+to:\s*(.+?)\s*$/

  for (const line of lines) {
    const match = fileHeaderRe.exec(line) ?? moveHeaderRe.exec(line)
    if (match === null) continue
    const candidate = match[1].trim()
    if (candidate.length === 0 || seen.has(candidate)) continue
    seen.add(candidate)
    paths.push(candidate)
  }
  return paths
}

/**
 * Strip JS single-line and multi-line comments while preserving string and template literals,
 * so comments like `// .scratch/` cannot bypass static checks.
 *
 * @param {string} code - raw JS source.
 * @returns {string} comment-stripped JS source.
 */
function stripJsComments(code) {
  let out = ''
  let i = 0
  const len = code.length

  while (i < len) {
    const ch = code[i]
    const next = i + 1 < len ? code[i + 1] : ''

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      out += ch
      i += 1
      while (i < len) {
        const cur = code[i]
        out += cur
        i += 1
        if (cur === '\\' && i < len) {
          out += code[i]
          i += 1
          continue
        }
        if (cur === quote) break
      }
      continue
    }

    if (ch === '/' && next === '/') {
      i += 2
      while (i < len && code[i] !== '\n') i += 1
      continue
    }

    if (ch === '/' && next === '*') {
      i += 2
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) i += 1
      i = Math.min(len, i + 2)
      out += ' '
      continue
    }

    out += ch
    i += 1
  }

  return out
}

/**
 * Extract the balanced argument substring starting right after `(`.
 *
 * @param {string} code - comment-stripped source.
 * @param {number} openParenIndex - index of `(`.
 * @returns {string} interior of `(...)`.
 */
function extractCallArgList(code, openParenIndex) {
  let depth = 0
  let i = openParenIndex
  const len = code.length

  while (i < len) {
    const ch = code[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      i += 1
      while (i < len) {
        if (code[i] === '\\') {
          i += 2
          continue
        }
        if (code[i] === quote) {
          i += 1
          break
        }
        i += 1
      }
      continue
    }
    if (ch === '(') {
      depth += 1
    } else if (ch === ')') {
      depth -= 1
      if (depth === 0) {
        return code.slice(openParenIndex + 1, i)
      }
    }
    i += 1
  }
  return code.slice(openParenIndex + 1)
}

/**
 * Split a JS argument list at top-level commas.
 *
 * @param {string} argList - text inside `(...)`.
 * @returns {string[]} trimmed top-level arguments.
 */
function splitTopLevelArgs(argList) {
  const args = []
  let start = 0
  let paren = 0
  let bracket = 0
  let brace = 0
  let i = 0
  const len = argList.length

  while (i < len) {
    const ch = argList[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      i += 1
      while (i < len) {
        if (argList[i] === '\\') {
          i += 2
          continue
        }
        if (argList[i] === quote) {
          i += 1
          break
        }
        i += 1
      }
      continue
    }
    if (ch === '(') paren += 1
    else if (ch === ')') paren = Math.max(0, paren - 1)
    else if (ch === '[') bracket += 1
    else if (ch === ']') bracket = Math.max(0, bracket - 1)
    else if (ch === '{') brace += 1
    else if (ch === '}') brace = Math.max(0, brace - 1)
    else if (ch === ',' && paren === 0 && bracket === 0 && brace === 0) {
      args.push(argList.slice(start, i).trim())
      start = i + 1
    }
    i += 1
  }

  const tail = argList.slice(start).trim()
  if (tail.length > 0) args.push(tail)
  return args
}

/**
 * Unquote a simple single- or double-quoted JS string literal.
 *
 * @param {string} expr - trimmed JS expression.
 * @returns {string | undefined}
 */
function parseSimpleStringLiteral(expr) {
  if (expr.length < 2) return undefined
  const first = expr[0]
  const last = expr[expr.length - 1]
  if ((first !== "'" && first !== '"') || last !== first) return undefined
  const inner = expr.slice(1, -1)
  // Reject unescaped inner quotes (means it's a compound expression like `'a' + 'b'`).
  for (let i = 0; i < inner.length; i += 1) {
    if (inner[i] === '\\') {
      i += 1
      continue
    }
    if (inner[i] === first) return undefined
  }
  return inner.replace(/\\(.)/g, '$1')
}

/**
 * Check whether a string literal or template literal clearly points inside `.scratch/`
 * without `..` traversal.
 *
 * @param {string} raw - candidate path text.
 * @param {string | undefined} cwd - optional session working directory.
 * @returns {boolean}
 */
function isClearlyScratchText(raw, cwd) {
  if (typeof raw !== 'string' || raw.trim().length === 0) return false
  const normalized = raw.trim().replace(/\\/g, '/')
  if (/(?:^|\/)\.\.(?:\/|$)/.test(normalized)) return false
  if (isScratchControlPath(normalized, cwd)) return true
  // Also allow absolute or interpolated paths containing `/.scratch/<something>` with no `..`
  // when `cwd` was not provided to `inspectRunCodeWrite`.
  if (cwd === undefined) {
    return /(?:^|\/)\.scratch\/[^/\s][^]*$/.test(normalized)
  }
  return false
}

/**
 * Check whether a JS path expression is clearly confined to `.scratch/`.
 *
 * Resolves simple `const/let/var` bindings up to 3 hops deep.
 *
 * @param {string} expr - JS expression passed as a path argument.
 * @param {string} code - full comment-stripped source.
 * @param {string | undefined} cwd - optional session cwd.
 * @param {number} depth - recursion guard.
 * @returns {boolean}
 */
function isScratchPathExpression(expr, code, cwd, depth = 0) {
  if (typeof expr !== 'string' || depth > 3) return false
  const trimmed = expr.trim()
  if (trimmed.length === 0) return false

  // 1. Plain string literal: '.scratch/effort/anchor.md'
  const literal = parseSimpleStringLiteral(trimmed)
  if (literal !== undefined) {
    return isClearlyScratchText(literal, cwd)
  }

  // 2. Template literal: `${cwd}/.scratch/effort/anchor.md`
  if (trimmed.startsWith('`') && trimmed.endsWith('`') && trimmed.length >= 2) {
    const inner = trimmed.slice(1, -1).replace(/\\/g, '/')
    if (/(?:^|\/)\.\.(?:\/|$)/.test(inner)) return false
    return /(?:^|\/)\.scratch\/.+/.test(inner)
  }

  // 3. path.join(...) / path.resolve(...) / join(...) / resolve(...)
  const joinMatch = /^(?:[A-Za-z_$][\w$]*\.)?(?:join|resolve)\s*\(/.exec(trimmed)
  if (joinMatch !== null) {
    const openIdx = trimmed.indexOf('(')
    const callArgs = splitTopLevelArgs(extractCallArgList(trimmed, openIdx))
    let sawScratchSegment = false
    let hasTrailingAfterScratch = false

    for (let i = 0; i < callArgs.length; i += 1) {
      const part = callArgs[i]
      const strVal = parseSimpleStringLiteral(part)
      if (strVal !== undefined) {
        const norm = strVal.replace(/\\/g, '/')
        if (/(?:^|\/)\.\.(?:\/|$)/.test(norm)) return false
        if (norm === '.scratch' || norm === './.scratch') {
          sawScratchSegment = true
          if (i < callArgs.length - 1) hasTrailingAfterScratch = true
          continue
        }
        if (/(?:^|\/)\.scratch\/.+/.test(norm)) {
          sawScratchSegment = true
          hasTrailingAfterScratch = true
          continue
        }
      } else if (sawScratchSegment) {
        hasTrailingAfterScratch = true
      }
    }
    return sawScratchSegment && hasTrailingAfterScratch
  }

  // 4. Simple identifier bound earlier via `const|let|var <name> = <rhs>`
  if (/^[A-Za-z_$][\w$]*$/.test(trimmed)) {
    const bindingRe = new RegExp(`\\b(?:const|let|var)\\s+${trimmed}\\s*=\\s*([^;\\n]+)`, 'g')
    let lastRhs
    let m
    while ((m = bindingRe.exec(code)) !== null) {
      lastRhs = m[1].trim()
    }
    if (lastRhs !== undefined) {
      return isScratchPathExpression(lastRhs, code, cwd, depth + 1)
    }
  }

  return false
}

/**
 * Statically inspect a programmatic tool call (`run_code` or `cua_run_code`) for direct
 * Node filesystem write APIs.
 *
 * Allows normal control-plane programs (`tools.subagent`, `tools.send_message`,
 * `tools.team_task_*`, etc.), read-only or observe-only desktop programs, and ledger scripts
 * whose write targets are clearly confined to `.scratch/`. Blocks direct Node write API
 * calls targeting anything outside `.scratch/` or using unverified dynamic paths.
 *
 * CUA `cua_run_code` (native `lead-cordis`, and `lead-ptc` on 0.4.0-rc.2) is scanned by the
 * same rules so the same write payload cannot bypass the `run_code` check. Raw `tools.cua`
 * (0.4.1+ `lead-ptc`) does not carry a JS program and never reaches this inspection.
 *
 * @param {string} code - JS/TS program text from `run_code` or `cua_run_code`.
 * @param {string | undefined} [cwd] - optional session working directory.
 * @param {string} [toolName] - tool that carried the program (`run_code` by default).
 * @returns {{ blocked: boolean, apis: string[], reason?: string }}
 */
export function inspectRunCodeWrite(code, cwd, toolName = 'run_code') {
  const label = typeof toolName === 'string' && toolName.trim().length > 0 ? toolName.trim() : 'run_code'
  if (typeof code !== 'string' || code.trim().length === 0) {
    return { blocked: false, apis: [] }
  }

  const stripped = stripJsComments(code)
  const callRe = new RegExp(
    `(?:(?:\\.|^|[^A-Za-z0-9_$])(${NODE_WRITE_API_PATTERN})|\\[\\s*['"\`](${NODE_WRITE_API_PATTERN})['"\`]\\s*\\])\\s*\\(`,
    'g',
  )

  const blockedApis = []
  const seenBlocked = new Set()
  let match

  while ((match = callRe.exec(stripped)) !== null) {
    const api = match[1] ?? match[2]
    const openParenIndex = match.index + match[0].lastIndexOf('(')
    const argList = extractCallArgList(stripped, openParenIndex)
    const args = splitTopLevelArgs(argList)

    // `rename` / `renameSync` mutate both source and destination paths.
    const pathArgIndices = api === 'rename' || api === 'renameSync' ? [0, 1] : [0]
    const allScratch = pathArgIndices.every((idx) => {
      const expr = args[idx]
      return expr !== undefined && isScratchPathExpression(expr, stripped, cwd)
    })

    if (!allScratch && !seenBlocked.has(api)) {
      seenBlocked.add(api)
      blockedApis.push(api)
    }
  }

  if (blockedApis.length === 0) {
    return { blocked: false, apis: [] }
  }

  return {
    blocked: true,
    apis: blockedApis,
    reason: `Lead 根会话禁止在 ${label} 中直接调用 Node 写盘 API（${blockedApis.join('、')}）修改 .scratch/ 以外的文件。请把代码和文件改动派给执行成员完成。`,
  }
}

/**
 * Resolve the working directory associated with a tool execution's agent.
 *
 * @param {unknown} execution
 * @returns {string | undefined}
 */
function cwdOfExecution(execution) {
  const agent = execution?.agent
  const sessionCwd = agent?.session?.header?.cwd
  if (typeof sessionCwd === 'string' && sessionCwd.length > 0) return sessionCwd
  if (typeof agent?.cwd === 'string' && agent.cwd.length > 0) return agent.cwd
  return undefined
}

/**
 * Create a monotonic DSH `ToolGuard` that prevents a Lead root session from
 * directly mutating business files while allowing `.scratch/` ledgers.
 *
 * @param {{ isLeadRoot: (agent: unknown) => boolean }} options
 * @returns {(execution: Readonly<Record<string, unknown>>) => string | undefined}
 */
export function createLeadWriteGuard({ isLeadRoot } = {}) {
  return function leadWriteGuard(execution) {
    if (typeof isLeadRoot !== 'function') return undefined

    let leadRoot = false
    try {
      leadRoot = isLeadRoot(execution?.agent) === true
    } catch {
      return undefined
    }
    if (!leadRoot) return undefined

    const toolName = typeof execution?.name === 'string' ? execution.name : ''
    const args = execution?.arguments && typeof execution.arguments === 'object' ? execution.arguments : {}
    const cwd = cwdOfExecution(execution)

    if (FILE_WRITE_TOOLS.has(toolName)) {
      const targetPath = args.file_path ?? args.path
      if (typeof targetPath !== 'string' || !isScratchControlPath(targetPath, cwd)) {
        const shown = typeof targetPath === 'string' && targetPath.trim().length > 0 ? targetPath : '<未提供>'
        return `Lead 根会话禁止直接修改业务文件（工具：${toolName}，路径：${shown}）。Lead 仅允许维护 .scratch/ 下的控制面台账，请派执行成员完成业务文件修改。`
      }
      return undefined
    }

    if (toolName === 'apply_patch') {
      const patchText = args.input ?? args.patch
      const touched = extractPatchPaths(typeof patchText === 'string' ? patchText : '')
      if (touched.length === 0) {
        return 'Lead 根会话禁止执行未解析出目标路径的 apply_patch。Lead 仅允许维护 .scratch/ 下的控制面台账，请派执行成员执行补丁修改。'
      }
      const disallowed = touched.filter((p) => !isScratchControlPath(p, cwd))
      if (disallowed.length > 0) {
        return `Lead 根会话禁止通过 apply_patch 修改 .scratch/ 以外的文件（违规路径：${disallowed.join('、')}）。请派执行成员完成业务文件修改。`
      }
      return undefined
    }

    if (PROGRAM_WRITE_TOOLS.has(toolName)) {
      const code = typeof args.code === 'string' ? args.code : (typeof args.program === 'string' ? args.program : '')
      const inspection = inspectRunCodeWrite(code, cwd, toolName)
      if (inspection.blocked) {
        return inspection.reason
      }
      return undefined
    }

    // `bash` / `pwsh` and read/control tools are intentionally allowed.
    return undefined
  }
}

/**
 * Install the Lead write guard onto `ctx.tools` via `ctx.inject(['tools'], ...)`.
 *
 * @param {any} ctx - Cordis plugin context.
 * @param {{ isLeadRoot: (agent: unknown) => boolean, warn?: (msg: string) => void }} options
 * @returns {(() => void) | undefined}
 */
export function installLeadWriteGuard(ctx, { isLeadRoot, warn } = {}) {
  const reportWarn = typeof warn === 'function' ? warn : () => {}
  if (typeof ctx?.inject !== 'function') {
    reportWarn('[lead-mode] ctx.inject 不可用，未能安装 Lead 写守卫。')
    return undefined
  }
  const guard = createLeadWriteGuard({ isLeadRoot })
  return ctx.inject(['tools'], (toolsCtx) => {
    if (typeof toolsCtx?.tools?.guard !== 'function') {
      reportWarn('[lead-mode] tools.guard 不可用，Lead 写守卫跳过注册。')
      return
    }
    toolsCtx.tools.guard(guard)
  })
}
