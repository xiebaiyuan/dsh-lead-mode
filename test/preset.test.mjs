// 预置结构与 Lead 角色段断言。
//
// 1. 两个额外预置（lead-ptc 与 lead-cordis）以 0.4.1-alpha.1 官方 web-app 预置为基线：
//    - lead-ptc 镜像官方 ptc（29 个顶层行），只允许以下契约差异：
//      · skill-filesystem 整段省略 config（customSkillDirs 依赖 baseUrl 解析宿主包，
//        外部包会抛错）；
//      · tool-subagent.config 增加 agentPreset: ptc，让 spawn 成员直接跑官方 ptc；
//      · tool-cua 保留 exposedTool: cua，并加包存在性 disabled（0.4.1 启用、
//        0.4.0-rc.2 禁用；rc.2 的 CUA 仍由旧自动注册提供）；
//      · tool-plugin-market 保持 disabled: true（相对 0.4.1 官方 ptc 的有意差异，
//        对齐 0.4.0-rc.2 官方，Lead 根不给市场工具）。
//    - lead-cordis 保留自定义 loader id / config id / 显示名 `Lead · 创造`，
//      重基线为官方 standard（28 个顶层行），只允许：
//      · skill-filesystem 整段省略 config；
//      · tool-subagent.config 增加 agentPreset: standard（0.4.1 起内置 cordis 已移除）；
//      · tool-cua 保留 exposedTool: cua_run_code + 包存在性 disabled；
//      · 不抄 standard 的 availability: legacy（自定义预置默认可见）。
//    两预置都删除旧 delegation 组壳与 workflow-ptc / tool-workflow 行，subagent 三行
//    提为顶层；不写 executionMode / scriptPersistence / replScoped。
// 2. Lead 指挥指令（LEAD_ROLE_SECTION）改由 lib/index.js 通过 systemPrompt.section
//    按「lead-* 预置 + 根 Agent」动态注入，因此不再出现在静态 persona 里。

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { LEAD_ROLE_SECTION, TEAMMATE_CLOSING_SECTION } from '../lib/index.js'
import { isJsExpr, parseYamlLite } from './support/yaml-lite.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const patchPath = resolve(repoRoot, 'cordis.patch.yml')
const ptcFixturePath = resolve(repoRoot, 'test/fixtures/ptc-preset.yml')
const standardFixturePath = resolve(repoRoot, 'test/fixtures/standard-preset.yml')

/** 官方 profile 包的版本。skill 的老宿主退回命令文本要带，防止被改成裸包名。 */
const TEAM_VERSION = '0.2.2-rc.1'

/** Team 运行时的三个包。它们属宿主平面，不该出现在本插件的 patch 里。 */
const TEAM_RUNTIME_PACKAGES = [
  '@deepseek-ai/dsh-experimental-agent-team',
  '@deepseek-ai/dsh-experimental-tool-agent-team',
  '@deepseek-ai/dsh-experimental-client-ui-agent-team',
]

/** 0.4.x 已删除的旧行：delegation 组壳、workflow 两行、旧 ≤0.2.2 兼容探针行。 */
const FORBIDDEN_LEGACY_IDS = [
  'delegation',
  'workflow-ptc',
  'tool-workflow',
  'tool-executor-ptc',
  'tool-office',
]

/** 0.4.x 提到顶层的三行 subagent 相关行。 */
const TOP_LEVEL_SUBAGENT_ROWS = ['tool-subagent-control', 'tool-subagent', 'tool-subagent-fork']

/** 旧 PTC 配置键，已从宿主移除，行里不该写。 */
const FORBIDDEN_PTC_CONFIG_KEYS = ['executionMode', 'scriptPersistence', 'replScoped']

/**
 * 两个预置各自的期望值，外加要对照的官方 fixture 与豁免行。
 *
 * `skip` 里的行走专门断言（只允许契约列出的差异）：
 * - `skill-filesystem` 整段不带 config（省略 customSkillDirs）；
 * - `tool-subagent` 仅在 config 多出 `agentPreset`；
 * - `tool-cua` 保留官方 `exposedTool`，另加包存在性 disabled 条件；
 * - `lead-ptc` 的 `tool-plugin-market` 为 `disabled: true`（区别于 0.4.1 官方 ptc 条件）。
 */
const PRESETS = [
  {
    loaderId: 'preset-lead-ptc',
    id: 'lead-ptc',
    name: 'Lead · PTC',
    order: 6,
    fixture: ptcFixturePath,
    childPreset: 'ptc',
    cuaExposedTool: 'cua',
    expectedRows: 29,
    skip: ['skill-filesystem', 'tool-cua', 'tool-subagent', 'tool-plugin-market'],
    descriptionIncludes: ['仅 run_code 可直调', 'tools.cua', '官方 ptc'],
  },
  {
    loaderId: 'preset-lead-cordis',
    id: 'lead-cordis',
    name: 'Lead · 创造',
    order: 7,
    fixture: standardFixturePath,
    childPreset: 'standard',
    cuaExposedTool: 'cua_run_code',
    expectedRows: 28,
    skip: ['skill-filesystem', 'tool-cua', 'tool-subagent'],
    descriptionIncludes: ['传统模式', 'cua_run_code', '官方 standard'],
  },
]

function extractJsExpr(node, label) {
  assert.ok(isJsExpr(node), `${label} 必须是 !!js 表达式`)
  const raw = node.__jsExpr
  if (raw.length >= 2 && raw[0] === '"' && raw[raw.length - 1] === '"') {
    return raw.slice(1, -1).replaceAll('\\"', '"')
  }
  if (raw.length >= 2 && raw[0] === "'" && raw[raw.length - 1] === "'") {
    return raw.slice(1, -1).replaceAll("''", "'")
  }
  return raw
}

/** 把一条 insert 里的插件行摊平，组行连同子行一起返回。 */
function flatten(plugins, acc = []) {
  for (const row of plugins ?? []) {
    acc.push(row)
    if (row.group) flatten(row.config, acc)
  }
  return acc
}

/** 递归收集一个 JSON 值里出现过的所有对象键。 */
function collectKeys(value, acc = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, acc)
  } else if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (key === '__jsExpr') continue
      acc.add(key)
      collectKeys(child, acc)
    }
  }
  return acc
}

async function loadPatch() {
  const doc = parseYamlLite(await readFile(patchPath, 'utf8'))
  assert.ok(Array.isArray(doc), 'cordis.patch.yml 顶层必须是数组')
  return doc
}

function findLeadPresets(doc) {
  const entries = doc.flatMap((layer) => layer?.insert ?? [])
  const presets = entries.filter((entry) => entry.name === '@deepseek-ai/dsh-agent-preset')
  assert.equal(presets.length, PRESETS.length, `期望恰好 ${PRESETS.length} 行 @deepseek-ai/dsh-agent-preset`)
  const byId = new Map(presets.map((preset) => [preset.config?.id, preset]))
  for (const expected of PRESETS) {
    assert.ok(byId.has(expected.id), `缺少 config.id=${expected.id} 的预置行`)
  }
  return { byId, entries }
}

/** 读出官方 fixture 里那条 preset 行的 plugins。 */
async function loadFixturePlugins(path) {
  const doc = parseYamlLite(await readFile(path, 'utf8'))
  return doc[0].insert[0].config.plugins
}

test('fixtures 是 0.4.1-alpha.1 官方预置：ptc 29 行 / standard 28 行，含 0.4.1 新行', async () => {
  const ptcPlugins = await loadFixturePlugins(ptcFixturePath)
  const standardPlugins = await loadFixturePlugins(standardFixturePath)
  assert.equal(ptcPlugins.length, 29, 'ptc fixture 应为 0.4.1 官方 29 个顶层行')
  assert.equal(standardPlugins.length, 28, 'standard fixture 应为 0.4.1 官方 28 个顶层行')

  const ptcById = new Map(ptcPlugins.map((row) => [row.id, row]))
  const standardById = new Map(standardPlugins.map((row) => [row.id, row]))
  for (const [label, byId] of [
    ['ptc', ptcById],
    ['standard', standardById],
  ]) {
    for (const id of ['progress-updates', 'tool-cua', 'tool-cordis', 'tool-document']) {
      assert.ok(byId.has(id), `${label} fixture 应含 0.4.1 行 ${id}`)
    }
    assert.ok(byId.has('tool-subagent'), `${label} fixture 应有顶层 tool-subagent`)
    assert.ok(!byId.has('delegation'), `${label} fixture 不应再有 delegation 组壳`)
    assert.ok(!byId.has('workflow-ptc') && !byId.has('tool-workflow'), `${label} fixture 不应再有 workflow 行`)
  }
  assert.equal(ptcById.get('tool-cua').config?.exposedTool, 'cua', '官方 ptc 的 tool-cua 暴露 cua')
  assert.equal(standardById.get('tool-cua').config?.exposedTool, 'cua_run_code', '官方 standard 的 tool-cua 暴露 cua_run_code')
  assert.equal(standardById.get('tool-plugin-market').disabled, true, '官方 standard 的 tool-plugin-market 为 disabled: true')
  assert.equal(standardById.get('progress-updates').config, undefined)
  // standard 的 legacy 可见性标记只属于官方行，lead-cordis 不应照抄（下一段测试断言）。
  const standardConfig = parseYamlLite(await readFile(standardFixturePath, 'utf8'))[0].insert[0].config
  assert.equal(standardConfig.availability, 'legacy', '0.4.1 官方 standard 带 availability: legacy')
})

test('两个 agent-preset 行都在，loader id / config id / name / order / description 对齐 0.4.1 基线', async () => {
  const { byId } = findLeadPresets(await loadPatch())
  for (const expected of PRESETS) {
    const preset = byId.get(expected.id)
    assert.equal(preset.id, expected.loaderId, `${expected.id} 的 loader id 要保留自定义 preset-* 命名`)
    assert.equal(preset.config.id, expected.id, 'config.id 是会话保存的预置标识，必须保持稳定')
    assert.equal(preset.config.name, expected.name)
    assert.equal(preset.config.order, expected.order)
    assert.ok(!Object.hasOwn(preset.config, 'availability'), `${expected.id} 不能写 availability：自定义预置要默认可见`)
    assert.equal(typeof preset.config.description, 'string', `${expected.id} 要有 description`)
    assert.ok(preset.config.description.trim().length > 0, `${expected.id} 的 description 不能为空`)
    for (const needle of expected.descriptionIncludes) {
      assert.ok(
        preset.config.description.includes(needle),
        `${expected.id} 的 description 要写清 0.4 语义，缺「${needle}」：${preset.config.description}`,
      )
    }
  }
  const orders = PRESETS.map((preset) => byId.get(preset.id).config.order)
  assert.equal(new Set(orders).size, orders.length, '两个预置的 order 不能撞车')
  // 0.4.1 官方 order: ptc 1 / chat 2 / standard 3（legacy）/ minimal 4；0.4.0-rc.2 还有 cordis 5。
  // 自定义 Lead 预置 6/7 排在它们后面且互不撞号。
  assert.deepEqual(orders.slice().sort((a, b) => a - b), [6, 7], '预置顺序要排在官方预置之后')
})

test('patch 里有本插件自己的 host 半边行', async () => {
  const pkg = JSON.parse(await readFile(resolve(repoRoot, 'package.json'), 'utf8'))
  const { entries } = findLeadPresets(await loadPatch())
  const selfRows = entries.filter((entry) => entry.name === pkg.name)
  assert.equal(selfRows.length, 1, `期望 1 行 name=${pkg.name} 的 host 半边`)
  assert.equal(selfRows[0].id, pkg.name, 'host 半边行的 id 与包名一致')
})

test('两个预置里 persona 各恰好一次，保持官方英文基线不被静态 Lead 人设污染', async () => {
  const { byId } = findLeadPresets(await loadPatch())
  for (const expected of PRESETS) {
    const preset = byId.get(expected.id)
    const personas = preset.config.plugins.filter((row) => row.name === '@deepseek-ai/dsh-persona')
    assert.equal(personas.length, 1, `${expected.id} 顶层 persona 必须恰好 1 行`)
    const all = flatten(preset.config.plugins)
    assert.equal(
      all.filter((row) => row.name === '@deepseek-ai/dsh-persona').length,
      1,
      `${expected.id} 整棵树里 persona 必须恰好 1 行`,
    )
    const prefix = personas[0].config?.prefix ?? ''
    assert.ok(prefix.includes('You are a coding agent powered by the {{model}} model.'), `${expected.id} 保持官方英文 persona 基线`)
    assert.ok(!prefix.includes('不自己写代码'), `${expected.id} 的静态 persona 不能再写 Lead 禁写人设`)
  }
})

test('LEAD_ROLE_SECTION 只留短指针：判定 + 停手 + 派活规矩，不带完整安装命令', () => {
  const prefix = LEAD_ROLE_SECTION
  assert.equal(typeof prefix, 'string', 'LEAD_ROLE_SECTION 必须是字符串')
  assert.ok(prefix.trim().length > 0, 'LEAD_ROLE_SECTION 不能为空')

  assert.ok(prefix.includes('lead-mode'), 'LEAD_ROLE_SECTION 要指向 lead-mode skill 或命令')
  assert.ok(prefix.includes('team_task_'), 'LEAD_ROLE_SECTION 要给出缺工具的判据')
  assert.ok(prefix.includes('Agent Teams'), 'LEAD_ROLE_SECTION 必须提到 Agent Teams')
  assert.ok(prefix.includes('/lead-mode'), 'LEAD_ROLE_SECTION 要让用户去敲 /lead-mode')
  assert.ok(prefix.includes('list_subagent_models'), 'LEAD_ROLE_SECTION 要指定派活时从可选清单选模型')
  assert.ok(prefix.includes('provider/model'), 'LEAD_ROLE_SECTION 要写明挑的是 provider/model 这一对')

  assert.ok(prefix.includes('只做决策'), 'LEAD_ROLE_SECTION 要写明 Lead 只做决策')
  assert.ok(prefix.includes('不自己写代码'), 'LEAD_ROLE_SECTION 要写明 Lead 不自己写代码')
  assert.ok(prefix.includes('帮用户完善需求定方案'), 'LEAD_ROLE_SECTION 要写明 Lead 帮用户完善需求定方案')
  assert.ok(prefix.includes('除需求方案讨论与极简单提问外，其余查仓执行一律派成员（拿不准就派）'), 'LEAD_ROLE_SECTION 要锁定除需求方案讨论与极简单提问外一律派成员')
  assert.ok(prefix.includes('简单操作不确认'), 'LEAD_ROLE_SECTION 要写明简单操作不确认')
  assert.ok(prefix.includes('复杂歧义/需用户认知/高风险再问'), 'LEAD_ROLE_SECTION 要写明仅复杂歧义/需用户认知/高风险再问')
  assert.ok(prefix.includes('每节点先陈述决策与动作'), 'LEAD_ROLE_SECTION 要写明每节点先陈述决策与动作')

  assert.ok(prefix.includes('判据要具体'), 'LEAD_ROLE_SECTION 要写明判据要具体')
  assert.ok(prefix.includes('不自己补位'), 'LEAD_ROLE_SECTION 要写明退回返工不自己补位')

  assert.ok(prefix.includes('派完活'), 'LEAD_ROLE_SECTION 要写明派完活就结束回合')
  assert.ok(prefix.includes('自动发消息唤醒'), 'LEAD_ROLE_SECTION 要写明成员完成自动发消息唤醒')
  assert.ok(prefix.includes('不 `wait_agent`'), 'LEAD_ROLE_SECTION 要直接禁掉 wait_agent')
  assert.ok(prefix.includes('不刷状态轮询'), 'LEAD_ROLE_SECTION 要明确禁止刷状态轮询')
  assert.ok(prefix.includes('send_message'), 'LEAD_ROLE_SECTION 要给出替代手段 send_message')

  assert.ok(prefix.includes('一次派完'), 'LEAD_ROLE_SECTION 要写明值得并行的活一次派完')
  assert.ok(prefix.includes('并行'), 'LEAD_ROLE_SECTION 的 skill 指针要带「并行」这一项')

  assert.ok(!prefix.includes('dsh plugin'), 'LEAD_ROLE_SECTION 不该再带完整安装命令')
  assert.ok(!prefix.includes('0.1.5-alpha.2'), 'LEAD_ROLE_SECTION 不该再带 dist-tag 说明')
  assert.ok(!prefix.includes('spawn_teammate'), 'LEAD_ROLE_SECTION 不该再写两代工具的逐个参数')
  assert.ok(
    prefix.trim().length < 480,
    `LEAD_ROLE_SECTION 是根会话常驻段，必须短；现在 ${prefix.trim().length} 字`,
  )
})

test('LEAD_ROLE_SECTION 要求成员第一步建工作日志并锁定主目标与长程指针', () => {
  const prefix = LEAD_ROLE_SECTION
  assert.ok(prefix.includes('worklog-'), '必须给出工作日志文件名约定 worklog-')
  assert.ok(prefix.includes('.scratch/'), '必须给出工作日志所在目录 .scratch/')
  assert.ok(/第一步|第一件事/.test(prefix), '必须写明建工作日志是成员第一步要做的事')
  assert.ok(prefix.includes('先保主目标'), '必须写明「先保主目标」')
  assert.ok(prefix.includes('遗留'), '必须写明枝节记「遗留」')
  assert.ok(prefix.includes('自规划与闭环'), '必须带「自规划与闭环」')
  assert.ok(prefix.includes('长程止损'), '必须带「长程止损」')
})

test('TEAMMATE_CLOSING_SECTION 不含禁写指令，并要求工作日志与四块收尾', () => {
  assert.equal(typeof TEAMMATE_CLOSING_SECTION, 'string')
  assert.ok(!TEAMMATE_CLOSING_SECTION.includes('不自己写代码'), '子代理段绝不能包含 Lead 禁写指令')
  assert.ok(TEAMMATE_CLOSING_SECTION.includes('worklog-'), '子代理段要提醒先建 worklog-')
  assert.ok(TEAMMATE_CLOSING_SECTION.includes('结论 / 文件清单 / 验收输出 / 偏离规格的地方'), '子代理段要锁定四块收尾格式')
})

test('完整安装命令与版本号在 skill 里，没丢（老宿主历史说明仍保留）', async () => {
  const skill = await readFile(resolve(repoRoot, 'skills/lead-mode/SKILL.md'), 'utf8')
  assert.ok(skill.includes('dsh plugin --profile'), 'skill 要保留可粘贴的安装命令')
  assert.ok(skill.includes(TEAM_VERSION), `skill 的装包命令要带版本号 ${TEAM_VERSION}`)
  assert.ok(skill.includes('RETIRED_BUNDLES'), 'skill 要写明新宿主不要装这个包')
})

test('每个预置的顶层行 id 集合与 0.4.1-alpha.1 官方 fixture 完全一致（无额外兼容行）', async () => {
  const { byId } = findLeadPresets(await loadPatch())
  for (const expected of PRESETS) {
    const presetPlugins = byId.get(expected.id).config.plugins
    const fixturePlugins = await loadFixturePlugins(expected.fixture)

    assert.equal(presetPlugins.length, expected.expectedRows, `${expected.id} 顶层行数应为 ${expected.expectedRows}`)
    assert.equal(presetPlugins.length, fixturePlugins.length, `${expected.id} 行数要与官方 fixture 相同`)

    const leadIds = presetPlugins.map((row) => row.id)
    const fixtureIds = fixturePlugins.map((row) => row.id)
    assert.deepEqual(
      [...leadIds].sort(),
      [...fixtureIds].sort(),
      `${expected.id} 与官方 fixture 的行 id 集合必须相同。lead 多出 ${leadIds.filter((id) => !fixtureIds.includes(id))}，缺少 ${fixtureIds.filter((id) => !leadIds.includes(id))}`,
    )
    assert.equal(new Set(leadIds).size, leadIds.length, '顶层行 id 不能重复')
    for (const forbidden of FORBIDDEN_LEGACY_IDS) {
      assert.ok(!leadIds.includes(forbidden), `${expected.id} 不应再有旧行 ${forbidden}`)
    }
  }
})

test('除契约豁免行外，其余行与官方 0.4.1-alpha.1 fixture 逐字段一致', async () => {
  const { byId } = findLeadPresets(await loadPatch())
  for (const expected of PRESETS) {
    const presetPlugins = byId.get(expected.id).config.plugins
    const fixturePlugins = await loadFixturePlugins(expected.fixture)
    const leadById = new Map(presetPlugins.map((row) => [row.id, row]))
    const fixtureById = new Map(fixturePlugins.map((row) => [row.id, row]))

    for (const fixtureRow of fixturePlugins) {
      if (expected.skip.includes(fixtureRow.id)) continue
      const actual = leadById.get(fixtureRow.id)
      assert.ok(actual !== undefined, `${expected.id} 缺少行 ${fixtureRow.id}`)
      assert.deepEqual(actual, fixtureRow, `${expected.id} 的行 ${fixtureRow.id} 与官方预置不一致`)
    }

    // 豁免行 1：skill-filesystem 整段去掉 config（官方 fixture 确实带 customSkillDirs）。
    const fixtureSkill = fixtureById.get('skill-filesystem')
    assert.ok(
      Array.isArray(fixtureSkill.config?.customSkillDirs) && fixtureSkill.config.customSkillDirs.length > 0,
      'fixture 的 skill-filesystem 必须确实带 customSkillDirs，才能证明插件省的是它',
    )
    assert.deepEqual(
      leadById.get('skill-filesystem'),
      { id: fixtureSkill.id, name: fixtureSkill.name },
      `${expected.id} 的 skill-filesystem 只能保留 id/name，不能带 config`,
    )

    // 豁免行 2：tool-subagent 只在 config 多出 agentPreset，其余字段与官方一致。
    const fixtureSubagent = fixtureById.get('tool-subagent')
    assert.deepEqual(
      leadById.get('tool-subagent'),
      { ...fixtureSubagent, config: { ...fixtureSubagent.config, agentPreset: expected.childPreset } },
      `${expected.id} 的 tool-subagent 只应增加 agentPreset=${expected.childPreset}`,
    )

    // 豁免行 3：tool-cua 的 name/config 与官方一致（exposedTool 正确），另加 disabled 条件。
    const fixtureCua = fixtureById.get('tool-cua')
    const actualCua = leadById.get('tool-cua')
    assert.equal(actualCua.name, fixtureCua.name, `${expected.id} 的 tool-cua 包名要与官方一致`)
    assert.deepEqual(actualCua.config, fixtureCua.config, `${expected.id} 的 tool-cua exposedTool 要与官方一致`)
    assert.equal(actualCua.config?.exposedTool, expected.cuaExposedTool)
    assert.ok(isJsExpr(actualCua.disabled), `${expected.id} 的 tool-cua 必须带 !!js 包存在性 disabled`)

    // 豁免行 4：仅 lead-ptc 的 tool-plugin-market 改为硬 disabled: true（对齐 0.4.0-rc.2 官方）。
    if (expected.id === 'lead-ptc') {
      const fixtureMarket = fixtureById.get('tool-plugin-market')
      assert.ok(isJsExpr(fixtureMarket.disabled), '0.4.1 官方 ptc 的 tool-plugin-market 应是 profileContext 条件')
      assert.deepEqual(
        leadById.get('tool-plugin-market'),
        { ...fixtureMarket, disabled: true },
        'lead-ptc 的 tool-plugin-market 只应与 0.4.1 官方 ptc 在 disabled 上不同（硬 true）',
      )
    }
  }
})

test('两预置具备 progress-updates/tool-cua/tool-cordis/tool-document，lead-ptc 独有 tool-registry-ptc', async () => {
  const { byId } = findLeadPresets(await loadPatch())
  for (const expected of PRESETS) {
    const plugins = byId.get(expected.id).config.plugins
    const byRowId = new Map(plugins.map((row) => [row.id, row]))

    assert.equal(byRowId.get('progress-updates')?.name, '@deepseek-ai/dsh-progress-updates', `${expected.id} 要有 progress-updates`)
    assert.equal(byRowId.get('tool-cua')?.name, '@deepseek-ai/dsh-tool-cua', `${expected.id} 要有 tool-cua`)
    assert.equal(byRowId.get('tool-cordis')?.name, '@deepseek-ai/dsh-tool-cordis', `${expected.id} 要有 tool-cordis`)
    assert.equal(byRowId.get('tool-document')?.name, '@deepseek-ai/dsh-tool-document', `${expected.id} 要有 tool-document`)
    assert.equal(byRowId.get('tool-plugin-manager')?.name, '@deepseek-ai/dsh-plugin-manager/tools')
    assert.ok(isJsExpr(byRowId.get('tool-plugin-manager')?.disabled), `${expected.id} 的 tool-plugin-manager 保留 profileContext 条件`)
    assert.equal(byRowId.get('tool-plugin-market')?.name, '@deepseek-ai/dsh-plugin-market/tools')
    assert.equal(byRowId.get('tool-plugin-market')?.disabled, true, `${expected.id} 的 tool-plugin-market 必须 disabled: true`)

    // 0.4.x 顶层 subagent 三行（不再套 delegation 组壳）。
    for (const rowId of TOP_LEVEL_SUBAGENT_ROWS) {
      assert.ok(byRowId.has(rowId), `${expected.id} 顶层必须有 ${rowId}`)
    }
    assert.equal(byRowId.get('tool-subagent')?.config?.agentPreset, expected.childPreset)

    if (expected.id === 'lead-ptc') {
      assert.equal(byRowId.get('tool-registry-ptc')?.name, '@deepseek-ai/dsh-tool-registry-ptc', 'lead-ptc 要有 tool-registry-ptc')
    } else {
      assert.equal(byRowId.get('tool-registry-ptc'), undefined, 'lead-cordis 重基线 standard 后不应有 tool-registry-ptc')
      assert.equal(byRowId.get('tool-skill')?.config, undefined, 'lead-cordis 对齐 standard，不应带 excludedSkills')
    }
    assert.equal(byRowId.get('tool-skill')?.config, undefined, `${expected.id} 的 tool-skill 不应带额外 config`)
  }
})

test('两预置省略 customSkillDirs、无 delegation/workflow 行、无旧 PTC 配置键，且注释记录有意差异', async () => {
  const { byId } = findLeadPresets(await loadPatch())
  const raw = await readFile(patchPath, 'utf8')

  for (const expected of PRESETS) {
    const plugins = byId.get(expected.id).config.plugins
    const byRowId = new Map(plugins.map((row) => [row.id, row]))

    assert.equal(byRowId.get('skill-filesystem')?.name, '@deepseek-ai/dsh-skill-filesystem')
    assert.equal(byRowId.get('skill-filesystem')?.config, undefined, `${expected.id} 不能带 customSkillDirs：外部包解析不到宿主包`)
    assert.equal(byRowId.get('tool-fs')?.config, undefined, `${expected.id} 的 tool-fs 应遵循官方默认开启 applyPatch`)

    const allRows = flatten(plugins)
    for (const forbidden of FORBIDDEN_LEGACY_IDS) {
      assert.ok(!allRows.some((row) => row.id === forbidden), `${expected.id} 整棵树都不该再有 ${forbidden}`)
    }
    assert.ok(!allRows.some((row) => row.group === true && Object.hasOwn(row.isolate ?? {}, 'workflowEngine')), `${expected.id} 不该再有 workflowEngine isolate`)

    const keys = collectKeys(byId.get(expected.id).config)
    for (const key of FORBIDDEN_PTC_CONFIG_KEYS) {
      assert.ok(!keys.has(key), `${expected.id} 不应写已移除的 PTC 配置键 ${key}`)
    }
  }

  // 每个预置区域的注释都说明了 customSkillDirs 省略原因，并保留两个预置的先后顺序。
  const ptcAt = raw.indexOf('preset-lead-ptc')
  const cordisAt = raw.indexOf('preset-lead-cordis')
  assert.ok(ptcAt > 0 && cordisAt > ptcAt, 'preset-lead-ptc 应排在 preset-lead-cordis 之前')
  for (const [label, region] of [
    ['lead-ptc', raw.slice(ptcAt, cordisAt)],
    ['lead-cordis', raw.slice(cordisAt)],
  ]) {
    assert.ok(region.includes('customSkillDirs') && region.includes('baseUrl'), `${label} 区域注释要说明 customSkillDirs 依赖 baseUrl 的问题`)
  }
})

test('tool-cua 包存在性 disabled 表达式在 0.4.0-rc.2（无包）与 0.4.1-alpha.1（有包）下求值正确', async () => {
  const { byId } = findLeadPresets(await loadPatch())
  const evaluators = new Map()
  for (const expected of PRESETS) {
    const row = byId.get(expected.id).config.plugins.find((candidate) => candidate.id === 'tool-cua')
    assert.ok(row !== undefined, `${expected.id} 缺少 tool-cua 行`)
    const expr = extractJsExpr(row.disabled, `${expected.id}.tool-cua.disabled`)
    assert.ok(expr.includes("'@deepseek-ai/dsh-tool-cua'"), `${expected.id} 的 tool-cua 条件必须探测 @deepseek-ai/dsh-tool-cua 包`)
    evaluators.set(expected.id, new Function('ctx', `return (${expr})`))
  }

  function makeMockCtx(installedPackages) {
    const set = new Set(installedPackages)
    return {
      baseUrl: 'file:///nonexistent/dsh-host/package.json',
      get(service) {
        if (service !== 'pluginPackages') return undefined
        return {
          packageOf(pkgName) {
            return set.has(pkgName) ? { name: pkgName } : undefined
          },
        }
      },
    }
  }

  // 0.4.0-rc.2：宿主没有 @deepseek-ai/dsh-tool-cua 包 → 行必须 disabled，避免缺包把预置打成 broken。
  const rc2Ctx = makeMockCtx([])
  for (const expected of PRESETS) {
    assert.equal(
      evaluators.get(expected.id)(rc2Ctx),
      true,
      `0.4.0-rc.2（无 tool-cua 包）下 ${expected.id} 的 tool-cua 必须 disabled=true`,
    )
  }

  // 0.4.1-alpha.1：宿主有 @deepseek-ai/dsh-tool-cua 包 → 行必须启用（CUA 是预置 opt-in）。
  const a1Ctx = makeMockCtx(['@deepseek-ai/dsh-tool-cua'])
  for (const expected of PRESETS) {
    assert.equal(
      evaluators.get(expected.id)(a1Ctx),
      false,
      `0.4.1-alpha.1（有 tool-cua 包）下 ${expected.id} 的 tool-cua 必须启用（disabled=false）`,
    )
  }

  // 兜底：没有 pluginPackages 服务且 resolve 不命中时，安全回退为 disabled=true 不抛错。
  const emptyCtx = {
    baseUrl: 'file:///nonexistent/dsh-host/package.json',
    get() {
      return undefined
    },
  }
  for (const expected of PRESETS) {
    assert.equal(
      evaluators.get(expected.id)(emptyCtx),
      true,
      `无 pluginPackages 时 ${expected.id} 的 tool-cua 应安全回退为 disabled=true`,
    )
  }

  // 兜底正向：没有 pluginPackages 服务但 createRequire(baseUrl).resolve 能命中包时，启用该行。
  const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-lead-mode-tool-cua-'))
  try {
    const pkgDir = join(tempRoot, 'node_modules', '@deepseek-ai', 'dsh-tool-cua')
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-tool-cua', version: '0.4.1-alpha.1' }))
    const resolveCtx = {
      baseUrl: pathToFileURL(join(tempRoot, 'package.json')).href,
      get() {
        return undefined
      },
    }
    for (const expected of PRESETS) {
      assert.equal(
        evaluators.get(expected.id)(resolveCtx),
        false,
        `无 pluginPackages 但 resolve 命中包时 ${expected.id} 的 tool-cua 应启用`,
      )
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('分组行保留 isolate realm，分组集合与官方预置一致（仅 planning / compaction）', async () => {
  const { byId } = findLeadPresets(await loadPatch())
  for (const expected of PRESETS) {
    const presetPlugins = byId.get(expected.id).config.plugins
    const groups = presetPlugins.filter((row) => row.group === true)
    assert.ok(groups.length > 0, `${expected.id} 对应官方预置有分组行，这里也该有`)
    for (const group of groups) {
      assert.equal(group.name, 'cordis:group', `${group.id} 必须是 cordis:group`)
      assert.equal(typeof group.isolate, 'object', `${group.id} 必须带 isolate`)
      assert.ok(Object.keys(group.isolate).length > 0, `${group.id} 的 isolate 不能为空`)
    }

    const fixturePlugins = await loadFixturePlugins(expected.fixture)
    assert.deepEqual(
      groups.map((row) => row.id).sort(),
      fixturePlugins
        .filter((row) => row.group === true)
        .map((row) => row.id)
        .sort(),
      `${expected.id} 的分组行必须与官方预置一致`,
    )
    assert.deepEqual(groups.map((row) => row.id).sort(), ['compaction', 'planning'], `${expected.id} 只保留 planning/compaction 两组`)
  }
})

test('两个预置都不含任何 Team 运行时行', async () => {
  const { byId } = findLeadPresets(await loadPatch())
  for (const expected of PRESETS) {
    const all = flatten(byId.get(expected.id).config.plugins)
    const offenders = all
      .map((row) => row.name)
      .filter((name) => TEAM_RUNTIME_PACKAGES.includes(name))
    assert.deepEqual(offenders, [], `${expected.id}: Team 运行时属宿主平面，不该出现在预置里`)
  }
})

test('patch 全文不含 Team 运行时行', async () => {
  const { entries } = findLeadPresets(await loadPatch())
  const offenders = entries
    .map((entry) => entry.name)
    .filter((name) => TEAM_RUNTIME_PACKAGES.includes(name))
  assert.deepEqual(offenders, [], 'cordis.patch.yml 不该插入 Team 运行时，双挂会冲突')
})
