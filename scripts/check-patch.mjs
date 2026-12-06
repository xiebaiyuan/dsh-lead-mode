#!/usr/bin/env node
// CI 用：确认 cordis.patch.yml 在宿主方言下能解析，且结构符合预期。
//
// 宿主自己的解析器在 app.asar 里，测试进程拿不到。这里用零依赖的
// test/support/yaml-lite.mjs，语义与宿主一致（含 `!!js` → __jsExpr）。

import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { LEAD_ROLE_SECTION } from '../lib/index.js'
import { isJsExpr, parseYamlLite } from '../test/support/yaml-lite.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const patchPath = resolve(repoRoot, 'cordis.patch.yml')

const text = await readFile(patchPath, 'utf8')
const doc = parseYamlLite(text)

if (!Array.isArray(doc)) {
  throw new Error('cordis.patch.yml 顶层必须是数组')
}

const entries = doc.flatMap((layer) => layer?.insert ?? [])
if (entries.length === 0) {
  throw new Error('cordis.patch.yml 没有任何 insert 行')
}

// 两个预置：lead-ptc 与 lead-cordis（创造）。少一个或多一个都要红，
// 因为 lib/index.js 的 /lead-mode 报告和 README 都按两个来写。
const EXPECTED_PRESET_IDS = ['lead-ptc', 'lead-cordis']
const EXPECTED_CHILD_PRESETS = {
  'lead-ptc': 'ptc',
  'lead-cordis': 'cordis',
}
const EXPECTED_PTC_DUAL_VERSION_ROWS = [
  ['tool-registry-ptc', '@deepseek-ai/dsh-tool-registry-ptc'],
  ['tool-executor-ptc', '@deepseek-ai/dsh-tool-executor-ptc'],
  ['tool-document', '@deepseek-ai/dsh-tool-document'],
  ['tool-office', '@deepseek-ai/dsh-tool-office'],
]

function unquoteYamlJsExpr(expr) {
  if (expr.length >= 2 && expr[0] === '"' && expr[expr.length - 1] === '"') {
    return expr.slice(1, -1).replaceAll('\\"', '"')
  }
  if (expr.length >= 2 && expr[0] === "'" && expr[expr.length - 1] === "'") {
    return expr.slice(1, -1).replaceAll("''", "'")
  }
  return expr
}

const presets = entries.filter((e) => e.name === '@deepseek-ai/dsh-agent-preset')
if (presets.length !== EXPECTED_PRESET_IDS.length) {
  throw new Error(
    `期望 ${EXPECTED_PRESET_IDS.length} 行 @deepseek-ai/dsh-agent-preset，实际 ${presets.length} 行`,
  )
}

if (typeof LEAD_ROLE_SECTION !== 'string' || LEAD_ROLE_SECTION.trim().length === 0) {
  throw new Error('lib/index.js 的 LEAD_ROLE_SECTION 缺失或为空')
}
if (LEAD_ROLE_SECTION.trim().length >= 480) {
  throw new Error(`LEAD_ROLE_SECTION 有 ${LEAD_ROLE_SECTION.trim().length} 字；上限 479 字，到 480 就报错`)
}

const summary = []
for (const preset of presets) {
  const id = preset.config?.id
  if (typeof id !== 'string' || id.length === 0) {
    throw new Error(`有一行 preset 的 config.id 缺失：${JSON.stringify(preset.id)}`)
  }
  if (!EXPECTED_PRESET_IDS.includes(id)) {
    throw new Error(`预置 id ${id} 不在预期清单里：${EXPECTED_PRESET_IDS.join(', ')}`)
  }

  const plugins = preset.config?.plugins
  if (!Array.isArray(plugins) || plugins.length === 0) {
    throw new Error(`${id} 的 config.plugins 缺失或为空`)
  }

  const ids = plugins.map((p) => p.id)
  const duplicates = ids.filter((rowId, i) => ids.indexOf(rowId) !== i)
  if (duplicates.length > 0) {
    throw new Error(`${id} 里行 id 重复：${duplicates.join(', ')}`)
  }

  const personas = plugins.filter((p) => p.name === '@deepseek-ai/dsh-persona')
  if (personas.length !== 1) {
    throw new Error(`${id} 期望 1 行 @deepseek-ai/dsh-persona，实际 ${personas.length} 行`)
  }

  const prefix = personas[0].config?.prefix
  if (typeof prefix !== 'string' || prefix.trim().length === 0) {
    throw new Error(`${id} 的 persona.config.prefix 缺失或为空`)
  }

  const delegation = plugins.find((p) => p.id === 'delegation')
  const toolSubagent = Array.isArray(delegation?.config)
    ? delegation.config.find((p) => p.id === 'tool-subagent')
    : undefined
  if (toolSubagent?.config?.agentPreset !== EXPECTED_CHILD_PRESETS[id]) {
    throw new Error(
      `${id} 的 delegation.tool-subagent.config.agentPreset 期望 ${EXPECTED_CHILD_PRESETS[id]}，实际 ${JSON.stringify(toolSubagent?.config?.agentPreset)}`,
    )
  }

  if (id === 'lead-ptc') {
    for (const [rowId, pkgName] of EXPECTED_PTC_DUAL_VERSION_ROWS) {
      const row = plugins.find((p) => p.id === rowId)
      if (!row) {
        throw new Error(`${id} 缺少双版本条件行 ${rowId}`)
      }
      if (row.name !== pkgName) {
        throw new Error(`${id} 的 ${rowId} 包名期望 ${pkgName}，实际 ${JSON.stringify(row.name)}`)
      }
      if (!isJsExpr(row.disabled)) {
        throw new Error(`${id} 的 ${rowId} 必须带 !!js disabled 条件表达式`)
      }
      const source = unquoteYamlJsExpr(row.disabled.__jsExpr)
      new Function('ctx', `return (${source})`)
    }
  }

  const order = preset.config?.order
  if (typeof order !== 'number') {
    throw new Error(`${id} 缺少数字类型的 order`)
  }

  summary.push(`${id}(order ${order}) 有 ${plugins.length} 个子行`)
}

const seen = new Set(presets.map((p) => p.config.id))
for (const id of EXPECTED_PRESET_IDS) {
  if (!seen.has(id)) throw new Error(`缺少预置 ${id}`)
}

console.log(`patch OK: ${entries.length} 行 insert；${summary.join('；')}；LEAD_ROLE_SECTION ${LEAD_ROLE_SECTION.trim().length} 字`)
