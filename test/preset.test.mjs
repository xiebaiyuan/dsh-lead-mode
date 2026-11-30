// 预置结构与 Lead 角色段断言。
//
// 1. 两个额外预置（lead-ptc 与 lead-cordis）必须逐行镜像 0.2.3-alpha.3 官方
//    ptc / cordis 预置，保持官方英文 persona 基线，只在两处做有文档记录的偏离：
//    - skill-filesystem 省略 customSkillDirs（依赖 baseUrl 解析宿主包，外部包会抛错）；
//    - delegation.tool-subagent 配置 agentPreset（ptc / cordis），让 spawn 成员
//      直接运行干净的官方预置。
// 2. Lead 指挥指令（LEAD_ROLE_SECTION）改由 lib/index.js 通过 systemPrompt.section
//    按「lead-* 预置 + 根 Agent」动态注入，因此不再出现在静态 persona 里。

import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

import { LEAD_ROLE_SECTION, TEAMMATE_CLOSING_SECTION } from '../lib/index.js'
import { parseYamlLite } from './support/yaml-lite.mjs'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const patchPath = resolve(repoRoot, 'cordis.patch.yml')
const ptcFixturePath = resolve(repoRoot, 'test/fixtures/ptc-preset.yml')
const createFixturePath = resolve(repoRoot, 'test/fixtures/cordis-preset.yml')

/** 官方 profile 包的版本。skill 的老宿主退回命令文本要带，防止被改成裸包名。 */
const TEAM_VERSION = '0.2.2-rc.1'

/** Team 运行时的三个包。它们属宿主平面，不该出现在本插件的 patch 里。 */
const TEAM_RUNTIME_PACKAGES = [
  '@deepseek-ai/dsh-experimental-agent-team',
  '@deepseek-ai/dsh-experimental-tool-agent-team',
  '@deepseek-ai/dsh-experimental-client-ui-agent-team',
]

/**
 * 两个预置各自的期望值，外加要对照的官方 fixture 与豁免行。
 *
 * `skip` 里的行走专门断言：
 * - `skill-filesystem` 在两个预置上都不带 `customSkillDirs`；
 * - `delegation` 仅在 `tool-subagent.config` 多出一个 `agentPreset`。
 */
const PRESETS = [
  {
    loaderId: 'preset-lead-ptc',
    id: 'lead-ptc',
    name: 'Lead · PTC',
    order: 5,
    fixture: ptcFixturePath,
    childPreset: 'ptc',
    skip: ['skill-filesystem', 'delegation'],
  },
  {
    loaderId: 'preset-lead-cordis',
    id: 'lead-cordis',
    name: 'Lead · 创造',
    order: 6,
    fixture: createFixturePath,
    childPreset: 'cordis',
    skip: ['skill-filesystem', 'delegation'],
  },
]

/** 把一条 insert 里的插件行摊平，组行连同子行一起返回。 */
function flatten(plugins, acc = []) {
  for (const row of plugins ?? []) {
    acc.push(row)
    if (row.group) flatten(row.config, acc)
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

test('两个 agent-preset 行都在，loader id / config id / name / order 各自对齐', async () => {
  const { byId } = findLeadPresets(await loadPatch())
  for (const expected of PRESETS) {
    const preset = byId.get(expected.id)
    assert.equal(preset.id, expected.loaderId, `${expected.id} 的 loader id 要跟官方 preset-* 命名对齐`)
    assert.equal(preset.config.id, expected.id, 'config.id 是会话保存的预置标识')
    assert.equal(preset.config.name, expected.name)
    assert.equal(preset.config.order, expected.order)
  }
  const orders = PRESETS.map((preset) => byId.get(preset.id).config.order)
  assert.equal(new Set(orders).size, orders.length, '两个预置的 order 不能撞车')
  // 官方 standard=1 / ptc=2 / cordis=4，本插件排在它们后面
  assert.deepEqual(orders.slice().sort((a, b) => a - b), [5, 6], '预置顺序要排在官方三个之后')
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

  assert.ok(prefix.includes('判据要具体'), 'LEAD_ROLE_SECTION 要写明判据要具体')
  assert.ok(prefix.includes('不自己补位'), 'LEAD_ROLE_SECTION 要写明退回返工不自己补位')

  assert.ok(prefix.includes('派完活'), 'LEAD_ROLE_SECTION 要写明派完活就结束回合')
  assert.ok(prefix.includes('不 `wait_agent`'), 'LEAD_ROLE_SECTION 要直接禁掉 wait_agent')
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

test('完整安装命令与版本号在 skill 里，没丢', async () => {
  const skill = await readFile(resolve(repoRoot, 'skills/lead-mode/SKILL.md'), 'utf8')
  assert.ok(skill.includes('dsh plugin --profile'), 'skill 要保留可粘贴的安装命令')
  assert.ok(skill.includes(TEAM_VERSION), `skill 的装包命令要带版本号 ${TEAM_VERSION}`)
  assert.ok(skill.includes('RETIRED_BUNDLES'), 'skill 要写明新宿主不要装这个包')
})

test('每个预置的行 id 集合与对应官方预置完全相同', async () => {
  const { byId } = findLeadPresets(await loadPatch())
  for (const expected of PRESETS) {
    const presetPlugins = byId.get(expected.id).config.plugins
    const fixturePlugins = await loadFixturePlugins(expected.fixture)

    const leadIds = presetPlugins.map((row) => row.id)
    const fixtureIds = fixturePlugins.map((row) => row.id)

    assert.deepEqual(
      [...leadIds].sort(),
      [...fixtureIds].sort(),
      `${expected.id} 与官方预置的行 id 集合必须相同。lead 多出 ${leadIds.filter((id) => !fixtureIds.includes(id))}，官方多出 ${fixtureIds.filter((id) => !leadIds.includes(id))}`,
    )
    assert.equal(leadIds.length, fixtureIds.length, '行数必须相同')
    assert.equal(new Set(leadIds).size, leadIds.length, '行 id 不能重复')
  }
})

test('除 skill-filesystem 与 delegation.tool-subagent.agentPreset 外，其余行与官方 0.2.3-alpha.3 fixture 逐字段一致', async () => {
  const { byId } = findLeadPresets(await loadPatch())
  for (const expected of PRESETS) {
    const presetPlugins = byId.get(expected.id).config.plugins
    const fixturePlugins = await loadFixturePlugins(expected.fixture)
    const leadById = new Map(presetPlugins.map((row) => [row.id, row]))

    for (const fixtureRow of fixturePlugins) {
      if (expected.skip.includes(fixtureRow.id)) continue
      const actual = leadById.get(fixtureRow.id)
      assert.ok(actual !== undefined, `${expected.id} 缺少行 ${fixtureRow.id}`)
      assert.deepEqual(actual, fixtureRow, `${expected.id} 的行 ${fixtureRow.id} 与官方预置不一致`)
    }

    // 校验 delegation 组：除 tool-subagent 多了 agentPreset，其余子行必须与 fixture 完全一致
    const actualDelegation = leadById.get('delegation')
    const fixtureDelegation = fixturePlugins.find((row) => row.id === 'delegation')
    assert.deepEqual(actualDelegation.isolate, fixtureDelegation.isolate)
    assert.equal(actualDelegation.config.length, fixtureDelegation.config.length)
    for (let i = 0; i < fixtureDelegation.config.length; i++) {
      const fChild = fixtureDelegation.config[i]
      const aChild = actualDelegation.config[i]
      if (fChild.id === 'tool-subagent') {
        assert.deepEqual(
          aChild,
          { ...fChild, config: { ...fChild.config, agentPreset: expected.childPreset } },
          `${expected.id} 的 tool-subagent 只应增加 agentPreset=${expected.childPreset}`,
        )
      } else {
        assert.deepEqual(aChild, fChild, `${expected.id} delegation 子行 ${fChild.id} 与官方不一致`)
      }
    }
  }
})

test('lead-ptc 与 lead-cordis 已同步 0.2.3-alpha.3 包名并省略 customSkillDirs', async () => {
  const { byId } = findLeadPresets(await loadPatch())
  const raw = await readFile(patchPath, 'utf8')

  for (const expected of PRESETS) {
    const plugins = byId.get(expected.id).config.plugins
    const skillFs = plugins.find((candidate) => candidate.id === 'skill-filesystem')
    assert.ok(skillFs !== undefined, `${expected.id} 必须挂 skill-filesystem`)
    assert.equal(skillFs.name, '@deepseek-ai/dsh-skill-filesystem')
    assert.equal(skillFs.config, undefined, `${expected.id} 不能带 customSkillDirs：外部包解析不到宿主包`)

    const toolFs = plugins.find((candidate) => candidate.id === 'tool-fs')
    assert.equal(toolFs.config, undefined, `${expected.id} 的 tool-fs 应遵循官方默认开启 applyPatch`)
  }

  const ptcIds = byId.get('lead-ptc').config.plugins.map((row) => row.id)
  assert.ok(ptcIds.includes('tool-registry-ptc'), 'lead-ptc 必须使用 tool-registry-ptc')
  assert.ok(ptcIds.includes('tool-document'), 'lead-ptc 必须使用 tool-document')
  assert.ok(!ptcIds.includes('tool-executor-ptc'), 'lead-ptc 不应残留已移除的 tool-executor-ptc')
  assert.ok(!ptcIds.includes('tool-office'), 'lead-ptc 不应残留已改名的 tool-office')

  const cordisSkill = byId.get('lead-cordis').config.plugins.find((row) => row.id === 'tool-skill')
  assert.deepEqual(cordisSkill.config?.excludedSkills, ['official-plugins', 'personalized-pages'])

  const ptcAt = raw.indexOf('preset-lead-ptc')
  const cordisAt = raw.indexOf('preset-lead-cordis')
  assert.ok(ptcAt > 0 && cordisAt > ptcAt)
  assert.ok(raw.slice(ptcAt, cordisAt).includes('customSkillDirs') && raw.slice(ptcAt, cordisAt).includes('baseUrl'))
  assert.ok(raw.slice(cordisAt).includes('customSkillDirs') && raw.slice(cordisAt).includes('baseUrl'))
})

test('分组行保留 isolate realm，分组集合与官方预置一致', async () => {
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
