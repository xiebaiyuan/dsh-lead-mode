// lib/index.js 的行为断言。
//
// 这些断言守的是「提醒用户开官方 Team 模式」的通道 B：用户敲 /lead-mode
// 能看见当前依赖状态和带版本号的安装命令；启动时缺 Team 运行商会 warn。
//
// 两代 Team 运行时在同一个服务名下：服务上有 `spawnTeammate` 是老一代
// （≤ 0.2.2-rc.1，要装 profile 包），没有是新一代（teammate 走 subagent，
// 会话级开关在模型与推理等级菜单）。报告与 warn 都按代际分支断言。
//
// 全部用假 ctx，不启动宿主，不碰 ~/.dsh/profiles。
//
// 假 ctx 必须照抄 cordis 的两条语义，否则测的是假东西：
//   1. `ctx.inject(names, callback)` 等价于 `ctx.plugin({ inject: names, apply: callback })`，
//      依赖服务全部就绪时才调用 callback（见 cordis lib/index.js 的
//      RegistryService.inject）。
//   2. `ctx.get(name)` 无依赖地读服务，服务不在返回 undefined。

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** 官方 profile 包的版本，命令文本必须带。 */
const TEAM_VERSION = '0.2.2-rc.1'

/**
 * 造一个假 ctx。
 *
 * `services` 里的键就是 `ctx.get(name)` 能拿到的服务。
 * `ctx.inject(names, cb)` 在 names 全部存在时同步调用 cb，否则记为 pending，
 * 之后可用 `provide()` 补上服务再 `flushPending()`，模拟服务晚到。
 */
function makeCtx({ services = {} } = {}) {
  const warnings = []
  const disposers = []
  const pending = []
  const listeners = new Map()
  const registered = { skills: [], commands: [], sections: [], contexts: [], guards: [] }
  const state = { services: { ...services } }

  const logger = {
    warn: (message) => warnings.push(message),
    info: () => {},
    debug: () => {},
  }

  function attach() {
    for (const [key, value] of Object.entries(state.services)) {
      if (value !== undefined) ctx[key] = value
      else delete ctx[key]
    }
    if (state.services.skills !== undefined) {
      const customRegister = state.services.skills.register
      ctx.skills = {
        ...state.services.skills,
        register: (definition) => {
          registered.skills.push(definition)
          return customRegister ? customRegister(definition) : Promise.resolve()
        },
      }
    } else {
      delete ctx.skills
    }
    if (state.services.commands !== undefined) {
      const customRegister = state.services.commands.register
      ctx.commands = {
        ...state.services.commands,
        register: (definition) => {
          registered.commands.push(definition)
          return customRegister ? customRegister(definition) : undefined
        },
      }
    } else {
      delete ctx.commands
    }
    if (state.services.systemPrompt !== undefined) {
      const customSection = state.services.systemPrompt.section
      const customContext = state.services.systemPrompt.context
      ctx.systemPrompt = {
        getSectionOrder: (name) => ({ TEAM_POLICY: 600 }[name] ?? 0),
        ...state.services.systemPrompt,
        section: (definition) => {
          registered.sections.push(definition)
          return customSection ? customSection(definition) : () => {}
        },
        context: (definition) => {
          registered.contexts.push(definition)
          return customContext ? customContext(definition) : () => {}
        },
      }
    } else {
      delete ctx.systemPrompt
    }
    if (state.services.tools !== undefined) {
      const customGuard = state.services.tools.guard
      ctx.tools = {
        ...state.services.tools,
        guard: (fn) => {
          registered.guards.push(fn)
          return customGuard ? customGuard(fn) : () => {}
        },
      }
    } else {
      delete ctx.tools
    }
  }

  const ctx = {
    logger,
    get(name) {
      return state.services[name]
    },
    on(event, listener) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {
        const current = listeners.get(event) ?? []
        const idx = current.indexOf(listener)
        if (idx >= 0) current.splice(idx, 1)
      }
    },
    inject(names, callback) {
      const ready = names.every((name) => state.services[name] !== undefined)
      if (ready) {
        callback(ctx)
      } else {
        pending.push({ names, callback })
      }
      // 真 fiber 有 then，这里给个已完成的 thenable 免得调用方 await 卡住
      return Promise.resolve()
    },
    effect(callback) {
      const disposer = callback()
      if (typeof disposer === 'function') disposers.push(disposer)
      return disposer
    },
  }

  attach()

  return {
    ctx,
    warnings,
    registered,
    disposers,
    pending,
    async emit(event, ...args) {
      const list = listeners.get(event) ?? []
      for (const listener of list) await listener(...args)
    },
    /** 补一个服务，返回是否真的让某条 pending 注入变就绪。 */
    provide(name, value) {
      state.services[name] = value
      attach()
      return this.flushPending()
    },
    /** 把已就绪的 pending 注入跑掉。 */
    flushPending() {
      let fired = 0
      for (let i = pending.length - 1; i >= 0; i--) {
        const item = pending[i]
        if (item.names.every((name) => state.services[name] !== undefined)) {
          pending.splice(i, 1)
          item.callback(ctx)
          fired++
        }
      }
      return fired
    },
  }
}

async function loadPlugin() {
  return import(resolve(repoRoot, 'lib/index.js'))
}

/** 读磁盘上的 SKILL.md，去掉 frontmatter 得到正文。 */
async function readSkillBody() {
  const raw = await readFile(resolve(repoRoot, 'skills/lead-mode/SKILL.md'), 'utf8')
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
  assert.ok(match !== null, 'SKILL.md 必须有 frontmatter')
  return { raw, frontmatter: match[1], body: raw.slice(match[0].length).trim() }
}

/**
 * 磁盘上按契约真正能注册的 skill 名（= 目录名），排好序。
 *
 * 这里是契约的第二份独立实现，刻意不 import lib/：lib 按契约筛，测试也按契约
 * 筛，两边对不上就说明某一侧走样了。
 *
 * 也不用写死 ['lead-mode', 'team-digest']：`skills/` 由别的成员并发写，写一半
 * 的目录不该把断言变成噪声——只有写到能注册的形态才算数。
 */
function diskSkillNames() {
  const root = resolve(repoRoot, 'skills')
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((dirName) => {
      let raw
      try {
        raw = readFileSync(join(root, dirName, 'SKILL.md'), 'utf8')
      } catch {
        return false
      }
      const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw)
      if (match === null) return false
      const declared = /^name:\s*(.+)$/m.exec(match[1])?.[1]?.trim()
      const description = /^description:\s*(.+)$/m.exec(match[1])?.[1]?.trim()
      return (
        declared === dirName &&
        description !== undefined &&
        raw.slice(match[0].length).trim().length > 0
      )
    })
    .sort()
}

test('导出 name / apply，且不声明硬 inject', async () => {
  const plugin = await loadPlugin()
  assert.equal(plugin.name, 'lead-mode')
  assert.equal(typeof plugin.apply, 'function')
  // 硬 inject 会让缺服务时整行不激活；本插件改成按面软等，inject 不该声明
  assert.equal(
    plugin.inject,
    undefined,
    'inject 不该硬声明，注册要走 ctx.inject() 逐面等待',
  )
})

test('缺全部服务时不抛异常，且 warn 点名三个服务', async () => {
  const plugin = await loadPlugin()
  const { ctx, warnings, registered } = makeCtx()

  assert.doesNotThrow(() => plugin.apply(ctx))

  assert.equal(registered.skills.length, 0, 'skills 服务不在时不该注册 skill')
  assert.equal(registered.commands.length, 0, 'commands 服务不在时不该注册 command')
  assert.ok(warnings.length > 0, '缺服务必须 warn，不能静默')

  const joined = warnings.join('\n')
  assert.ok(joined.includes('skills'), 'warn 里要点名 skills 服务')
  assert.ok(joined.includes('commands'), 'warn 里要点名 commands 服务')
  assert.ok(joined.includes('agentTeams'), 'warn 里要点名 agentTeams 服务')
})

test('缺 agentTeams 时 warn 一次，文本是中文且带安装命令与版本号', async () => {
  const plugin = await loadPlugin()
  const { ctx, warnings } = makeCtx({
    services: {
      skills: {},
      commands: {},
      agentPresets: { list: async () => [{ id: 'lead-ptc' }, { id: 'lead-cordis' }] },
    },
  })

  plugin.apply(ctx)

  const teamWarnings = warnings.filter(
    (message) => message.includes('agentTeams') || message.includes('Team 运行时'),
  )
  assert.equal(teamWarnings.length, 1, '缺 agentTeams 只该 warn 一次')
  const text = teamWarnings[0]

  // 中文：至少 8 个汉字。只数「有没有一个汉字」太松，一句英文里塞个「的」也能过。
  const hanCount = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
  assert.ok(hanCount >= 8, `warn 文本必须是中文，实测汉字 ${hanCount} 个`)
  assert.ok(text.includes('dsh plugin'), 'warn 里要给出 dsh plugin 安装命令')
  assert.ok(text.includes(TEAM_VERSION), `安装命令必须带版本号 ${TEAM_VERSION}`)
})

test('服务齐全时注册 skill 与 command，且不再 warn agentTeams', async () => {
  const plugin = await loadPlugin()
  const { ctx, warnings, registered } = makeCtx({
    services: {
      skills: {},
      commands: {},
      agentTeams: { config: { maxMembers: 8 } },
      agentPresets: { list: async () => [{ id: 'lead-ptc' }, { id: 'lead-cordis' }] },
    },
  })

  plugin.apply(ctx)

  assert.deepEqual(
    registered.skills.map((skill) => skill.name).sort(),
    diskSkillNames(),
    '磁盘上每个合规 skill 目录都该注册一个 skill，一个不多一个不少',
  )
  const skill = registered.skills.find((candidate) => candidate.name === 'lead-mode')
  assert.ok(skill !== undefined, 'lead-mode 必须注册')
  assert.equal(typeof skill.description, 'string')
  assert.ok(skill.description.length > 0, 'skill description 不能为空')
  assert.equal(skill.invocation?.modelInvocable, true)
  assert.equal(skill.invocation?.userInvocable, true)

  assert.deepEqual(
    registered.commands.map((command) => command.name),
    ['lead-mode', 'decide'],
    '该注册 lead-mode 与 decide 两个 command',
  )
  const leadCmd = registered.commands.find((command) => command.name === 'lead-mode')
  const decideCmd = registered.commands.find((command) => command.name === 'decide')
  assert.equal(leadCmd?.description, '检查 Lead 模式依赖是否就绪')
  assert.equal(typeof decideCmd?.handler, 'function', 'decide 命令必须提供 handler')

  const teamWarnings = warnings.filter(
    (message) => message.includes('agentTeams') || message.includes('Team 运行时'),
  )
  assert.equal(teamWarnings.length, 0, '服务齐全时不该 warn agentTeams')
})

// ---------------------------------------------------------------------------
// 多 skill 扫描：用临时目录造 skills/，不碰仓库里由别的成员写的真实内容。
// ---------------------------------------------------------------------------

/** 在临时目录里造一个 skill 子目录。 */
function makeSkillDir(root, dirName, text) {
  mkdirSync(join(root, dirName), { recursive: true })
  if (text !== undefined) writeFileSync(join(root, dirName, 'SKILL.md'), text)
}

test('扫描 skills/ 时每个合规目录注册一个，坏目录只 warn 不炸', async () => {
  const plugin = await loadPlugin()
  assert.equal(typeof plugin.syncBundledSkills, 'function', 'lib 要导出扫描函数，测试才能喂假目录')
  const root = mkdtempSync(join(tmpdir(), 'dsh-lead-mode-skills-'))
  try {
    const good = {
      'alpha-skill': '---\nname: alpha-skill\ndescription: 第一个假 skill。\n---\n\n# alpha\n\n正文一。\n',
      'beta-skill': '---\nname: beta-skill\ndescription: 第二个假 skill。\n---\n\n# beta\n\n正文二。\n',
    }
    const bad = {
      'no-frontmatter': '# 没有 frontmatter\n\n正文。\n',
      'no-description': '---\nname: no-description\n---\n\n# x\n\n正文。\n',
      'empty-body': '---\nname: empty-body\ndescription: 空正文。\n---\n',
      'renamed-dir': '---\nname: something-else\ndescription: 目录名与 name 不一致。\n---\n\n# x\n\n正文。\n',
    }
    for (const [dirName, text] of Object.entries(good)) makeSkillDir(root, dirName, text)
    for (const [dirName, text] of Object.entries(bad)) makeSkillDir(root, dirName, text)
    // 目录在、SKILL.md 不在
    makeSkillDir(root, 'no-file')

    const registered = []
    const warnings = []
    const names = plugin.syncBundledSkills(
      root,
      { register: (definition) => registered.push(definition) },
      (message) => warnings.push(message),
    )

    assert.deepEqual(names, ['alpha-skill', 'beta-skill'], '两个合规 skill 都要注册，按目录名排序')
    assert.equal(registered.length, 2, '坏目录不该混进注册列表')

    for (const skill of registered) {
      assert.equal(typeof skill.description, 'string')
      assert.ok(skill.description.length > 0, `${skill.name} 的 description 不能为空`)
      assert.ok(skill.content.startsWith('# '), `${skill.name} 的 content 不该带 frontmatter`)
      assert.equal(skill.source, `dsh-lead-mode/skills/${skill.name}/SKILL.md`)
      assert.equal(skill.path, join(root, skill.name, 'SKILL.md'))
      assert.deepEqual(
        skill.resourceBase,
        { kind: 'directory', path: join(root, skill.name) },
        `${skill.name} 的资源基准目录要让宿主渲染成 Base directory，否则正文里的相对路径解析不了`,
      )
      assert.equal(skill.invocation?.modelInvocable, true)
      assert.equal(skill.invocation?.userInvocable, true)
    }

    assert.equal(
      warnings.length,
      5,
      `5 个坏目录各该 warn 一次，实测 ${warnings.length} 条：\n${warnings.join('\n')}`,
    )
    for (const dirName of [...Object.keys(bad), 'no-file']) {
      assert.ok(
        warnings.some((message) => message.includes(dirName)),
        `${dirName} 被跳过时 warn 要点名它`,
      )
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('skills/ 目录不存在时只 warn，不抛异常', async () => {
  const plugin = await loadPlugin()
  const warnings = []
  const registered = []
  const names = plugin.syncBundledSkills(
    join(tmpdir(), 'dsh-lead-mode-no-such-skills-dir'),
    { register: (definition) => registered.push(definition) },
    (message) => warnings.push(message),
  )

  assert.deepEqual(names, [])
  assert.equal(registered.length, 0)
  assert.equal(warnings.length, 1, '目录不在只该 warn 一次')
  assert.ok(warnings[0].includes('扫描'), 'warn 要说清是扫描失败')
})

test('单个 skill 注册抛错时其余照常注册', async () => {
  const plugin = await loadPlugin()
  const root = mkdtempSync(join(tmpdir(), 'dsh-lead-mode-throw-'))
  try {
    makeSkillDir(root, 'alpha-skill', '---\nname: alpha-skill\ndescription: 会抛错的那个。\n---\n\n# a\n\n正文。\n')
    makeSkillDir(root, 'beta-skill', '---\nname: beta-skill\ndescription: 正常的那个。\n---\n\n# b\n\n正文。\n')

    const warnings = []
    const registered = []
    const names = plugin.syncBundledSkills(
      root,
      {
        register: (definition) => {
          if (definition.name === 'alpha-skill') throw new Error('registry 拒收')
          registered.push(definition)
        },
      },
      (message) => warnings.push(message),
    )

    assert.deepEqual(names, ['beta-skill'], '抛错的那个跳过，后面的继续')
    assert.deepEqual(registered.map((skill) => skill.name), ['beta-skill'])
    assert.equal(warnings.length, 1)
    assert.ok(warnings[0].includes('alpha-skill'), 'warn 要点名注册失败的那个 skill')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('skill 正文来自 SKILL.md，不是空字符串也不是 frontmatter', async () => {
  const plugin = await loadPlugin()
  const { ctx, registered } = makeCtx({
    services: { skills: {}, commands: {}, agentTeams: {} },
  })

  plugin.apply(ctx)

  const skill = registered.skills.find((candidate) => candidate.name === 'lead-mode')
  assert.ok(skill !== undefined, 'lead-mode 必须注册')
  assert.equal(typeof skill.content, 'string', 'skill.content 必须是字符串')
  assert.ok(skill.content.length > 0, 'skill.content 不能为空')

  const { body, frontmatter } = await readSkillBody()
  assert.equal(skill.content, body, 'skill.content 必须与磁盘上的 SKILL.md 正文一致')
  assert.ok(!skill.content.includes('name: lead-mode'), 'skill.content 不该带 frontmatter')

  // description 也从同一份 frontmatter 来，防止两份硬编码漂移
  const onDiskDescription = /^description:\s*(.+)$/m.exec(frontmatter)?.[1]?.trim()
  assert.equal(skill.description, onDiskDescription, 'skill.description 必须等于 frontmatter 里的 description')
})

// ---------------------------------------------------------------------------
// 守住三条只有读源码才能确认的 team 行为。删掉对应文案就会红。
//
// 1. teammate 收工会自然结算并唤醒 Lead，通知里带它的收尾消息。
//    manager.ts 的 announce() 对 kind==='local' 调 watchLocalSettlement，
//    后者在 whenIdle 且收件箱为空时走 finishDisposal → notifySettlement →
//    sendWaking(parent, ..., 'queue') → followup（唤醒）。
//    continuation-messages.ts 的 createSettlementMessage 把子代理最后的正文
//    拼成「Its closing message:」带回。
//
// 2. task 变更不唤醒空闲的 Lead。agent-team/src/index.ts 里唯一的唤醒动作是
//    成员 send_message 时的 root.steer()；task 变更只走 activity.notify，它只
//    resolve 正在 wait_agent 的调用方。
//
// 3. 所以「结束回合等通知」是默认做法，wait_agent 套循环和 list_agents 轮询
//    都是空转。
// ---------------------------------------------------------------------------
test('skill 正文写明唤醒规则与不要轮询', async () => {
  const { body } = await readSkillBody()

  assert.ok(
    body.includes('唤醒'),
    'skill 必须说明什么事件会唤醒 Lead',
  )
  assert.ok(
    body.includes('Its closing message'),
    'skill 必须写出结算通知带回子代理收尾正文的实际格式（Its closing message:）',
  )
  assert.ok(
    /收工时，它\*\*最后那条消息\*\*会随通知回到你手上/.test(body),
    'skill 必须写明 teammate 收尾那条消息随通知回到 Lead 手上',
  )
  assert.ok(
    /task 被 claim 或 complete \| \*\*不会\*\*/.test(body),
    'skill 必须写明 task 变更不会唤醒空闲的 Lead',
  )
  for (const word of ['轮询', 'list_agents', 'wait_agent']) {
    assert.ok(body.includes(word), `skill 必须覆盖「不要用 ${word} 等」这条`)
  }

  // 不是「少用」而是「不用」：Team 是消息驱动，等待纯属空转。
  assert.ok(
    body.includes('派完活就结束回合'),
    'skill 必须写明派完活就结束回合，靠收工通知起下一轮',
  )
  assert.ok(
    body.includes('不调 `wait_agent`') || body.includes('不 `wait_agent`') || body.includes('严禁调 `wait_agent`'),
    'skill 必须直接禁掉 wait_agent',
  )
  assert.ok(
    body.includes('自动发消息唤醒') && body.includes('刷新成员状态'),
    'skill 必须写明子 agent 完成会自动发消息唤醒，严禁反复刷新成员状态',
  )
  assert.ok(
    !/时用一次 `wait_agent`/.test(body),
    'skill 不该再留「必要时用一次 wait_agent」这种许可',
  )
  assert.ok(
    body.includes('send_message'),
    'skill 要给出催成员的替代手段 send_message',
  )
})

test('老一代参考写明 teammate 不能单独指定模型，且主文件有触发指针', async () => {
  const { body } = await readSkillBody()
  assert.ok(body.includes('references/old-gen.md'), 'SKILL.md 必须指向 references/old-gen.md')

  const oldGen = await readFile(resolve(repoRoot, 'skills/lead-mode/references/old-gen.md'), 'utf8')
  assert.ok(
    /不能单独指定|不能指定/.test(oldGen),
    'old-gen.md 必须写明 spawn_teammate 无法单独指定模型',
  )
  assert.ok(
    oldGen.includes('继承'),
    'old-gen.md 必须写明 teammate 继承 Lead 的模型',
  )
  assert.ok(
    oldGen.includes('subagent'),
    'old-gen.md 必须给出想按任务挑模型时的替代路径（经典 subagent）',
  )
})

// 看整队状态与通信的入口指向 dsh-context 的编队页。删掉友链就会红。
const DSH_CONTEXT_REPO = 'https://github.com/bowenliang123/dsh-context'

test('编队页参考给出 dsh-context 友链入口，且主文件有触发指针', async () => {
  const { body } = await readSkillBody()
  assert.ok(body.includes('references/dsh-context.md'), 'SKILL.md 必须指向 references/dsh-context.md')

  const dshCtx = await readFile(resolve(repoRoot, 'skills/lead-mode/references/dsh-context.md'), 'utf8')
  assert.ok(dshCtx.includes('dsh-context'), 'dsh-context.md 必须点名 dsh-context 插件')
  assert.ok(
    dshCtx.includes(DSH_CONTEXT_REPO),
    'dsh-context.md 必须给出 dsh-context 的仓库地址，写清那是另一个项目',
  )
  assert.ok(dshCtx.includes('Apache-2.0'), 'dsh-context.md 必须标出 dsh-context 的许可')
  assert.ok(
    /不随本插件安装/.test(dshCtx),
    'dsh-context.md 必须写明 dsh-context 不随本插件安装、也不是依赖',
  )
  assert.ok(
    /编队|Fleet/.test(dshCtx),
    'dsh-context.md 必须写出编队 / Fleet 这个标签页名',
  )
  for (const surface of ['Fleet Members', 'Tasks', 'Agent Comms']) {
    assert.ok(dshCtx.includes(surface), `dsh-context.md 必须列出编队页的 ${surface} 区块`)
  }
})

test('两份 README 都有 dsh-context 友链节', async () => {
  const zh = await readFile(resolve(repoRoot, 'README.zh-CN.md'), 'utf8')
  const en = await readFile(resolve(repoRoot, 'README.md'), 'utf8')

  for (const [label, text, heading] of [
    ['README.zh-CN.md', zh, '## 友链：dsh-context'],
    ['README.md', en, '## Friendly link: dsh-context'],
  ]) {
    assert.ok(text.includes(heading), `${label} 必须有「${heading}」这一节`)
    assert.ok(text.includes(DSH_CONTEXT_REPO), `${label} 必须给出仓库地址`)
    assert.ok(text.includes('Apache-2.0'), `${label} 必须标出许可`)
    assert.ok(
      /dsh plugin --profile/.test(text),
      `${label} 必须给出 dsh-context 的安装命令`,
    )
    for (const surface of ['Fleet Members', 'Tasks', 'Agent Comms']) {
      assert.ok(text.includes(surface), `${label} 必须列出编队页的 ${surface} 区块`)
    }
  }
})

test('skills 服务晚到后 skill 仍会注册', async () => {
  const plugin = await loadPlugin()
  const fake = makeCtx({ services: { commands: {}, agentTeams: {} } })

  plugin.apply(fake.ctx)
  assert.equal(fake.registered.skills.length, 0, '一开始没有 skills 服务，不该注册')

  const fired = fake.provide('skills', {})
  assert.equal(fired, 1, '补上 skills 服务后该跑掉一条 pending 注入')
  assert.deepEqual(
    fake.registered.skills.map((skill) => skill.name).sort(),
    diskSkillNames(),
    '服务晚到后每个合规 skill 都必须补注册',
  )
})

test('/lead-mode 老一代依赖齐全时返回 success，并报出 maxMembers', async () => {
  const plugin = await loadPlugin()
  const { ctx, registered } = makeCtx({
    services: {
      skills: {},
      commands: {},
      // 老一代：服务上带 spawnTeammate，config.maxMembers 是真实上限
      agentTeams: { spawnTeammate: () => {}, config: { maxMembers: 8 } },
      agentPresets: { list: async () => [{ id: 'lead-ptc' }, { id: 'lead-cordis' }] },
    },
  })

  plugin.apply(ctx)
  const result = await registered.commands[0].handler(ctx)

  assert.equal(result.kind, 'success')
  assert.ok(result.text.includes('Team 运行时'), '文本要报告 Team 运行时状态')
  assert.ok(result.text.includes('已注册'), '文本要报告预置已注册')
  assert.ok(result.text.includes('maxMembers 8'), '有 maxMembers 时要报出来')
  assert.ok(!result.text.includes('新一代'), '老一代不该被报成新一代')
})

test('/lead-mode 新一代依赖齐全时返回 success，不报 maxMembers、不给装包命令', async () => {
  const plugin = await loadPlugin()
  const { ctx, registered, warnings } = makeCtx({
    services: {
      skills: {},
      commands: {},
      // 新一代：服务在，但没有 spawnTeammate（teammate 换成 subagent）
      agentTeams: { config: { maxMembers: 8 } },
      agentPresets: { list: async () => [{ id: 'lead-ptc' }, { id: 'lead-cordis' }] },
    },
  })

  plugin.apply(ctx)
  const result = await registered.commands[0].handler(ctx)

  assert.equal(result.kind, 'success')
  assert.ok(result.text.includes('新一代'), '文本要报告这是新一代运行时')
  assert.ok(result.text.includes('subagent'), '新一代要说明 teammate 走 subagent')
  assert.ok(
    !result.text.includes('maxMembers'),
    '新一代拒绝 maxMembers 键，读不到上限就不该报',
  )
  assert.ok(
    !result.text.includes('dsh plugin'),
    '新一代不该再让人装 profile 包（它已进 RETIRED_BUNDLES）',
  )
  assert.ok(
    result.text.includes('开启智能体团队协作'),
    '新一代要给会话级开关的位置：模型与推理等级菜单里的「开启智能体团队协作」',
  )
  assert.equal(
    warnings.filter((message) => message.includes('Team 运行时') || message.includes('agentTeams')).length,
    0,
    '新一代服务在时不该 warn Team 运行时',
  )
})

test('老一代的判据是 typeof spawnTeammate === "function"，同名非函数算新一代', async () => {
  const plugin = await loadPlugin()
  const { ctx, registered } = makeCtx({
    services: {
      skills: {},
      commands: {},
      // 服务上有这个键但不是函数：不算老一代，否则会在调用时炸
      agentTeams: { spawnTeammate: null, config: { maxMembers: 8 } },
      agentPresets: { list: async () => [{ id: 'lead-ptc' }, { id: 'lead-cordis' }] },
    },
  })

  plugin.apply(ctx)
  const result = await registered.commands[0].handler(ctx)

  assert.ok(result.text.includes('新一代'), '非函数的 spawnTeammate 必须判成新一代')
  assert.ok(!result.text.includes('maxMembers'), '新一代不报 maxMembers')
})

test('/lead-mode 新一代预置未注册时返回 error，仍不给装包命令', async () => {
  const plugin = await loadPlugin()
  const { ctx, registered } = makeCtx({
    services: {
      skills: {},
      commands: {},
      agentTeams: {},
      agentPresets: { list: async () => [] },
    },
  })

  plugin.apply(ctx)
  const result = await registered.commands[0].handler(ctx)

  assert.equal(result.kind, 'error')
  assert.ok(result.text.includes('未注册'), '文本要说明预置未注册')
  assert.ok(result.text.includes('开启智能体团队协作'), '新一代的下一步是会话开关')
  assert.ok(!result.text.includes('dsh plugin'), '新一代不该出现 profile 包安装命令')
})

test('/lead-mode 未挂载时先给会话开关、后给老宿主的装包命令', async () => {
  const plugin = await loadPlugin()
  const { ctx, registered } = makeCtx({
    services: {
      skills: {},
      commands: {},
      agentPresets: { list: async () => [{ id: 'lead-ptc' }, { id: 'lead-cordis' }] },
    },
  })

  plugin.apply(ctx)
  const result = await registered.commands[0].handler(ctx)

  assert.equal(result.kind, 'error')
  assert.ok(result.text.includes('未挂载'), '文本要说明 Team 运行时未挂载')

  const switchAt = result.text.indexOf('开启智能体团队协作')
  const commandAt = result.text.indexOf('dsh plugin')
  assert.ok(switchAt >= 0, '未挂载也要提示会话开关')
  assert.ok(commandAt >= 0, '老宿主仍要拿到装包命令')
  assert.ok(
    switchAt < commandAt,
    '顺序不能反：先给新宿主的会话开关，再给只适用老宿主的装包命令',
  )
  assert.ok(result.text.includes(TEAM_VERSION), `装包命令必须带版本号 ${TEAM_VERSION}`)
  assert.ok(
    result.text.includes('老宿主'),
    '装包命令要标明只适用老宿主，避免新宿主照抄',
  )
})

test('/lead-mode 缺 Team 运行时返回 error，文本含 agentTeams 与 dsh plugin 与版本号', async () => {
  const plugin = await loadPlugin()
  const { ctx, registered } = makeCtx({
    services: {
      skills: {},
      commands: {},
      agentPresets: { list: async () => [{ id: 'lead-ptc' }, { id: 'lead-cordis' }] },
    },
  })

  plugin.apply(ctx)
  const result = await registered.commands[0].handler(ctx)

  assert.equal(result.kind, 'error')
  assert.ok(result.text.includes('Team 运行时'), '文本要说明 Team 运行时缺失')
  assert.ok(result.text.includes('dsh plugin'), '文本要给出安装命令')
  assert.ok(result.text.includes(TEAM_VERSION), `安装命令必须带版本号 ${TEAM_VERSION}`)
  const hanCount = (result.text.match(/[\u4e00-\u9fff]/g) ?? []).length
  assert.ok(hanCount >= 8, `命令输出必须是中文，实测汉字 ${hanCount} 个`)
})

test('/lead-mode 预置未注册时返回 error 并说明', async () => {
  const plugin = await loadPlugin()
  const { ctx, registered } = makeCtx({
    services: {
      skills: {},
      commands: {},
      agentTeams: {},
      agentPresets: { list: async () => [] },
    },
  })

  plugin.apply(ctx)
  const result = await registered.commands[0].handler(ctx)

  assert.equal(result.kind, 'error')
  assert.ok(result.text.includes('未注册'), '文本要说明预置未注册')
})

test('/lead-mode 只注册了一个预置时点名缺的那个', async () => {
  const plugin = await loadPlugin()
  const { ctx, registered } = makeCtx({
    services: {
      skills: {},
      commands: {},
      agentTeams: {},
      // 两个预置里只生效了一个：不能报「依赖齐了」，要点名落到哪个 id 上。
      agentPresets: { list: async () => [{ id: 'lead-ptc' }] },
    },
  })

  plugin.apply(ctx)
  const result = await registered.commands[0].handler(ctx)

  assert.equal(result.kind, 'error')
  assert.ok(result.text.includes('lead-ptc 预置：已注册'), '已生效的那个要报已注册')
  assert.ok(/lead-cordis 预置：未注册/.test(result.text), '没生效的那个要报未注册')
  assert.ok(result.text.includes('lead-cordis 预置行没生效'), '失败那行要点名是哪个预置行')
  assert.ok(!result.text.includes('依赖齐了'), '只注册一半不算依赖齐')
})

test('agentPresets 服务不在时 handler 不抛异常', async () => {
  const plugin = await loadPlugin()
  const { ctx, registered } = makeCtx({
    services: { skills: {}, commands: {}, agentTeams: {} },
  })

  plugin.apply(ctx)
  const result = await registered.commands[0].handler(ctx)
  assert.ok(result.text.includes('查不到'), 'agentPresets 不在时报告查不到')
})

test('/lead-mode 预置加载失败（broken）时返回 error，报出原因且不误报依赖齐', async () => {
  const plugin = await loadPlugin()
  const { ctx, registered } = makeCtx({
    services: {
      skills: {},
      commands: {},
      agentTeams: {},
      agentPresets: {
        list: async () => [
          { id: 'lead-ptc' },
          {
            id: 'lead-cordis',
            broken: '@deepseek-ai/dsh-workflow-ptc: cannot find package\nsecond diagnostic line',
          },
        ],
      },
    },
  })

  plugin.apply(ctx)
  const result = await registered.commands[0].handler(ctx)

  assert.equal(result.kind, 'error', 'broken 预置必须让 /lead-mode 返回 error')
  assert.ok(result.text.includes('lead-ptc 预置：已注册'), '健康的预置仍报已注册')
  assert.ok(
    result.text.includes('lead-cordis 预置：加载失败（@deepseek-ai/dsh-workflow-ptc: cannot find package）'),
    '加载失败的状态行必须带首行原因',
  )
  assert.ok(!result.text.includes('second diagnostic line'), '多行诊断只展示首个非空行')
  assert.ok(
    result.text.includes('lead-cordis 预置加载失败，不能选它'),
    '底部要点名加载失败的预置并说明不能选它',
  )
  assert.ok(result.text.includes('修好预置行或宿主依赖后重启 dsh'), '底部要给出修复动作')
  assert.ok(!result.text.includes('依赖齐了'), '加载失败不得误报依赖齐全')
  assert.ok(!/lead-cordis 预置：.*已注册/.test(result.text), '加载失败的预置不得报已注册')
})

test('/lead-mode broken 摘要取首个非空行并在 160 字截断；两个都 broken 时点名两个', async () => {
  const plugin = await loadPlugin()
  const longReason = 'A'.repeat(200)
  const { ctx, registered } = makeCtx({
    services: {
      skills: {},
      commands: {},
      agentTeams: {},
      agentPresets: {
        list: async () => [
          { id: 'lead-ptc', broken: `\n   \n  ${longReason}\nsecond line` },
          { id: 'lead-cordis', broken: 'another failure' },
        ],
      },
    },
  })

  plugin.apply(ctx)
  const result = await registered.commands[0].handler(ctx)

  assert.equal(result.kind, 'error')
  assert.ok(
    result.text.includes(`lead-ptc 预置：加载失败（${'A'.repeat(160)}…）`),
    '首个非空行超 160 字时截断加 …',
  )
  assert.ok(!result.text.includes('A'.repeat(161)), '摘要不得超过 160 字')
  assert.ok(!result.text.includes('second line'), '第二个非空行不进入摘要')
  assert.ok(result.text.includes('lead-cordis 预置：加载失败（another failure）'))
  assert.ok(
    result.text.includes('lead-ptc、lead-cordis 预置加载失败，不能选它'),
    '两个都失败时底部要点名两个',
  )
  assert.ok(!result.text.includes('依赖齐了'), '两个都失败不得误报依赖齐全')
})

test('注册的 command 包含 lead-mode 与 decide，skills 里也带 lead-mode', async () => {
  const plugin = await loadPlugin()
  const { ctx, registered } = makeCtx({
    services: { skills: {}, commands: {}, agentTeams: {} },
  })

  plugin.apply(ctx)
  assert.ok(
    registered.skills.some((skill) => skill.name === 'lead-mode'),
    'lead-mode 这个 skill 必须在注册列表里',
  )
  assert.deepEqual(
    registered.commands.map((command) => command.name),
    ['lead-mode', 'decide'],
  )
})

// ---------------------------------------------------------------------------
// Regression: the host validates runtime skills twice, with different rules.
//
// `dsh-skill`'s `validateRuntimeSkill` (register) checks only name,
// description, and invocation. Its `validateDefinition` (load) additionally
// requires `source`, `provider`, and `content` to be strings. `register()`
// defaults `provider` but NOT `source`, so a registration that omits `source`
// succeeds and then fails every `skill` tool call with
// `source must be a string`.
//
// The stub registries above never run host validation, so they cannot catch
// that. This mirrors the load-time contract instead.
// ---------------------------------------------------------------------------
test('register() 收到的 skill 满足宿主加载期必填契约', async () => {
  const plugin = await loadPlugin()
  const { ctx, registered } = makeCtx({
    services: {
      skills: { register: () => undefined },
      commands: { register: () => undefined },
    },
  })
  plugin.apply(ctx)

  assert.deepEqual(
    registered.skills.map((skill) => skill.name).sort(),
    diskSkillNames(),
    '每个注册的 skill 都来自磁盘上的合规目录',
  )

  // Mirrors dsh-skill/lib/index.js validateDefinition:472-490.
  for (const skill of registered.skills) {
    for (const field of ['name', 'description', 'source', 'content']) {
      assert.equal(
        typeof skill[field],
        'string',
        `skill.${field} 必须是 string，否则加载期 validateDefinition 抛错`,
      )
    }
    assert.notEqual(skill.source.length, 0, 'source 不能是空串')
    assert.notEqual(skill.content.length, 0, 'content 不能是空串')
    assert.equal(
      skill.source,
      `dsh-lead-mode/skills/${skill.name}/SKILL.md`,
      'source 必须按包内相对路径写，且与 skill 名一致',
    )

    // provider 由 registry 用 `skill.provider ?? 'runtime'` 兜底，两种都能过。
    assert.ok(skill.provider === undefined || typeof skill.provider === 'string')
  }
})

// ---------------------------------------------------------------------------
// 上下文变长那节是 Lead 的操作手册。它写错或写丢，Lead 会在成员会话已经被
// 压缩、细节只剩摘要的情况下继续往里派活，然后拿一份掺了断层的结论当验收。
// 这里只断言磁盘上的正文，不碰 lib/。
// ---------------------------------------------------------------------------

/** 从正文切出一节：从 heading 开始，到下一个同级或更高级标题前结束。 */
function sliceHeading(body, heading) {
  const start = body.indexOf(heading)
  assert.notEqual(start, -1, `SKILL.md 必须有「${heading}」这一节`)
  const level = /^#+/.exec(heading)[0].length
  const rest = body.slice(start + heading.length)
  const next = new RegExp(`\\n#{1,${level}} `).exec(rest)
  assert.notEqual(next, null, `「${heading}」后面必须有下一节，否则切片会吃掉全文`)
  return rest.slice(0, next.index)
}

test('交接参考给出检测成员会话被压缩的三步配方，且主文件有触发指针', async () => {
  const { body } = await readSkillBody()
  assert.ok(body.includes('references/handoff-and-escalation.md'), 'SKILL.md 必须指向 references/handoff-and-escalation.md')

  const handoff = await readFile(resolve(repoRoot, 'skills/lead-mode/references/handoff-and-escalation.md'), 'utf8')
  const section = sliceHeading(handoff, '### 怎么检测')

  for (const token of [
    'list_agents',
    'session_event_search',
    'session_id',
    'compaction/start',
    'surfaces',
  ]) {
    assert.ok(section.includes(token), `检测配方必须出现 ${token}`)
  }

  const steps = [...section.matchAll(/^\d+\. /gm)].length
  assert.ok(steps >= 3, `检测配方该写成有序步骤，实测 ${steps} 条`)
  assert.ok(
    /不要.{0,20}轮询|别.{0,20}轮询/.test(section),
    '检测配方必须写明不要反复轮询，一次派活验收前查一次就够',
  )
})

test('交接参考的交接四步是四级有序表，覆盖三个处置工具', async () => {
  const handoff = await readFile(resolve(repoRoot, 'skills/lead-mode/references/handoff-and-escalation.md'), 'utf8')
  const section = sliceHeading(handoff, '### 交接四步')

  const levels = [...section.matchAll(/^\d+\. /gm)].length
  assert.ok(levels >= 4, `交接四步按代价排四级，实测 ${levels} 条`)

  for (const tool of ['send_message', 'interrupt_agent', 'spawn_teammate']) {
    assert.ok(section.includes(tool), `四级处置里必须出现 ${tool}`)
  }
  assert.ok(section.includes('继续跑'), '第 1 级该是继续跑，交给自动压缩兜住')
  assert.ok(section.includes('重发窄单'), '第 2 级该是给同一成员重发窄单')
})

test('交接参考写明 worklog 与 handoff 的位置与文件名约定', async () => {
  const handoff = await readFile(resolve(repoRoot, 'skills/lead-mode/references/handoff-and-escalation.md'), 'utf8')
  const section = sliceHeading(handoff, '### 工作日志与交接文档放哪')

  for (const token of ['.scratch/', 'worklog-', 'handoff-']) {
    assert.ok(section.includes(token), `命名约定必须出现 ${token}`)
  }
  assert.ok(
    section.includes('obsidian-docs/scratch/'),
    '.scratch 要说明它是指向笔记库的软链',
  )
  assert.ok(/不进 git/.test(section), '要写明 .scratch 不进 git')
})

test('交接参考要求换人用 fresh，并写明 fork 拿不到前任历史', async () => {
  const handoff = await readFile(resolve(repoRoot, 'skills/lead-mode/references/handoff-and-escalation.md'), 'utf8')
  const section = sliceHeading(handoff, '### 交接四步')

  const lines = section.split('\n')
  const start = lines.findIndex((line) => /^4\. /.test(line))
  assert.notEqual(start, -1, '交接四步第 4 级必须是换新成员')

  // 一条列表项可能续行，续到空行或下一个编号为止。
  let item = lines[start]
  for (
    let i = start + 1;
    i < lines.length && lines[i].trim() !== '' && !/^\d+\. /.test(lines[i]);
    i++
  ) {
    item += ` ${lines[i]}`
  }

  assert.ok(item.includes('fresh'), '第 4 级必须写清 context 用 fresh')
  assert.ok(item.includes('fork'), '第 4 级必须点名 fork 为什么不行')
  assert.ok(/历史/.test(item), '第 4 级必须写出理由：fork 拷的是 Lead 自己的历史')
})

test('skill 正文不写死自动压缩的阈值数字', async () => {
  const { body } = await readSkillBody()

  for (const number of ['0.8', '65536', '0.16']) {
    assert.ok(
      !body.includes(number),
      `SKILL.md 正文不该出现阈值数字 ${number}，各宿主阈值不同，写死会过期`,
    )
  }
})

// ---------------------------------------------------------------------------
// 长程防跑偏与模型升级止损测试锁（O5）。
//
// 锁住 lead-mode、references/long-horizon.md、references/member-models.md、
// team-digest 与 GLOSSARY 的跨文档契约，防止后续编辑静默退化。
// ---------------------------------------------------------------------------

/** 从指定 markdown 文档切出一节：从 heading 开始，到下一个同级或更高级标题前结束。 */
function sliceSection(doc, heading, label) {
  const start = doc.indexOf(heading)
  assert.notEqual(start, -1, `${label} 必须有「${heading}」这一节`)
  const level = /^#+/.exec(heading)[0].length
  const rest = doc.slice(start + heading.length)
  const next = new RegExp(`\\n#{1,${level}} `).exec(rest)
  assert.notEqual(next, null, `${label} 的「${heading}」后面必须有下一节，否则切片会吃掉全文`)
  return rest.slice(0, next.index)
}

/** 递归列出目录下全部 .md 文件的相对路径（POSIX 分隔符）。 */
function collectMarkdownFiles(dir, prefix) {
  const results = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = `${prefix}/${entry.name}`
    const abs = join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectMarkdownFiles(abs, rel))
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      results.push(rel)
    }
  }
  return results.sort()
}

test('lead-mode 正文在路由表、§10 与难度升级参考指向 references/long-horizon.md', async () => {
  const { body } = await readSkillBody()

  const routing = sliceSection(body, '### 2.3 路由表：按你的组合读', 'skills/lead-mode/SKILL.md')
  assert.ok(
    routing.includes('references/long-horizon.md'),
    '§2.3 路由表必须指向 references/long-horizon.md',
  )

  const mainGoal = sliceSection(body, '### 主目标优先：枝节进遗留清单', 'skills/lead-mode/SKILL.md')
  assert.ok(
    mainGoal.includes('references/long-horizon.md'),
    '§10 主目标优先一节必须指向 references/long-horizon.md',
  )

  const handoff = await readFile(resolve(repoRoot, 'skills/lead-mode/references/handoff-and-escalation.md'), 'utf8')
  const escalateStart = handoff.indexOf('## 2 难度升级：一次同模型专家')
  assert.notEqual(escalateStart, -1, 'handoff-and-escalation.md 必须有「## 2 难度升级：一次同模型专家」一节')
  const escalate = handoff.slice(escalateStart)
  assert.ok(
    escalate.includes('references/long-horizon.md'),
    '难度升级一节必须明确与 references/long-horizon.md 的分工指向',
  )
})

test('lead-mode 正文写死裁决顺序（先按 §10 判级再判并行）并包含 §8.3 醒来动作', async () => {
  const { body } = await readSkillBody()

  const sixDims = sliceSection(body, '## 6 六维过一遍：派活方式与复用', 'skills/lead-mode/SKILL.md')
  assert.ok(sixDims.includes('先按 §10 判级'), '§6 六维表并行度一栏必须先按 §10 判级拦下枝节')

  const parallel = sliceSection(body, '### 8.2 能并行的就一起派', 'skills/lead-mode/SKILL.md')
  assert.ok(parallel.includes('先按 §10 判级'), '§8.2 必须写明「先按 §10 判级」')
  assert.ok(parallel.includes('裁决顺序'), '§8.2 必须显式写死裁决顺序')
  assert.ok(parallel.includes('不进并行队列'), '§8.2 必须写明枝节即使写作用域不重叠也不进并行队列')
  assert.ok(parallel.includes('遗留清单'), '§8.2 必须写明枝节直接记入遗留清单')
  const orderAt = parallel.indexOf('裁决顺序')
  const rankAt = parallel.indexOf('先按 §10 判级', orderAt)
  const parAt = parallel.indexOf('一次全部派完', orderAt)
  assert.ok(
    rankAt > orderAt && parAt > rankAt,
    '§8.2 裁决顺序必须满足「先按 §10 判级」在并行派发之前',
  )

  const wake = sliceSection(body, '### 8.3 醒来动作', 'skills/lead-mode/SKILL.md')
  assert.ok(wake.includes('先核主目标'), '§8.3 醒来动作必须要求先核主目标')
  assert.ok(wake.includes('枝节带偏'), '§8.3 醒来动作必须写明不被枝节带偏')
  assert.ok(wake.includes('leftovers.md'), '§8.3 醒来动作必须写明枝节回报记入 leftovers.md')
  assert.ok(wake.includes('不新派单'), '§8.3 醒来动作必须写明枝节回报不新派单')
})

test('lead-mode 正文锁定判据追踪与支撑活硬约束（阻塞判据 + 停止线）', async () => {
  const { body } = await readSkillBody()

  const kickoff = sliceSection(body, '## 4 开工前先定三件事', 'skills/lead-mode/SKILL.md')
  for (const token of ['#1..#M', '服务的主目标判据', '阻塞哪条主目标判据', '停止线']) {
    assert.ok(kickoff.includes(token), `§4 开工前先定三件事必须包含 ${token}`)
  }

  const promptSec = sliceSection(body, '### 5.1 prompt 怎么写', 'skills/lead-mode/SKILL.md')
  for (const token of ['服务的主目标判据', '#k', '阻塞哪条主目标判据', '停止线']) {
    assert.ok(promptSec.includes(token), `§5.1 prompt 怎么写必须包含 ${token}`)
  }

  const parallel = sliceSection(body, '### 8.2 能并行的就一起派', 'skills/lead-mode/SKILL.md')
  assert.ok(parallel.includes('#k'), '§8.2 派单四要素必须包含服务判据 #k')

  const handoffDoc = await readFile(resolve(repoRoot, 'skills/lead-mode/references/handoff-and-escalation.md'), 'utf8')
  const docsSec = sliceSection(handoffDoc, '### 工作日志与交接文档放哪', 'skills/lead-mode/references/handoff-and-escalation.md')
  const worklogRow = docsSec.split('\n').find((line) => line.startsWith('| 工作日志 |'))
  const handoffRow = docsSec.split('\n').find((line) => line.startsWith('| 交接文档 |'))
  assert.ok(worklogRow !== undefined, '交接参考表格必须有工作日志一行')
  assert.ok(handoffRow !== undefined, '交接参考表格必须有交接文档一行')
  assert.ok(
    worklogRow.includes('服务的主目标判据') && worklogRow.includes('#k') && worklogRow.includes('停止线'),
    '工作日志骨架必须包含服务的主目标判据 #k 与停止线',
  )
  assert.ok(
    /服务.{0,6}判据/.test(handoffRow) && handoffRow.includes('#k') && handoffRow.includes('停止线'),
    '交接文档骨架必须包含服务判据 #k 与支撑停止线',
  )

  const mainGoal = sliceSection(body, '### 主目标优先：枝节进遗留清单', 'skills/lead-mode/SKILL.md')
  for (const token of ['服务的主目标判据', '#k', '阻塞哪条主目标判据', '停止线', '解除阻塞即止']) {
    assert.ok(mainGoal.includes(token), `§10 主目标优先一节必须包含 ${token}`)
  }
})

test('lead-mode 正文锁定降级走查步骤、判据全过即停与独立验收不扩范围', async () => {
  const { body } = await readSkillBody()

  const mainGoal = sliceSection(body, '### 主目标优先：枝节进遗留清单', 'skills/lead-mode/SKILL.md')
  for (const token of ['可复现走查步骤', '对象 + 入口 + 判据', '不许降级']) {
    assert.ok(mainGoal.includes(token), `§12 降级验收口径必须包含 ${token}`)
  }

  const strict = sliceSection(body, '### 标准定高，返工不自己补位', 'skills/lead-mode/SKILL.md')
  for (const token of ['判据全过即停', '不顺手加检', '独立验收不扩范围', 'leftovers.md', '不触发额外返工']) {
    assert.ok(strict.includes(token), `§12 标准定高一节必须包含 ${token}`)
  }

  const finalReply = sliceSection(body, '### 给最终答复前', 'skills/lead-mode/SKILL.md')
  assert.ok(finalReply.includes('不扩验收范围'), '§12 给最终答复前一节必须强调独立验收不扩验收范围')
})

test('references/long-horizon.md 存在非空且随 skills/ 纳入发布包', async () => {
  const refDir = resolve(repoRoot, 'skills/lead-mode/references')
  const entries = readdirSync(refDir)
  assert.ok(entries.includes('long-horizon.md'), 'skills/lead-mode/references/ 下必须存在 long-horizon.md')

  const content = await readFile(join(refDir, 'long-horizon.md'), 'utf8')
  assert.ok(content.trim().length > 0, 'skills/lead-mode/references/long-horizon.md 不能为空')

  const pkg = JSON.parse(await readFile(resolve(repoRoot, 'package.json'), 'utf8'))
  assert.ok(
    Array.isArray(pkg.files) && pkg.files.some((entry) => entry === 'skills' || entry === 'skills/'),
    'package.json 的 files 必须包含 skills，确保 references/long-horizon.md 随包发布',
  )

  const plugin = await loadPlugin()
  const { ctx, registered } = makeCtx({
    services: { skills: {}, commands: {}, agentTeams: {} },
  })
  plugin.apply(ctx)
  const leadSkill = registered.skills.find((skill) => skill.name === 'lead-mode')
  assert.ok(leadSkill !== undefined, 'lead-mode skill 必须注册')
  assert.deepEqual(
    leadSkill.resourceBase,
    { kind: 'directory', path: resolve(repoRoot, 'skills/lead-mode') },
    'lead-mode 的 resourceBase 必须指向 skills/lead-mode，使 references/long-horizon.md 相对路径可解析',
  )
})

test('references/long-horizon.md 锁定 6 项长程控制与止损硬规则', async () => {
  const label = 'skills/lead-mode/references/long-horizon.md'
  const doc = await readFile(resolve(repoRoot, label), 'utf8')

  // 1) N/M 进度账 + 2) todo_write 与 create_goal 边界 + 3) 不新增 status/acceptance 文件
  const sec2 = sliceSection(doc, '## 2 主目标判据进度账（N/M）与工具边界', label)
  for (const token of ['N/M', '#1..#M', '不计入', 'todo_write', '只放主目标判据', 'create_goal', '无人值守', 'reports/status-*.md', 'acceptance.md']) {
    assert.ok(sec2.includes(token), `${label} §2 必须包含 ${token}`)
  }
  assert.ok(/不默认开|用户没授权就不调/.test(sec2), `${label} §2 必须写明 create_goal 不默认开启`)
  assert.ok(/不新增.{0,12}reports\/status-\*\.md/.test(sec2), `${label} §2 必须明确禁止新增 reports/status-*.md`)

  // 4) 分层验收与全量验收默认最多 2 次
  const sec3 = sliceSection(doc, '## 3 分层验收与验收预算', label)
  for (const token of ['局部验收', '全量验收', '判据全过即停', '独立验收只核既有判据', '对象 + 入口 + 判据']) {
    assert.ok(sec3.includes(token), `${label} §3 必须包含 ${token}`)
  }
  assert.ok(/默认最多.{0,8}2\s*次/.test(sec3), `${label} §3 必须锁定全量验收默认最多 2 次`)

  // 5) 连续 2 轮无增长：先调 list_subagent_models 切更强模型（含 Opus、fresh），无可切或切后仍无增长再问用户
  const sec4 = sliceSection(doc, '## 4 连续 2 轮无增长：先升模型，再止损问用户', label)
  for (const token of [
    '连续 2 轮',
    '无增长',
    'list_subagent_models',
    'Opus',
    'fresh',
    'subagent_fork',
    '无更强模型',
    '切后仍无增长',
    '问用户',
    'references/member-models.md',
  ]) {
    assert.ok(sec4.includes(token), `${label} §4 必须包含 ${token}`)
  }

  // 6) Lead 上下文压缩后重锚
  const sec5 = sliceSection(doc, '## 5 Lead 上下文压缩后重锚', label)
  const anchorSteps = [...sec5.matchAll(/^\d+\. /gm)].length
  assert.ok(anchorSteps >= 3, `${label} §5 压缩后重锚必须写成至少 3 步有序清单，实测 ${anchorSteps} 步`)
  for (const token of ['N/M', 'team_task_list', 'leftovers.md', '重锚完成前不派新单']) {
    assert.ok(sec5.includes(token), `${label} §5 必须包含 ${token}`)
  }
})

test('skills/ 下全部 markdown（含 references/long-horizon.md）不出现禁用字面', async () => {
  const mdFiles = collectMarkdownFiles(resolve(repoRoot, 'skills'), 'skills')
  for (const required of [
    'skills/lead-mode/SKILL.md',
    'skills/lead-mode/references/long-horizon.md',
    'skills/lead-mode/references/member-models.md',
    'skills/team-digest/SKILL.md',
  ]) {
    assert.ok(mdFiles.includes(required), `扫描清单必须覆盖 ${required}`)
  }

  for (const relPath of mdFiles) {
    const content = await readFile(resolve(repoRoot, relPath), 'utf8')
    for (const number of ['0.8', '65536', '0.16']) {
      assert.ok(
        !content.includes(number),
        `${relPath} 不该出现硬编码阈值数字 ${number}`,
      )
    }
    assert.ok(
      !/时用一次 `wait_agent`/.test(content),
      `${relPath} 不该出现「时用一次 \`wait_agent\`」这类许可`,
    )
  }
})

test('references/member-models.md 锁定与 long-horizon.md 的停滞升级联动', async () => {
  const label = 'skills/lead-mode/references/member-models.md'
  const doc = await readFile(resolve(repoRoot, label), 'utf8')

  for (const token of [
    'references/long-horizon.md',
    '停滞升级联动',
    '连续 2 轮',
    '无增长',
    'list_subagent_models',
    '更强的模型',
    'Opus',
    'fresh',
    '请示用户',
  ]) {
    assert.ok(doc.includes(token), `${label} 必须包含 ${token}`)
  }
})

test('team-digest 正文锁定第 1 块主目标首行与第 6 块遗留走查口径', async () => {
  const label = 'skills/team-digest/SKILL.md'
  const doc = await readFile(resolve(repoRoot, label), 'utf8')

  const skeleton = sliceSection(doc, '## 六块骨架', label)
  assert.ok(
    skeleton.includes('主目标：达成/部分达成/未达成（N/M）'),
    `${label} 六块骨架必须锁定第 1 块首行「主目标：达成/部分达成/未达成（N/M）」`,
  )

  const block1 = sliceSection(doc, '### 第 1 块首行怎么写', label)
  for (const token of [
    '主目标：达成/部分达成/未达成（N/M）',
    '不把遗留清单里的枝节混进分母',
    '主目标：未验证（缺主目标判据）',
  ]) {
    assert.ok(block1.includes(token), `${label} 第 1 块说明必须包含 ${token}`)
  }

  const block6 = sliceSection(doc, '### 第 6 块里的遗留', label)
  for (const token of ['leftovers.md', '对象 + 入口 + 判据', '分开记账']) {
    assert.ok(block6.includes(token), `${label} 第 6 块遗留说明必须包含 ${token}`)
  }
})

test('GLOSSARY.md 锁定新增的主目标、支撑、枝节三词条', async () => {
  const glossary = await readFile(resolve(repoRoot, 'GLOSSARY.md'), 'utf8')

  for (const term of ['主目标', '支撑', '枝节']) {
    assert.ok(
      new RegExp(`^\\*\\*${term}\\*\\*:`, 'm').test(glossary),
      `GLOSSARY.md 必须定义「${term}」词条`,
    )
  }

  const sliceTerm = (term) => {
    const start = glossary.indexOf(`**${term}**:`)
    assert.notEqual(start, -1, `GLOSSARY.md 缺少「${term}」词条`)
    const rest = glossary.slice(start)
    const end = rest.indexOf('\n\n')
    return end === -1 ? rest : rest.slice(0, end)
  }

  const mainGoalTerm = sliceTerm('主目标')
  assert.ok(mainGoalTerm.includes('#1') && mainGoalTerm.includes('不许去修枝节'), '主目标词条须包含编号与禁先修枝节')

  const supportTerm = sliceTerm('支撑')
  assert.ok(
    supportTerm.includes('阻塞哪条主目标判据 #k') && supportTerm.includes('停止线'),
    '支撑词条须包含阻塞判据 #k 与停止线',
  )

  const minorTerm = sliceTerm('枝节')
  assert.ok(
    minorTerm.includes('不进本轮并行队列') && minorTerm.includes('遗留问题清单'),
    '枝节词条须包含不进并行队列与入遗留问题清单',
  )

  const leftoversTerm = sliceTerm('遗留问题清单（leftovers）')
  assert.ok(leftoversTerm.includes('对象 + 入口 + 判据'), '遗留问题清单词条须同步走查步骤（对象 + 入口 + 判据）')
})

test('lead-mode 正文锁定防返工五道防线（契约对齐、带绿交卷、扫全缺陷包、返工分级与增量复验）', async () => {
  const { body } = await readSkillBody()

  const kickoff = sliceSection(body, '## 4 开工前先定三件事', 'skills/lead-mode/SKILL.md')
  assert.ok(kickoff.includes('改动契约'), '§4 必须包含高风险任务先对齐改动契约的约束')
  assert.ok(kickoff.includes('send_message'), '§4 必须写明改动契约通过 send_message 对齐')

  const promptSec = sliceSection(body, '### 5.1 prompt 怎么写', 'skills/lead-mode/SKILL.md')
  for (const token of ['可执行命令原文', '交付门槛', '全绿才允许交卷', '卡死 2 次']) {
    assert.ok(promptSec.includes(token), `§5.1 prompt 怎么写必须包含 ${token}`)
  }

  const roleSec = sliceSection(body, '## 1 你的角色', 'skills/lead-mode/SKILL.md')
  assert.ok(roleSec.includes('L0/L1/L2'), '§1 必须写明验收按 L0/L1/L2 风险分级执行')

  const budget = sliceSection(body, '### 验收预算：验证成本花在主目标上', 'skills/lead-mode/SKILL.md')
  for (const token of [
    '带绿交卷',
    '一次扫全',
    '缺陷包',
    '原文转发',
    '增量复验',
    'L0',
    'L1',
    'L2',
    '全量 + 增量合计',
    '默认按通过推定',
    '带证直通',
  ]) {
    assert.ok(budget.includes(token), `§12 验收预算必须包含 ${token}`)
  }
  assert.ok(!budget.includes('不计入全量验收 2 次预算'), '§12 验收预算不得保留增量复验免计预算的旧口子')
  assert.ok(budget.includes('纯文档/文案/笔记/注释类'), '§12 L0 必须明示纯文档类任务直通，免派独立验收')
  assert.ok(!budget.includes('文档逻辑'), '§12 L2 不得再把文档类任务归入缺测试的独立验收')

  const strict = sliceSection(body, '### 标准定高，返工不自己补位', 'skills/lead-mode/SKILL.md')
  for (const token of ['防回退锁', '死路列表', '修 B 坏 A', '5 行根因诊断', '返工总计最多']) {
    assert.ok(strict.includes(token), `§12 标准定高一节必须包含 ${token}`)
  }

  const finalReply = sliceSection(body, '### 给最终答复前', 'skills/lead-mode/SKILL.md')
  assert.ok(finalReply.includes('L0/L1/L2'), '§12 给最终答复前必须按 L0/L1/L2 风险分级执行')
})

test('references/long-horizon.md 与 GLOSSARY.md 锁定风险分级验收、总预算封顶、震荡无增长与自验边界', async () => {
  const lhLabel = 'skills/lead-mode/references/long-horizon.md'
  const lhDoc = await readFile(resolve(repoRoot, lhLabel), 'utf8')

  const sec3 = sliceSection(lhDoc, '## 3 分层验收与验收预算', lhLabel)
  for (const token of ['L0/L1/L2', '全量 + 增量复验合计', '阻塞白名单', '带证直通', '返工总计最多', '一次扫全']) {
    assert.ok(sec3.includes(token), `${lhLabel} §3 必须包含 ${token}`)
  }
  assert.ok(!sec3.includes('增量复验不占全量预算'), `${lhLabel} §3 不得保留增量复验不占预算的旧口子`)

  const sec4 = sliceSection(lhDoc, '## 4 连续 2 轮无增长：先升模型，再止损问用户', lhLabel)
  for (const token of ['修 B 坏 A', '5 行根因诊断']) {
    assert.ok(sec4.includes(token), `${lhLabel} §4 必须包含 ${token}`)
  }

  const glossary = await readFile(resolve(repoRoot, 'GLOSSARY.md'), 'utf8')
  assert.ok(/^\*\*自验\*\*:/m.test(glossary), 'GLOSSARY.md 必须定义「自验」词条')
  const start = glossary.indexOf('**自验**:')
  const rest = glossary.slice(start)
  const end = rest.indexOf('\n\n')
  const selfCheckTerm = end === -1 ? rest : rest.slice(0, end)
  assert.ok(selfCheckTerm.includes('不替代独立验收'), '自验词条须写明不替代独立验收')
  assert.ok(
    selfCheckTerm.includes('交付') && selfCheckTerm.includes('门槛'),
    '自验词条须写明它是交付门槛',
  )
})

test('references/model-roster.json 存在、合法且锁定 GPT/DeepSeek 匹配与回退规则', async () => {
  const rosterPath = resolve(repoRoot, 'skills/lead-mode/references/model-roster.json')
  const roster = JSON.parse(await readFile(rosterPath, 'utf8'))

  assert.equal(roster.matchingRules?.caseInsensitive, true, '模糊匹配必须大小写不敏感')
  assert.equal(roster.matchingRules?.preferHighestVersionNumber, true, '同族多版本必须取数字最大者')
  assert.equal(roster.matchingRules?.strictVerbatimFromListTool, true, '必须逐字抄写 list_subagent_models 原文')
  assert.equal(
    roster.matchingRules?.fallbackWhenSingleOrUnmatched,
    'inherit_lead',
    '单条或无匹配清单必须回退 Lead 同款',
  )

  const tier1 = roster.tiers?.tier1_planner_designer?.candidates ?? []
  const gpt = tier1.find((item) => item.family === 'gpt')
  assert.ok(gpt !== undefined, 'tier1 必须包含 gpt 候选规则')
  assert.ok(
    Array.isArray(gpt.matchAny) && gpt.matchAny.includes('sol') && gpt.matchAny.includes('astra'),
    'GPT 规则必须限定 sol 与 astra 系列',
  )
  assert.equal(gpt.versionRule, 'highest_number', 'GPT 规则必须取版本号数字最大者')
  assert.ok(tier1.some((item) => item.family === 'claude' && item.matchAll?.includes('opus')), 'tier1 必须包含 claude opus')
  assert.ok(
    tier1.some((item) => item.family === 'gemini' && item.matchAny?.includes('carbon') && item.matchAny?.includes('neon')),
    'tier1 必须包含 gemini carbon / neon',
  )

  const tier2 = roster.tiers?.tier2_implementer?.candidates ?? []
  const ds = tier2.find((item) => item.family === 'deepseek')
  assert.ok(ds !== undefined, 'tier2 必须包含 deepseek 候选规则')
  assert.ok(
    Array.isArray(ds.matchAll) &&
      ds.matchAll.includes('deepseek') &&
      ds.matchAll.includes('4.1') &&
      ds.matchAll.includes('flash'),
    'DeepSeek 规则必须锁定 4.1flash',
  )

  assert.equal(
    roster.roleRouting?.independent_verifier?.preferDifferentFamilyFrom,
    'implementer',
    '独立验收者必须优先选与实现者不同家族的模型',
  )
})

test('member-models.md、long-horizon.md 与 SKILL.md 锁定模型能力规划、模糊匹配与破局回落', async () => {
  const mmLabel = 'skills/lead-mode/references/member-models.md'
  const mmDoc = await readFile(resolve(repoRoot, mmLabel), 'utf8')
  for (const token of ['references/model-roster.json', '模糊匹配', '异构', '4.1flash', 'sol', 'astra', '回落']) {
    assert.ok(mmDoc.includes(token), `${mmLabel} 必须包含 ${token}`)
  }

  const lhLabel = 'skills/lead-mode/references/long-horizon.md'
  const lhDoc = await readFile(resolve(repoRoot, lhLabel), 'utf8')
  for (const token of ['references/model-roster.json', '回落']) {
    assert.ok(lhDoc.includes(token), `${lhLabel} 必须包含 ${token}`)
  }

  const { body } = await readSkillBody()
  const sixDims = sliceSection(body, '## 6 六维过一遍：派活方式与复用', 'skills/lead-mode/SKILL.md')
  assert.ok(sixDims.includes('references/model-roster.json'), '§6 六维表模型一行必须指向 references/model-roster.json')

  const pickSec = sliceSection(body, '### 7.4 按成员挑模型', 'skills/lead-mode/SKILL.md')
  assert.ok(pickSec.includes('references/model-roster.json'), '§7.4 必须指向 references/model-roster.json')
})

test('references/long-horizon.md 锁定目标宪章 anchor.md、心跳重锚、防偏移与跨会话冷启动', async () => {
  const lhLabel = 'skills/lead-mode/references/long-horizon.md'
  const lhDoc = await readFile(resolve(repoRoot, lhLabel), 'utf8')

  const sec2 = sliceSection(lhDoc, '## 2 主目标判据进度账（N/M）与工具边界', lhLabel)
  for (const token of ['.scratch/<effort>/anchor.md', 'Non-Goals', '≤30 行', 'v1 → v2', '锚点脉冲头']) {
    assert.ok(sec2.includes(token), `${lhLabel} §2 必须包含 ${token}`)
  }

  const sec3 = sliceSection(lhDoc, '## 3 分层验收与验收预算', lhLabel)
  for (const token of ['防静默改标', 'anchor.md']) {
    assert.ok(sec3.includes(token), `${lhLabel} §3 必须包含 ${token}`)
  }

  const sec4 = sliceSection(lhDoc, '## 4 连续 2 轮无增长：先升模型，再止损问用户', lhLabel)
  for (const token of ['反支撑膨胀', '5 轮中期战报']) {
    assert.ok(sec4.includes(token), `${lhLabel} §4 必须包含 ${token}`)
  }

  const sec5 = sliceSection(lhDoc, '## 5 Lead 上下文压缩后重锚', lhLabel)
  for (const token of ['3 轮', '阶段切换', 'anchor.md', '跨会话']) {
    assert.ok(sec5.includes(token), `${lhLabel} §5 必须包含 ${token}`)
  }
})

test('lead-mode 与 GLOSSARY.md 锁定控制面台账边界、接受纠正优先、嵌套 maxDepth 与目标宪章词条', async () => {
  const { body } = await readSkillBody()

  const roleSec = sliceSection(body, '## 1 你的角色', 'skills/lead-mode/SKILL.md')
  for (const token of ['anchor.md', '控制面台账']) {
    assert.ok(roleSec.includes(token), `§1 必须包含 ${token}`)
  }

  const kickoff = sliceSection(body, '## 4 开工前先定三件事', 'skills/lead-mode/SKILL.md')
  for (const token of ['接受纠正优先', 'anchor.md']) {
    assert.ok(kickoff.includes(token), `§4 必须包含 ${token}`)
  }

  const msgSec = sliceSection(body, '### 7.2 发消息、续聊、打断', 'skills/lead-mode/SKILL.md')
  for (const token of ['maxDepth', 'SubagentDepthError']) {
    assert.ok(msgSec.includes(token), `§7.2 必须包含 ${token}`)
  }

  const wakeSec = sliceSection(body, '### 8.3 醒来动作', 'skills/lead-mode/SKILL.md')
  assert.ok(wakeSec.includes('锚点脉冲头'), '§8.3 必须包含 锚点脉冲头')

  const glossary = await readFile(resolve(repoRoot, 'GLOSSARY.md'), 'utf8')
  assert.ok(/^\*\*目标宪章（anchor）\*\*:/m.test(glossary), 'GLOSSARY.md 必须定义「目标宪章（anchor）」词条')
  const start = glossary.indexOf('**目标宪章（anchor）**:')
  const rest = glossary.slice(start)
  const end = rest.indexOf('\n\n')
  const anchorTerm = end === -1 ? rest : rest.slice(0, end)
  for (const token of ['.scratch/<effort>/anchor.md', 'Non-Goals', '不记每轮流水']) {
    assert.ok(anchorTerm.includes(token), `目标宪章词条须包含 ${token}`)
  }
})

test('lead-mode、long-horizon.md 与 GLOSSARY.md 锁定长程自规划与非终局不断链自闭环', async () => {
  const { body } = await readSkillBody()

  const routing = sliceSection(body, '### 2.3 路由表：按你的组合读', 'skills/lead-mode/SKILL.md')
  assert.ok(routing.includes('§4'), '§2.3 路由表须在 §4 开工自规划处即指向 long-horizon.md')
  assert.ok(routing.includes('自规划') && routing.includes('自闭环'), '§2.3 路由表须标明自规划与自闭环')

  const kickoff = sliceSection(body, '## 4 开工前先定三件事', 'skills/lead-mode/SKILL.md')
  for (const token of ['先探路再定盘', '波次路线图', '确认粒度分级', 'exit_plan_mode', '滚动重规划']) {
    assert.ok(kickoff.includes(token), `§4 必须包含 ${token}`)
  }

  const wakeSec = sliceSection(body, '### 8.3 醒来动作', 'skills/lead-mode/SKILL.md')
  for (const token of ['长程自闭环接力', '滚动重规划', '续派下一波', '禁止只向用户汇报']) {
    assert.ok(wakeSec.includes(token), `§8.3 必须包含 ${token}`)
  }

  const lhLabel = 'skills/lead-mode/references/long-horizon.md'
  const lhDoc = await readFile(resolve(repoRoot, lhLabel), 'utf8')

  const sec1 = sliceSection(lhDoc, '## 1 何时启用与开局自规划', lhLabel)
  for (const token of ['先探路再定盘', '波次/阶段路线图', '确认粒度分级', 'exit_plan_mode']) {
    assert.ok(sec1.includes(token), `${lhLabel} §1 必须包含 ${token}`)
  }

  const sec6 = sliceSection(lhDoc, '## 6 自驱闭环：5 步波次接力与双引擎协同', lhLabel)
  for (const token of [
    '核账与重锚',
    '判退出门槛',
    '滚动重规划',
    '续派不断链',
    '非终局不断链铁律',
    'create_goal',
    'GOAL_TOOL_AUTHORITY_REQUIRED',
    'waitForTreeWork',
    'GOAL_TOOL_BLOCK_THRESHOLD',
  ]) {
    assert.ok(sec6.includes(token), `${lhLabel} §6 必须包含 ${token}`)
  }

  const glossary = await readFile(resolve(repoRoot, 'GLOSSARY.md'), 'utf8')
  for (const term of ['自规划（self-planning）', '自驱闭环（self-loop）']) {
    assert.ok(
      new RegExp(`^\\*\\*${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\*\\*:`, 'm').test(glossary),
      `GLOSSARY.md 必须定义「${term}」词条`,
    )
  }
})

test('long-horizon.md、SKILL.md 与 GLOSSARY.md 锁定并行先返豁免、create_goal 挂起与 Wave 0 口径', async () => {
  const lhLabel = 'skills/lead-mode/references/long-horizon.md'
  const lhDoc = await readFile(resolve(repoRoot, lhLabel), 'utf8')

  const sec1 = sliceSection(lhDoc, '## 1 何时启用与开局自规划', lhLabel)
  assert.ok(sec1.includes('Wave 0 探路定盘'), `${lhLabel} §1 必须统一从 Wave 0 探路定盘编号`)
  assert.ok(sec1.includes('ask_user_question'), `${lhLabel} §1 必须写明 create_goal 下探路后确认使用 ask_user_question`)

  const sec4 = sliceSection(lhDoc, '## 4 连续 2 轮无增长：先升模型，再止损问用户', lhLabel)
  for (const token of ['max_goal_rounds', '不停派']) {
    assert.ok(sec4.includes(token), `${lhLabel} §4 必须区分 create_goal 无人值守下的 5 轮战报（${token}）`)
  }

  const sec6 = sliceSection(lhDoc, '## 6 自驱闭环：5 步波次接力与双引擎协同', lhLabel)
  for (const token of ['running', '0 个活跃', 'ask_user_question']) {
    assert.ok(sec6.includes(token), `${lhLabel} §6 必须包含 ${token}`)
  }

  const { body } = await readSkillBody()
  const wakeSec = sliceSection(body, '### 8.3 醒来动作', 'skills/lead-mode/SKILL.md')
  assert.ok(
    wakeSec.includes('running') && wakeSec.includes('0 个 `running` 成员'),
    'SKILL.md §8.3 必须写明并行先返等待 running 成员的豁免边界',
  )

  const glossary = await readFile(resolve(repoRoot, 'GLOSSARY.md'), 'utf8')
  const start = glossary.indexOf('**目标宪章（anchor）**:')
  const rest = glossary.slice(start)
  const end = rest.indexOf('\n\n')
  const anchorTerm = end === -1 ? rest : rest.slice(0, end)
  for (const token of ['获确认或放权后', '阶段路线图简表']) {
    assert.ok(anchorTerm.includes(token), `GLOSSARY.md 目标宪章词条必须包含 ${token}`)
  }
})

test('lead-mode、long-horizon.md 与 GLOSSARY.md 锁定决策前先陈述与锚点三档更新边界', async () => {
  const { body } = await readSkillBody()

  const kickoff = sliceSection(body, '## 4 开工前先定三件事', 'skills/lead-mode/SKILL.md')
  for (const token of ['决策前先陈述', '1–3 句', '实质性滚动重规划', '原地刷新', '不改 `anchor.md`']) {
    assert.ok(kickoff.includes(token), `§4 必须包含 ${token}`)
  }

  const wakeSec = sliceSection(body, '### 8.3 醒来动作', 'skills/lead-mode/SKILL.md')
  for (const token of ['决策前先陈述', '1–3 句', '原地刷新 `anchor.md`', '不改 `anchor.md`']) {
    assert.ok(wakeSec.includes(token), `§8.3 必须包含 ${token}`)
  }

  const lhLabel = 'skills/lead-mode/references/long-horizon.md'
  const lhDoc = await readFile(resolve(repoRoot, lhLabel), 'utf8')

  const sec2 = sliceSection(lhDoc, '## 2 主目标判据进度账（N/M）与工具边界', lhLabel)
  for (const token of ['锚点三档更新边界', 'Lead 实质性滚动重规划', '原地刷新', '常规推进', '不修改 `anchor.md`']) {
    assert.ok(sec2.includes(token), `${lhLabel} §2 必须包含 ${token}`)
  }

  const sec6 = sliceSection(lhDoc, '## 6 自驱闭环：5 步波次接力与双引擎协同', lhLabel)
  for (const token of ['决策前先陈述', '1–3 句', '原地刷新 `anchor.md`', '不改 `anchor.md`']) {
    assert.ok(sec6.includes(token), `${lhLabel} §6 必须包含 ${token}`)
  }

  const glossary = await readFile(resolve(repoRoot, 'GLOSSARY.md'), 'utf8')
  const start = glossary.indexOf('**目标宪章（anchor）**:')
  const rest = glossary.slice(start)
  const end = rest.indexOf('\n\n')
  const anchorTerm = end === -1 ? rest : rest.slice(0, end)
  for (const token of ['实质性滚动重规划', '原地刷新', '只刷脉冲头']) {
    assert.ok(anchorTerm.includes(token), `GLOSSARY.md 目标宪章词条必须包含 ${token}`)
  }
})

// ---------------------------------------------------------------------------
// 0.4.x 融合测试锁：自动开 Team、lead-mode:role 按预设与根/子分流、元数据与 skill 口径。
// ---------------------------------------------------------------------------

test('选 lead-ptc / lead-cordis 创建根会话或空白切入时自动开启官方 Team，官方预设与子代理不触发', async () => {
  const plugin = await loadPlugin()
  const enabledCalls = []
  const enabledAgents = new Set()
  const liveAgents = new Map()
  const presetByCtx = new WeakMap()

  function makeAgent(id, preset, { origin = 'interactive', parent } = {}) {
    const agentCtx = {}
    if (preset !== undefined) presetByCtx.set(agentCtx, preset)
    const agent = {
      id,
      ctx: agentCtx,
      session: { id, header: { origin } },
      _parent: parent,
    }
    liveAgents.set(id, agent)
    return agent
  }

  const fake = makeCtx({
    services: {
      skills: {},
      commands: {},
      agents: { get: (id) => liveAgents.get(id) },
      subagents: { namesOf: (agent) => ({ self: agent.id, parent: agent._parent }) },
      agentPresets: {
        list: async () => [{ id: 'lead-ptc' }, { id: 'lead-cordis' }],
        composedPreset: (agentCtx) => presetByCtx.get(agentCtx),
      },
      agentTeams: {
        isEnabled: (agent) => enabledAgents.has(agent.id),
        setEnabled: async (agent, value) => {
          enabledCalls.push({ id: agent.id, value })
          if (value) enabledAgents.add(agent.id)
          else enabledAgents.delete(agent.id)
        },
      },
    },
  })

  plugin.apply(fake.ctx)

  const leadRoot = makeAgent('s-lead-ptc', 'lead-ptc')
  await fake.emit('agent/created', { agent: leadRoot, source: 'startup' })
  assert.deepEqual(enabledCalls, [{ id: 's-lead-ptc', value: true }], 'lead-ptc 根会话启动应自动开启 Team')

  // 恢复或子代理不触发
  const resumedLead = makeAgent('s-resume', 'lead-cordis')
  await fake.emit('agent/created', { agent: resumedLead, source: 'resume' })
  const childAgent = makeAgent('s-child', 'lead-ptc', { origin: 'subagent', parent: 'lead' })
  await fake.emit('agent/created', { agent: childAgent, source: 'startup' })
  const officialRoot = makeAgent('s-official', 'ptc')
  await fake.emit('agent/created', { agent: officialRoot, source: 'startup' })
  assert.equal(enabledCalls.length, 1, 'resume、子代理与官方预设不应触发 setEnabled')

  // 空白会话通过 agent-preset/selected 切入 lead-cordis 应自动开启 Team
  const blankSwitch = makeAgent('s-blank', 'standard')
  await fake.emit('agent-preset/selected', 's-blank', 'ptc')
  assert.equal(enabledCalls.length, 1, '切到官方 ptc 不应触发 setEnabled')
  await fake.emit('agent-preset/selected', 's-blank', 'lead-cordis')
  assert.deepEqual(enabledCalls.slice(1), [{ id: 's-blank', value: true }], '空白会话切入 lead-cordis 应自动开启 Team')

  // 已开启时不重复调用
  await fake.emit('agent-preset/selected', 's-blank', 'lead-ptc')
  assert.equal(enabledCalls.length, 2, 'Team 已开启时不重复调用 setEnabled')
})

test('systemPrompt.section(lead-mode:role) 仅在 lead-* 预设下生效，并按根/子分流', async () => {
  const plugin = await loadPlugin()
  const presetByCtx = new WeakMap()

  function makeAgent(id, preset, { origin = 'interactive', parent, throwNames = false } = {}) {
    const agentCtx = {}
    if (preset !== undefined) presetByCtx.set(agentCtx, preset)
    return {
      id,
      ctx: agentCtx,
      session: { id, header: { origin } },
      _parent: parent,
      _throwNames: throwNames,
    }
  }

  const fake = makeCtx({
    services: {
      skills: {},
      commands: {},
      systemPrompt: {},
      subagents: {
        namesOf: (agent) => {
          if (agent._throwNames) throw new Error('UNAUTHORIZED')
          return { self: agent.id, parent: agent._parent }
        },
      },
      agentPresets: {
        list: async () => [{ id: 'lead-ptc' }, { id: 'lead-cordis' }],
        composedPreset: (agentCtx) => presetByCtx.get(agentCtx),
      },
      agentTeams: { isEnabled: () => true, setEnabled: async () => {} },
    },
  })

  plugin.apply(fake.ctx)
  assert.equal(fake.registered.sections.length, 1, '应注册 1 个 lead-mode:role prompt section')
  const sec = fake.registered.sections[0]
  assert.equal(sec.name, 'lead-mode:role')
  assert.equal(sec.order, 610, 'order 应在 TEAM_POLICY (600) 之后')
  assert.ok(typeof sec.retirement === 'string' && sec.retirement.length > 0)

  assert.equal(sec.text({}), '', '无 agent 时不输出')
  assert.equal(sec.text({ agent: makeAgent('a-std', 'standard') }), '', '官方 standard 预设不受影响')
  assert.equal(sec.text({ agent: makeAgent('a-ptc', 'ptc') }), '', '官方 ptc 预设不受影响')
  assert.equal(sec.text({ agent: makeAgent('a-lead', 'lead-ptc') }), plugin.LEAD_ROLE_SECTION, 'lead-ptc 根应收到 Lead 指挥指令')
  assert.equal(sec.text({ agent: makeAgent('a-lead2', 'lead-cordis') }), plugin.LEAD_ROLE_SECTION, 'lead-cordis 根应收到 Lead 指挥指令')

  const forkedChildText = sec.text({ agent: makeAgent('a-fork', 'lead-ptc', { origin: 'subagent', parent: 'lead' }) })
  assert.equal(forkedChildText, plugin.TEAMMATE_CLOSING_SECTION, 'fork 子代理只应收到成员收尾契约')
  assert.ok(!forkedChildText.includes('不自己写代码'), '子代理绝不能收到 Lead 禁写代码人设')

  const erroredLineageText = sec.text({ agent: makeAgent('a-err', 'lead-ptc', { throwNames: true }) })
  assert.equal(erroredLineageText, plugin.TEAMMATE_CLOSING_SECTION, '血缘查询抛错时保守降级为成员契约')
})

test('package.json、locale 与 icon 元数据满足 0.6.0 双宿主（^0.4.0-rc.2 || ^0.4.1-alpha.1）契约', async () => {
  const pkg = JSON.parse(await readFile(resolve(repoRoot, 'package.json'), 'utf8'))
  assert.equal(pkg.version, '0.6.0')
  assert.equal(pkg.engines?.dsh, '^0.4.0-rc.2 || ^0.4.1-alpha.1')
  assert.equal(pkg.engines?.node, '>=24.9.0')
  assert.equal(pkg.dshTarget, '0.4.0-rc.2 || 0.4.1-alpha.1')
  for (const peer of [
    '@deepseek-ai/dsh',
    '@deepseek-ai/dsh-agent-preset-registry',
    '@deepseek-ai/dsh-skill',
    '@deepseek-ai/dsh-commands',
  ]) {
    assert.equal(
      pkg.peerDependencies?.[peer],
      '^0.4.0-rc.2 || ^0.4.1-alpha.1',
      `peerDependencies.${peer} 必须声明 0.4 双宿主范围`,
    )
  }
  assert.equal(pkg.exports?.['./locale/*.json'], './locale/*.json')
  assert.equal(pkg.exports?.['./icon'], './assets/icon.svg')

  for (const lang of ['zh', 'en']) {
    const loc = JSON.parse(await readFile(resolve(repoRoot, `locale/${lang}.json`), 'utf8'))
    assert.ok(typeof loc.meta?.title === 'string' && loc.meta.title.length > 0, `locale/${lang}.json 缺少 meta.title`)
    assert.ok(typeof loc.meta?.description === 'string' && loc.meta.description.length > 0, `locale/${lang}.json 缺少 meta.description`)
  }
  const iconBytes = await readFile(resolve(repoRoot, 'assets/icon.svg'))
  assert.ok(iconBytes.length > 0 && iconBytes.length < 256 * 1024, 'icon.svg 必须存在且小于 256 KiB')
})

test('skills 文案与参考已对齐 0.4.x 实测语义（0.4.0-rc.2 / 0.4.1-alpha.1）', async () => {
  const ptcCalls = await readFile(resolve(repoRoot, 'skills/lead-mode/references/ptc-calls.md'), 'utf8')
  assert.ok(ptcCalls.includes('scoped-repl'), 'ptc-calls.md 须说明 scoped-repl')
  assert.ok(!/return await tools\./.test(ptcCalls), 'ptc-calls.md 不得再写顶层 return await')
  assert.ok(ptcCalls.includes('tools.cua'), 'ptc-calls.md 须说明 0.4.1 raw tools.cua 形态')
  assert.ok(ptcCalls.includes('tools.cua_run_code'), 'ptc-calls.md 须说明 0.4.0-rc.2 tools.cua_run_code 形态')
  assert.ok(ptcCalls.includes('0.4.1-alpha.1') && ptcCalls.includes('0.4.0-rc.2'), 'ptc-calls.md 须写清 CUA 分代')
  assert.ok(ptcCalls.includes('静态扫描'), 'ptc-calls.md 须保留写守卫扫描说明')
  assert.ok(!/workflow.*虽启用/.test(ptcCalls), 'ptc-calls.md 不得再写 lead-cordis 启用 workflow')

  const memberModels = await readFile(resolve(repoRoot, 'skills/lead-mode/references/member-models.md'), 'utf8')
  assert.ok(memberModels.includes('defaultModel'), 'member-models.md 须说明 defaultModel')
  assert.ok(memberModels.includes('实时读取'), 'member-models.md 须说明实时读取设置')
  assert.ok(memberModels.includes('allowParentModel'), 'member-models.md 须说明 0.4.1 allowParentModel')
  assert.ok(memberModels.includes('与父 Agent 相同'), 'member-models.md 须说明设置页「与父 Agent 相同」')
  assert.ok(memberModels.includes('按提供方分组'), 'member-models.md 须说明按提供方分组')
  assert.ok(memberModels.includes('默认项锁定'), 'member-models.md 须说明默认项锁定')
  assert.ok(memberModels.includes('INVALID_MODEL_SELECTION_SETTINGS'), 'member-models.md 须保留空列表报错语义')
  assert.ok(memberModels.includes('0.4.1-alpha.1'), 'member-models.md 须标注 0.4.1 新特性')

  const { body } = await readSkillBody()
  assert.ok(body.includes('{ running, limit, agents }'), 'SKILL.md 须说明 list_agents 返回 { running, limit, agents }')
  assert.ok(body.includes('enter_worktree'), 'SKILL.md 须说明可选的 enter_worktree 隔离')
  assert.ok(body.includes('tools.cua'), 'SKILL.md 须区分 0.4.1 raw tools.cua')
  assert.ok(body.includes('tools.cua_run_code'), 'SKILL.md 须保留 0.4.0-rc.2 tools.cua_run_code 形态')
  assert.ok(body.includes('lead-cordis` / `lead-ptc') || body.includes('lead-ptc` / `lead-cordis`'), 'SKILL.md 须保留两预置说明')
  assert.ok(body.includes('official `ptc` / `standard`') || body.includes('官方 `ptc` / `standard`'), 'SKILL.md 须写明成员预置指向 ptc / standard')
  assert.ok(body.includes('allowParentModel'), 'SKILL.md 须提到 0.4.1 allowParentModel')
  assert.ok(!body.includes('官方 `ptc` / `cordis`'), 'SKILL.md 不得再写成员指向官方 cordis')
  assert.ok(!body.includes('CUA 默认开启后'), 'SKILL.md 不得再写 0.3 时代的 CUA 默认开启口径')

  const toolSignatures = await readFile(resolve(repoRoot, 'skills/lead-mode/references/tool-signatures.md'), 'utf8')
  assert.ok(toolSignatures.includes('0.4.1-alpha.1') && toolSignatures.includes('0.4.0-rc.2'), 'tool-signatures.md 须列 0.4 双宿主')
  assert.ok(toolSignatures.includes('allowParentModel'), 'tool-signatures.md 须提到 allowParentModel')
  assert.ok(toolSignatures.includes('tools.cua'), 'tool-signatures.md 须说明 raw tools.cua')
  assert.ok(toolSignatures.includes('不在 Lead 写守卫静态扫描面'), 'tool-signatures.md 须写明 raw cua 不在静态扫描面')

  const oldGen = await readFile(resolve(repoRoot, 'skills/lead-mode/references/old-gen.md'), 'utf8')
  assert.ok(oldGen.includes('历史兼容参考') && oldGen.includes('0.6.0'), 'old-gen.md 须标注历史兼容、不宣称支持老宿主')

  const digest = await readFile(resolve(repoRoot, 'skills/team-digest/SKILL.md'), 'utf8')
  assert.ok(digest.includes('{ running, limit, agents }'), 'team-digest 须同步 list_agents 容量结构')
})

// ---------------------------------------------------------------------------
// Wave 3b 合流集成测试：
// 1. P1 运行时合流（7 个 scoped lead_* 工具、/decide、tools.guard、decisions context）。
// 2. Wave 1 全部新规则落盘与防漂移锁。
// 3. npm pack --dry-run 打包产物清单守门。
// ---------------------------------------------------------------------------

const EXPECTED_LEAD_TOOLS = [
  'lead_activity',
  'lead_job_kill',
  'lead_compact',
  'lead_switch_model',
  'lead_decision_post',
  'lead_decision_list',
  'lead_decision_clear',
]

test('合流集成：Lead 根会话挂载 7 个 scoped 工具、/decide、tools.guard 与 decisions context，官方预置与子代理隔离', async () => {
  const plugin = await loadPlugin()
  const tempCwd = mkdtempSync(join(tmpdir(), 'dsh-lead-mode-w3b-'))
  try {
    const liveAgents = new Map()
    const presetByCtx = new WeakMap()

    function makeAgent(id, preset, { origin = 'interactive', parent } = {}) {
      const registerCalls = []
      const scopedTools = {
        register(...args) {
          registerCalls.push(args)
        },
      }
      const agentCtx = {
        tools: scopedTools,
        get: (key) => (key === 'tools' ? scopedTools : undefined),
      }
      if (preset !== undefined) presetByCtx.set(agentCtx, preset)
      const injected = []
      const followups = []
      const agent = {
        id,
        status: 'idle',
        ctx: agentCtx,
        session: { id, header: { origin, cwd: tempCwd } },
        _parent: parent,
        _registerCalls: registerCalls,
        _injected: injected,
        _followups: followups,
        inject: (msg) => injected.push(msg),
        followup: (msg) => followups.push(msg),
      }
      liveAgents.set(id, agent)
      return agent
    }

    // 预存一名已存在的 lead-ptc 根会话，验证初始化扫描也会挂载 7 个工具
    const existingLeadRoot = makeAgent('s-existing-lead', 'lead-ptc')
    const officialRoot = makeAgent('s-official-ptc', 'ptc')
    const subagentUnderLead = makeAgent('s-sub-1', 'lead-ptc', { origin: 'subagent', parent: 's-existing-lead' })

    const fake = makeCtx({
      services: {
        skills: {},
        commands: {},
        tools: {},
        systemPrompt: {},
        agents: {
          get: (id) => liveAgents.get(id),
          list: () => Array.from(liveAgents.values()),
        },
        subagents: {
          namesOf: (agent) => ({ self: agent.id, parent: agent._parent }),
        },
        agentPresets: {
          list: async () => [{ id: 'lead-ptc' }, { id: 'lead-cordis' }],
          composedPreset: (agentCtx) => presetByCtx.get(agentCtx),
        },
        agentTeams: { isEnabled: () => true, setEnabled: async () => {} },
      },
    })

    plugin.apply(fake.ctx)

    // 1. 初始化扫描为既有 Lead 根会话挂齐 7 个工具，且绝不传第 2 个 { when } 参数
    assert.deepEqual(
      existingLeadRoot._registerCalls.map(([tool]) => tool.name),
      EXPECTED_LEAD_TOOLS,
      '既有 lead-ptc 根会话应挂齐 7 个 lead_* 工具',
    )
    assert.ok(
      existingLeadRoot._registerCalls.every((args) => args.length === 1),
      'scopedTools.register 严禁传入旧版已移除的 { when } 第二参数',
    )
    assert.equal(officialRoot._registerCalls.length, 0, '官方 ptc 预置不注册 Lead 工具')
    assert.equal(subagentUnderLead._registerCalls.length, 0, '子代理不注册 Lead 工具')

    // 重复触发 agent/created 不重复挂载（WeakSet 去重）
    await fake.emit('agent/created', { agent: existingLeadRoot, source: 'resume' })
    assert.equal(existingLeadRoot._registerCalls.length, 7, '同一根会话重复事件不得重复挂载工具')

    // 2. 新建 lead-cordis（非 startup 来源也生效）与 agent-preset/selected 切入均挂齐 7 个工具
    const resumedCordis = makeAgent('s-resumed-cordis', 'lead-cordis')
    await fake.emit('agent/created', { agent: resumedCordis, source: 'resume' })
    assert.deepEqual(
      resumedCordis._registerCalls.map(([tool]) => tool.name),
      EXPECTED_LEAD_TOOLS,
      'resume 来源的 lead-cordis 根会话同样应挂齐 7 个工具',
    )

    const switchedRoot = makeAgent('s-switched', 'standard')
    await fake.emit('agent-preset/selected', 's-switched', 'ptc')
    assert.equal(switchedRoot._registerCalls.length, 0, '切到官方 ptc 不挂 Lead 工具')
    await fake.emit('agent-preset/selected', 's-switched', 'lead-cordis')
    assert.deepEqual(
      switchedRoot._registerCalls.map(([tool]) => tool.name),
      EXPECTED_LEAD_TOOLS,
      '切入 lead-cordis 时应挂齐 7 个工具',
    )

    // 子代理触发 agent/created 不挂载工具
    const newSub = makeAgent('s-sub-2', 'lead-cordis', { origin: 'subagent', parent: 's-resumed-cordis' })
    await fake.emit('agent/created', { agent: newSub, source: 'startup' })
    assert.equal(newSub._registerCalls.length, 0, '新建子代理绝不注册 Lead 工具')

    // 3. tools.guard：拦截 Lead 根写业务文件，放行 .scratch/、官方预置与子代理
    assert.equal(fake.registered.guards.length, 1, '应注册 1 个 tools.guard 写守卫')
    const writeGuard = fake.registered.guards[0]
    assert.equal(
      typeof writeGuard({ name: 'write', agent: existingLeadRoot, arguments: { file_path: 'lib/index.js' } }),
      'string',
      'Lead 根写业务文件必须被 guard 拦截',
    )
    const cuaGuardDenial = writeGuard({
      name: 'cua_run_code',
      agent: existingLeadRoot,
      arguments: { code: `fs.writeFileSync('lib/index.js', 'hack')`, description: 'write business file' },
    })
    assert.equal(typeof cuaGuardDenial, 'string', 'Lead 根 cua_run_code 写业务文件必须被 guard 拦截')
    assert.match(cuaGuardDenial, /cua_run_code/, 'Lead 根 cua_run_code 拒绝文案必须带实际工具名')
    assert.equal(
      writeGuard({
        name: 'cua_run_code',
        agent: existingLeadRoot,
        arguments: { code: `fs.writeFileSync('.scratch/e1/anchor.md', 'ledger')`, description: 'append ledger' },
      }),
      undefined,
      'Lead 根 cua_run_code 写 .scratch/ 台账必须放行',
    )
    assert.equal(
      writeGuard({ name: 'cua', agent: existingLeadRoot, arguments: { action: 'screenshot' } }),
      undefined,
      '0.4.1 raw cua 动作工具没有 JS 写盘载荷，不在静态扫描面',
    )
    assert.equal(
      writeGuard({ name: 'write', agent: existingLeadRoot, arguments: { file_path: '.scratch/e1/anchor.md' } }),
      undefined,
      'Lead 根写 .scratch/ 台账必须放行',
    )
    assert.equal(
      writeGuard({ name: 'write', agent: officialRoot, arguments: { file_path: 'lib/index.js' } }),
      undefined,
      '官方预置不被 guard 拦截',
    )
    assert.equal(
      writeGuard({ name: 'write', agent: subagentUnderLead, arguments: { file_path: 'lib/index.js' } }),
      undefined,
      '子代理不被 guard 拦截',
    )

    // 4. /decide 命令与 lead-mode:decisions prompt context 闭环联动
    const decideCmd = fake.registered.commands.find((c) => c.name === 'decide')
    assert.ok(decideCmd !== undefined, '应注册 /decide 命令')
    const decisionCtx = fake.registered.contexts.find((c) => c.name === 'lead-mode:decisions')
    assert.ok(decisionCtx !== undefined, '应注册 lead-mode:decisions systemPrompt.context')
    assert.equal(decisionCtx.text({ agent: existingLeadRoot }), '', '0 条待决策时返回空串以保 Prefix Cache')
    assert.equal(decisionCtx.text({ agent: officialRoot }), '', '官方预置不注入待决策提示')
    assert.equal(decisionCtx.text({ agent: subagentUnderLead }), '', '子代理不注入待决策提示')

    const postTool = existingLeadRoot._registerCalls.map(([t]) => t).find((t) => t.name === 'lead_decision_post')
    const posted = await postTool.execute(
      {
        title: '是否开启双版本兼容',
        options: [
          { key: '1', label: '是', recommended: true },
          { key: '2', label: '否' },
        ],
      },
      { agent: existingLeadRoot },
    )
    assert.match(posted, /D1/)
    assert.match(decisionCtx.text({ agent: existingLeadRoot }), /Pending decisions: 1/)
    assert.equal(decisionCtx.text({ agent: subagentUnderLead }), '', '有待决项时子代理仍不注入')

    const decided = decideCmd.handler({ agent: existingLeadRoot, rawInput: 'D1 1' })
    assert.equal(decided.kind, 'success')
    assert.equal(existingLeadRoot._followups.length, 1, 'idle 根会话 /decide 应走 followup 投递回执')
    assert.equal(decisionCtx.text({ agent: existingLeadRoot }), '', '全部拍板后恢复空串')
  } finally {
    rmSync(tempCwd, { recursive: true, force: true })
  }
})

test('合流集成：Wave 1 全部新规则已落盘且未漂移', async () => {
  const plugin = await loadPlugin()

  // 1. MiniMax M4（model-roster.json 与 member-models.md 覆盖主力执行 / 前端审美 / 方案制定）
  const roster = JSON.parse(
    await readFile(resolve(repoRoot, 'skills/lead-mode/references/model-roster.json'), 'utf8'),
  )
  const tier1Minimax = roster.tiers?.tier1_planner_designer?.candidates?.find((c) => c.family === 'minimax')
  const tier2Minimax = roster.tiers?.tier2_implementer?.candidates?.find((c) => c.family === 'minimax')
  assert.ok(tier1Minimax !== undefined && tier1Minimax.matchAll?.includes('m4'), 'model-roster tier1 须含 MiniMax M4')
  assert.ok(tier2Minimax !== undefined && tier2Minimax.matchAll?.includes('m4'), 'model-roster tier2 须含 MiniMax M4')
  assert.ok(
    roster.roleRouting?.aesthetic_designer?.preferFamilies?.includes('minimax'),
    'model-roster aesthetic_designer 须包含 minimax',
  )

  const memberModels = await readFile(resolve(repoRoot, 'skills/lead-mode/references/member-models.md'), 'utf8')
  for (const token of ['MiniMax M4', '主力执行', '前端审美', '方案制定']) {
    assert.ok(memberModels.includes(token), `member-models.md 须包含 ${token}`)
  }

  // 2. Fork 显式决策与「你不是 Lead」声明（SKILL.md 与 TEAMMATE_CLOSING_SECTION）
  const { body } = await readSkillBody()
  for (const token of [
    '显式决策「需不需要 `fork`」',
    '你不是 Lead，你是被派出的执行成员，直接动手完成任务即可，不要再把活派给其他人',
  ]) {
    assert.ok(body.includes(token), `SKILL.md 须包含 ${token}`)
  }
  for (const token of [
    '不是 Lead',
    '直接动手完成任务即可，不用再把活派给其他人',
    'DONE / DONE_WITH_CONCERNS / BLOCKED / NEEDS_CONTEXT',
    'worklog-',
    '结论 / 文件清单 / 验收输出 / 偏离规格的地方',
  ]) {
    assert.ok(plugin.TEAMMATE_CLOSING_SECTION.includes(token), `TEAMMATE_CLOSING_SECTION 须包含 ${token}`)
  }

  // 3. 评审甄别（Accept / Reject）
  assert.ok(body.includes('Accept / Reject'), 'SKILL.md 须包含评审甄别 Accept / Reject')

  // 4. 4 态回执（DONE / DONE_WITH_CONCERNS / BLOCKED / NEEDS_CONTEXT）
  for (const status of ['DONE', 'DONE_WITH_CONCERNS', 'BLOCKED', 'NEEDS_CONTEXT']) {
    assert.ok(body.includes(status), `SKILL.md 须包含 4 态回执 ${status}`)
  }

  // 5. 证据新鲜度与语义验收
  for (const token of ['证据新鲜度', '语义验收', 'candidate']) {
    assert.ok(body.includes(token), `SKILL.md 须包含 ${token}`)
  }

  // 6. 按角色复用（fresh / amend-same / pool）
  for (const strategy of ['fresh', 'amend-same', 'pool']) {
    assert.ok(body.includes(strategy), `SKILL.md 须包含按角色复用策略 ${strategy}`)
  }

  // 7. Prefix Cache 保护与 GLOSSARY.md 新词条
  const longHorizon = await readFile(resolve(repoRoot, 'skills/lead-mode/references/long-horizon.md'), 'utf8')
  assert.ok(longHorizon.includes('Prefix Cache'), 'long-horizon.md 须包含 Prefix Cache 保护规则')

  const glossary = await readFile(resolve(repoRoot, 'GLOSSARY.md'), 'utf8')
  for (const term of ['待决策收件箱（decision inbox）', '4 态回执', '评审甄别']) {
    assert.ok(
      new RegExp(`^\\*\\*${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\*\\*:`, 'm').test(glossary),
      `GLOSSARY.md 必须定义新词条「${term}」`,
    )
  }
  assert.ok(glossary.includes('Accept / Reject'), 'GLOSSARY.md 评审甄别词条须包含 Accept / Reject')
})

test('合流集成：npm pack --dry-run 包含全部 lib/*.js 且不含 test/scripts/docs/references', () => {
  const raw = execFileSync('npm', ['pack', '--dry-run', '--json'], {
    cwd: repoRoot,
    encoding: 'utf8',
  })
  const parsed = JSON.parse(raw)
  assert.ok(Array.isArray(parsed) && parsed.length === 1, 'npm pack --dry-run --json 应返回单条包清单')
  const paths = new Set(parsed[0].files.map((entry) => entry.path))

  for (const libFile of [
    'lib/index.js',
    'lib/guard.js',
    'lib/observability.js',
    'lib/lifecycle.js',
    'lib/decisions.js',
  ]) {
    assert.ok(paths.has(libFile), `发布包必须包含 ${libFile}`)
  }

  for (const forbiddenPrefix of ['test/', 'scripts/', 'docs/', 'references/']) {
    const leaked = [...paths].filter((filePath) => filePath.startsWith(forbiddenPrefix))
    assert.deepEqual(
      leaked,
      [],
      `发布包不得包含 ${forbiddenPrefix}，发现泄漏：${leaked.join(', ')}`,
    )
  }
})

test('Lead 亲自完善需求定方案 + 其余查仓执行一律派成员边界在常驻指令、SKILL 与术语表同步落盘', async () => {
  const plugin = await loadPlugin()
  assert.ok(
    plugin.LEAD_ROLE_SECTION.includes('帮用户完善需求定方案') &&
      plugin.LEAD_ROLE_SECTION.includes('除需求方案讨论与极简单提问外，其余查仓执行一律派成员（拿不准就派）'),
    'LEAD_ROLE_SECTION 须锁定亲自完善需求定方案与其余查仓执行一律派成员边界',
  )

  const { body } = await readSkillBody()
  for (const token of ['Lead 亲自做（辅助思考与定盘）', '落地查证与执行一律派成员', '拿不准要不要派时，直接派出去', '极简单可直接回答的提问']) {
    assert.ok(body.includes(token), `SKILL.md 须包含 ${token}`)
  }

  const glossary = await readFile(resolve(repoRoot, 'GLOSSARY.md'), 'utf8')
  assert.ok(
    glossary.includes('需求澄清、方案权衡与判据确认由 Lead 亲自用自身能力辅助用户完成') &&
      glossary.includes('其余查仓与执行一律派成员（拿不准就派）'),
    'GLOSSARY.md 的 Lead 词条须锁定亲自完善需求定方案与查仓执行一律派成员边界',
  )
})

test('减少注意力干预：简单操作不确认、复杂歧义/需用户认知再问、每节点先陈述决策与动作', async () => {
  const plugin = await loadPlugin()
  assert.ok(
    plugin.LEAD_ROLE_SECTION.includes('简单操作不确认') &&
      plugin.LEAD_ROLE_SECTION.includes('复杂歧义/需用户认知/高风险再问') &&
      plugin.LEAD_ROLE_SECTION.includes('每节点先陈述决策与动作'),
    'LEAD_ROLE_SECTION 须锁定减少注意力干预与每节点先陈述边界',
  )

  const { body } = await readSkillBody()
  for (const token of [
    '减少对用户注意力的干预',
    '不确认、直接推进',
    '仅确需时问用户',
    '需要用户补充业务认知/个人偏好/外部信息',
    '自己决策了什么（含关键依据）与接下来要做什么',
  ]) {
    assert.ok(body.includes(token), `SKILL.md 须包含 ${token}`)
  }

  const lhDoc = await readFile(resolve(repoRoot, 'skills/lead-mode/references/long-horizon.md'), 'utf8')
  for (const token of [
    '简单/明确操作直接开跑，不向用户确认',
    '仅复杂歧义、需用户认知或高风险才问',
    '自己决策了什么（含依据）与接下来要做什么',
  ]) {
    assert.ok(lhDoc.includes(token), `long-horizon.md 须包含 ${token}`)
  }

  const glossary = await readFile(resolve(repoRoot, 'GLOSSARY.md'), 'utf8')
  assert.ok(
    glossary.includes('简单、明确、低风险可逆操作由 Lead 自主决策推进不反复确认') &&
      glossary.includes('每次决策节点先简短陈述决策了什么、要做什么'),
    'GLOSSARY.md 的 Lead 词条须同步低打扰决策与节点陈述边界',
  )
})

test('skills/ 体量护栏与 writing-for-agents-cn 硬门槛零命中', async () => {
  const skillRaw = await readFile(resolve(repoRoot, 'skills/lead-mode/SKILL.md'), 'utf8')
  const skillBytes = Buffer.byteLength(skillRaw, 'utf8')
  assert.ok(
    skillBytes < 36 * 1024,
    `skills/lead-mode/SKILL.md 须保持单次完整可读（< 36KB），实测 ${skillBytes} bytes`,
  )

  const hardGateRe =
    /不是.{0,20}而是|击穿|打穿|扛住|接住|拉齐|抓手|赋能|颗粒度|高负|微服|连池|闸门|夹具|核心洞察|关键设计|本质区别|值得注意的是|关键在于|综上所述|总而言之|进行[了]?(优化|分析|处理|调整)|的基础上|对于[^，。]{0,10}而言|被[^，。]{0,6}所/
  const mdFiles = collectMarkdownFiles(resolve(repoRoot, 'skills'), 'skills')
  for (const relPath of mdFiles) {
    const content = await readFile(resolve(repoRoot, relPath), 'utf8')
    const match = hardGateRe.exec(content)
    assert.equal(
      match,
      null,
      `${relPath} 命中 writing-for-agents-cn 硬门槛词：${match?.[0]}`,
    )
  }
})

// ---------------------------------------------------------------------------
// 0.6.0 DSH 0.4 双宿主迁移文档契约：
// 版本与范围、29/28 行基线、CUA 分代、broken 自检、旧代际历史标注、真实验证口径与测试计数锁。
// ---------------------------------------------------------------------------

test('0.6.0 文档与技能契约同步落盘（双宿主范围、29/28 行、CUA 分代、broken 与历史标注）', async () => {
  const readmeEn = await readFile(resolve(repoRoot, 'README.md'), 'utf8')
  const readmeZh = await readFile(resolve(repoRoot, 'README.zh-CN.md'), 'utf8')
  const usageZh = await readFile(resolve(repoRoot, 'docs/usage.md'), 'utf8')
  const usageEn = await readFile(resolve(repoRoot, 'docs/en/usage.md'), 'utf8')
  const designZh = await readFile(resolve(repoRoot, 'docs/design.md'), 'utf8')
  const designEn = await readFile(resolve(repoRoot, 'docs/en/design.md'), 'utf8')
  const whyZh = await readFile(resolve(repoRoot, 'docs/why.md'), 'utf8')
  const whyEn = await readFile(resolve(repoRoot, 'docs/en/why.md'), 'utf8')
  const teamsZh = await readFile(resolve(repoRoot, 'docs/agent-teams.md'), 'utf8')
  const teamsEn = await readFile(resolve(repoRoot, 'docs/en/agent-teams.md'), 'utf8')
  const devZh = await readFile(resolve(repoRoot, 'docs/development.md'), 'utf8')
  const devEn = await readFile(resolve(repoRoot, 'docs/en/development.md'), 'utf8')
  const changelog = await readFile(resolve(repoRoot, 'CHANGELOG.md'), 'utf8')
  const glossary = await readFile(resolve(repoRoot, 'GLOSSARY.md'), 'utf8')
  const { body: skillBody } = await readSkillBody()

  for (const [label, text] of [['README.md', readmeEn], ['README.zh-CN.md', readmeZh]]) {
    assert.ok(text.includes('Current release: `0.6.0`') || text.includes('当前版本 `0.6.0`'), `${label} 当前版本须写 0.6.0`)
    assert.ok(text.includes('^0.4.0-rc.2 || ^0.4.1-alpha.1'), `${label} 须写新宿主范围`)
    assert.ok(text.includes('0.4.0-rc.2 || 0.4.1-alpha.1'), `${label} 须写 dshTarget/目标宿主`)
    assert.ok(text.includes('| 29 |') || text.includes('29 行') || text.includes('29 |'), `${label} 须写 lead-ptc 29 行`)
    assert.ok(text.includes('28'), `${label} 须写 lead-cordis 28 行`)
    assert.ok(text.includes('tools.cua'), `${label} 须写 0.4.1 raw tools.cua`)
    assert.ok(text.includes('allowParentModel'), `${label} 须写 0.4.1 allowParentModel`)
    assert.ok(text.includes('加载失败'), `${label} 须写 /lead-mode broken 输出`)
    assert.ok(/历史|Historical/.test(text), `${label} 须把旧宿主标为历史`)
    assert.ok(!text.includes('~0.2.2-rc.5'), `${label} 不得再写旧引擎范围`)
    assert.ok(!text.includes('0.3.0-rc.5'), `${label} 不得再写旧实测基线`)
    assert.ok(!text.includes('466'), `${label} 须把常驻指令字数改为 465`)
    assert.ok(text.includes('465'), `${label} 须写常驻指令 465 字`)
    assert.ok(text.includes('tests-96%20passing'), `${label} tests 徽章须是最终 96 条`)
    assert.ok(!text.includes('tests-90%20passing'), `${label} 不得保留旧 90 条徽章`)
  }
  assert.ok(
    readmeEn.includes('both targets `0.4.0-rc.2 || 0.4.1-alpha.1` were verified in isolated `DSH_HOME`'),
    'README.md 须写两个目标已在隔离 DSH_HOME 验证',
  )
  assert.ok(
    readmeZh.includes('两个目标均已在隔离 `DSH_HOME` 实测通过'),
    'README.zh-CN.md 须写两个目标已在隔离 DSH_HOME 实测通过',
  )

  for (const [label, text] of [['docs/usage.md', usageZh], ['docs/en/usage.md', usageEn]]) {
    assert.ok(text.includes('0.6.0'), `${label} 须写当前版本 0.6.0`)
    assert.ok(text.includes('^0.4.0-rc.2 || ^0.4.1-alpha.1'), `${label} 须写引擎/peer 新范围`)
    assert.ok(text.includes('0.4.0-rc.2 || 0.4.1-alpha.1'), `${label} 须写 dshTarget 新值`)
    assert.ok(text.includes('29') && text.includes('28'), `${label} 须写 29/28 行基线`)
    assert.ok(text.includes('tools.cua') && text.includes('cua_run_code'), `${label} 须写 CUA 分代`)
    assert.ok(text.includes('allowParentModel'), `${label} 须写 allowParentModel`)
    assert.ok(text.includes('加载失败') || text.includes('failed to load'), `${label} 须写 /lead-mode broken`)
    assert.ok(/历史资料|Historical appendix/.test(text), `${label} 旧宿主章节须标注历史`)
    assert.ok(!text.includes('~0.2.2-rc.5'), `${label} 不得再写旧引擎范围`)
    assert.ok(!text.includes('0.3.0-rc.5'), `${label} 不得再写旧实测基线`)
  }
  assert.ok(usageZh.includes('均已在隔离 `DSH_HOME` 实测通过'), 'docs/usage.md 须写两个目标实测通过')
  assert.ok(usageEn.includes('verified in isolated `DSH_HOME`'), 'docs/en/usage.md 须写两个目标已验证')

  for (const [label, text] of [['docs/design.md', designZh], ['docs/en/design.md', designEn]]) {
    assert.ok(text.includes('29') && text.includes('28'), `${label} 须写 29/28 行基线`)
    assert.ok(text.includes('tools.cua') && text.includes('cua_run_code'), `${label} 须写 CUA 分代与扫描面`)
    assert.ok(text.includes('allowParentModel'), `${label} 须知会 allowParentModel`)
    assert.ok(!text.includes('26（24') && !text.includes('26 (24'), `${label} 不得再写 26 行旧基线`)
    assert.ok(!text.includes('24 baseline rows') && !text.includes('24 基线行'), `${label} 不得再写 24 基线行`)
    assert.ok(!text.includes('23 行') && !text.includes('| 23 |'), `${label} 不得再写 23 行旧基线`)
    assert.ok(!text.includes('0.3.0-rc.5') && !text.includes('0.3.0-rc.2'), `${label} 不得再写旧实测基线`)
    assert.ok(!/CUA 默认开启|default-on CUA/.test(text), `${label} 不得再写 CUA 默认开启旧口径`)
  }

  for (const [label, text] of [['docs/why.md', whyZh], ['docs/en/why.md', whyEn]]) {
    assert.ok(text.includes('^0.4.0-rc.2 || ^0.4.1-alpha.1'), `${label} 须写新引擎范围`)
    assert.ok(text.includes('29') && text.includes('28'), `${label} 须写 29/28 行基线`)
    assert.ok(text.includes('tools.cua'), `${label} 须写 raw tools.cua 与扫描取舍`)
    assert.ok(/历史资料|Historical appendix/.test(text), `${label} 老宿主章节须标注历史`)
    assert.ok(!text.includes('~0.2.2-rc.5'), `${label} 不得再写旧引擎范围`)
    assert.ok(!text.includes('24 基线行') && !text.includes('24 baseline rows'), `${label} 不得再写 24 基线行`)
    assert.ok(!text.includes('26 行') && !text.includes('23 行'), `${label} 不得再写 26/23 行旧基线`)
  }

  for (const [label, text] of [['docs/agent-teams.md', teamsZh], ['docs/en/agent-teams.md', teamsEn]]) {
    assert.ok(text.includes('^0.4.0-rc.2 || ^0.4.1-alpha.1'), `${label} 须写新宿主范围`)
    assert.ok(text.includes('tools.cua') && text.includes('cua_run_code'), `${label} 须写 CUA 分代`)
    assert.ok(/历史/.test(text) || /historical/.test(text), `${label} 老一代章节须标注历史`)
    assert.ok(!text.includes('~0.2.2-rc.5'), `${label} 不得再写旧引擎范围`)
    assert.ok(!text.includes('0.3.0-rc.3'), `${label} 不得再写 CUA 0.3 默认开启口径`)
  }

  for (const [label, text] of [['docs/development.md', devZh], ['docs/en/development.md', devEn]]) {
    assert.ok(text.includes('96'), `${label} 须写最终 96 条测试`)
    assert.ok(text.includes('0.4.1'), `${label} 须写 fixtures 为 0.4.1 官方预置`)
    assert.ok(!text.includes('90 条') && !text.includes('90 tests'), `${label} 不得保留旧 90 条计数`)
  }

  assert.ok(changelog.startsWith('# Changelog\n\n## 0.6.0\n'), 'CHANGELOG 顶部须新增 0.6.0 一节')
  for (const token of ['0.4.0-rc.2', '0.4.1-alpha.1', '^0.4.0-rc.2 || ^0.4.1-alpha.1', 'broken', '96 条', '29', '28']) {
    assert.ok(changelog.includes(token), `CHANGELOG 0.6.0 须包含 ${token}`)
  }
  const changelog060 = changelog.slice(changelog.indexOf('## 0.6.0'), changelog.indexOf('## 0.5.0'))
  for (const token of [
    '独立验收已在隔离 `DSH_HOME` 的真实 **0.4.0-rc.2** 上确认',
    '0.4.1-alpha.1',
    '--dump-config',
    'TRANSPORT',
    'sdk-preset',
    '未执行',
  ]) {
    assert.ok(changelog060.includes(token), `CHANGELOG 0.6.0 验证段须包含 ${token}`)
  }
  assert.ok(!changelog060.includes('由验收环节另核'), 'CHANGELOG 0.6.0 不得再写待验收')
  assert.ok(!changelog060.includes('不写成真实宿主已测'), 'CHANGELOG 0.6.0 不得保留旧未验证口径')

  for (const term of ['预置加载失败（broken）', 'lead-ptc / lead-cordis', 'PTC（programmatic tool calling）']) {
    assert.ok(glossary.includes(term), `GLOSSARY.md 须更新 ${term}`)
  }
  assert.ok(glossary.includes('allowParentModel'), 'GLOSSARY.md 同模型专家词条须同步 allowParentModel')
  assert.ok(glossary.includes('tools.cua'), 'GLOSSARY.md 须写 tools.cua 分代')

  assert.ok(skillBody.includes('tools.cua'), 'SKILL.md 须写 raw tools.cua')
  assert.ok(skillBody.includes('allowParentModel'), 'SKILL.md 须写 allowParentModel')
  assert.ok(skillBody.includes('standard'), 'SKILL.md 须写成员预置 standard')

  const plugin = await loadPlugin()
  assert.equal(plugin.LEAD_ROLE_SECTION.trim().length, 465, 'LEAD_ROLE_SECTION 保持 465 字不改')
})
