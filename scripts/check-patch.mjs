#!/usr/bin/env node
// CI 用：确认 cordis.patch.yml 在宿主方言下能解析，且结构符合 0.4.x 预期。
//
// 宿主自己的解析器在 app.asar 里，测试进程拿不到。这里用零依赖的
// test/support/yaml-lite.mjs，语义与宿主一致（含 `!!js` → __jsExpr）。
//
// 目标宿主：DSH ^0.4.0-rc.2 || ^0.4.1-alpha.1。lead-ptc 镜像 0.4.1-alpha.1 官方
// ptc（29 个顶层行），lead-cordis 重基线到官方 standard（28 个顶层行）；两预置都
// 删掉了 delegation 组壳与已移除的 workflow-ptc/tool-workflow 行，subagent 三行
// 提到顶层。tool-cua 是唯一带包存在性条件的行（0.4.0-rc.2 无该包，0.4.1 有）。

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

// 两个预置：lead-ptc 与 lead-cordis（0.4.x 传统模式/原创造）。少一个或多一个都要红，
// 因为 lib/index.js 的 /lead-mode 报告和 README 都按两个来写。
const EXPECTED_PRESET_IDS = ['lead-ptc', 'lead-cordis']
const EXPECTED_CHILD_PRESETS = {
  'lead-ptc': 'ptc',
  'lead-cordis': 'standard',
}
const EXPECTED_CUA_EXPOSED_TOOLS = {
  'lead-ptc': 'cua',
  'lead-cordis': 'cua_run_code',
}
const EXPECTED_TOP_LEVEL_ROW_COUNTS = {
  'lead-ptc': 29,
  'lead-cordis': 28,
}
const EXPECTED_ORDERS = {
  'lead-ptc': 6,
  'lead-cordis': 7,
}
// 0.4.x 已删除这些行/组：delegation 组壳、workflow 两行、旧 ≤0.2.2 兼容探针行。
const FORBIDDEN_ROW_IDS = [
  'delegation',
  'workflow-ptc',
  'tool-workflow',
  'tool-executor-ptc',
  'tool-office',
]
const REQUIRED_ROW_NAMES = {
  'progress-updates': '@deepseek-ai/dsh-progress-updates',
  'tool-cua': '@deepseek-ai/dsh-tool-cua',
  'tool-cordis': '@deepseek-ai/dsh-tool-cordis',
  'tool-document': '@deepseek-ai/dsh-tool-document',
  'skill-filesystem': '@deepseek-ai/dsh-skill-filesystem',
}

function unquoteYamlJsExpr(expr) {
  if (expr.length >= 2 && expr[0] === '"' && expr[expr.length - 1] === '"') {
    return expr.slice(1, -1).replaceAll('\\"', '"')
  }
  if (expr.length >= 2 && expr[0] === "'" && expr[expr.length - 1] === "'") {
    return expr.slice(1, -1).replaceAll("''", "'")
  }
  return expr
}

/** 把一条预置的插件行摊平（组行连同子行），用于检查隐藏行。 */
function flatten(plugins, acc = []) {
  for (const row of plugins ?? []) {
    acc.push(row)
    if (row.group) flatten(row.config, acc)
  }
  return acc
}

const presets = entries.filter((e) => e.name === '@deepseek-ai/dsh-agent-preset')
if (presets.length !== EXPECTED_PRESET_IDS.length) {
  throw new Error(
    `期望 ${EXPECTED_PRESET_IDS.length} 行 @deepseek-ai/dsh-agent-preset，实际 ${presets.length} 行`,
  )
}

const hostRow = entries.find((entry) => entry.id === 'dsh-lead-mode')
if (hostRow === undefined) {
  throw new Error('缺少 host 半边行 id: dsh-lead-mode')
}
if (hostRow.name !== 'dsh-lead-mode') {
  throw new Error(`host 半边行 name 期望 dsh-lead-mode，实际 ${JSON.stringify(hostRow.name)}`)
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
  if (plugins.length !== EXPECTED_TOP_LEVEL_ROW_COUNTS[id]) {
    throw new Error(`${id} 期望 ${EXPECTED_TOP_LEVEL_ROW_COUNTS[id]} 个顶层子行，实际 ${plugins.length} 行`)
  }

  const allRows = flatten(plugins)
  const allIds = allRows.map((p) => p.id)
  const duplicates = allIds.filter((rowId, i) => allIds.indexOf(rowId) !== i)
  if (duplicates.length > 0) {
    throw new Error(`${id} 里行 id 重复：${duplicates.join(', ')}`)
  }

  const forbidden = allRows.filter((p) => FORBIDDEN_ROW_IDS.includes(p.id))
  if (forbidden.length > 0) {
    throw new Error(`${id} 仍含 0.4.x 已删除的旧行：${forbidden.map((p) => p.id).join(', ')}`)
  }

  const personas = allRows.filter((p) => p.name === '@deepseek-ai/dsh-persona')
  if (personas.length !== 1) {
    throw new Error(`${id} 期望 1 行 @deepseek-ai/dsh-persona，实际 ${personas.length} 行`)
  }
  const prefix = personas[0].config?.prefix
  if (typeof prefix !== 'string' || prefix.trim().length === 0) {
    throw new Error(`${id} 的 persona.config.prefix 缺失或为空`)
  }

  // 0.4.x 把 subagent 三行提到顶层，不再套 delegation 组壳。
  const toolSubagent = plugins.find((p) => p.id === 'tool-subagent')
  if (toolSubagent === undefined) {
    throw new Error(`${id} 顶层缺少 tool-subagent 行（0.4.x 已不再有 delegation 组壳）`)
  }
  for (const rowId of ['tool-subagent-control', 'tool-subagent-fork']) {
    if (!plugins.some((p) => p.id === rowId)) {
      throw new Error(`${id} 顶层缺少 ${rowId} 行`)
    }
  }
  if (toolSubagent.config?.agentPreset !== EXPECTED_CHILD_PRESETS[id]) {
    throw new Error(
      `${id} 的 tool-subagent.config.agentPreset 期望 ${EXPECTED_CHILD_PRESETS[id]}，实际 ${JSON.stringify(toolSubagent.config?.agentPreset)}`,
    )
  }

  for (const [rowId, pkgName] of Object.entries(REQUIRED_ROW_NAMES)) {
    const row = plugins.find((p) => p.id === rowId)
    if (row === undefined) {
      throw new Error(`${id} 顶层缺少 ${rowId} 行`)
    }
    if (row.name !== pkgName) {
      throw new Error(`${id} 的 ${rowId} 包名期望 ${pkgName}，实际 ${JSON.stringify(row.name)}`)
    }
  }

  // skill-filesystem 必须整段省略 config（customSkillDirs 在外部包里解析不到宿主包）。
  const skillFs = plugins.find((p) => p.id === 'skill-filesystem')
  if (skillFs.config !== undefined) {
    throw new Error(`${id} 的 skill-filesystem 不能带 config（customSkillDirs 会导致外部包加载失败）`)
  }

  // tool-cua：每预置都存在、exposedTool 正确、disabled 是可编译的 !!js 包存在性条件。
  const toolCua = plugins.find((p) => p.id === 'tool-cua')
  if (toolCua.config?.exposedTool !== EXPECTED_CUA_EXPOSED_TOOLS[id]) {
    throw new Error(
      `${id} 的 tool-cua.config.exposedTool 期望 ${EXPECTED_CUA_EXPOSED_TOOLS[id]}，实际 ${JSON.stringify(toolCua.config?.exposedTool)}`,
    )
  }
  if (!isJsExpr(toolCua.disabled)) {
    throw new Error(`${id} 的 tool-cua 必须带 !!js disabled 包存在性条件表达式`)
  }
  const cuaSource = unquoteYamlJsExpr(toolCua.disabled.__jsExpr)
  if (!cuaSource.includes("'@deepseek-ai/dsh-tool-cua'")) {
    throw new Error(`${id} 的 tool-cua disabled 条件必须探测 @deepseek-ai/dsh-tool-cua 包`)
  }
  new Function('ctx', `return (${cuaSource})`)

  // lead-ptc 有 tool-registry-ptc（PTC 专用）；lead-cordis 重基线 standard 后没有。
  const registryPtc = plugins.find((p) => p.id === 'tool-registry-ptc')
  if (id === 'lead-ptc') {
    if (registryPtc === undefined) {
      throw new Error('lead-ptc 缺少 tool-registry-ptc 行')
    }
    if (registryPtc.name !== '@deepseek-ai/dsh-tool-registry-ptc') {
      throw new Error(`lead-ptc 的 tool-registry-ptc 包名期望 @deepseek-ai/dsh-tool-registry-ptc，实际 ${JSON.stringify(registryPtc.name)}`)
    }
  } else if (registryPtc !== undefined) {
    throw new Error('lead-cordis 重基线 standard 后不应再有 tool-registry-ptc 行')
  }

  // Lead 根不给插件市场工具：两预置都保持 disabled: true（lead-cordis 与 0.4.1 官方
  // standard 一致；lead-ptc 是相对 0.4.1 官方 ptc 的有意差异，对齐 0.4.0-rc.2 官方）。
  const market = plugins.find((p) => p.id === 'tool-plugin-market')
  if (market === undefined || market.disabled !== true) {
    throw new Error(`${id} 的 tool-plugin-market 必须保持 disabled: true（Lead 根不给市场工具）`)
  }

  const order = preset.config?.order
  if (typeof order !== 'number') {
    throw new Error(`${id} 缺少数字类型的 order`)
  }
  if (order !== EXPECTED_ORDERS[id]) {
    throw new Error(`${id} 的 order 期望 ${EXPECTED_ORDERS[id]}，实际 ${order}`)
  }

  summary.push(`${id}(order ${order}) 有 ${plugins.length} 个顶层子行`)
}

const seen = new Set(presets.map((p) => p.config.id))
for (const id of EXPECTED_PRESET_IDS) {
  if (!seen.has(id)) throw new Error(`缺少预置 ${id}`)
}

console.log(`patch OK: ${entries.length} 行 insert；${summary.join('；')}；LEAD_ROLE_SECTION ${LEAD_ROLE_SECTION.trim().length} 字`)
