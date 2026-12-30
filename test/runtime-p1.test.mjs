import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  PROGRAM_WRITE_TOOLS,
  createLeadWriteGuard,
  extractPatchPaths,
  inspectRunCodeWrite,
  installLeadWriteGuard,
  isScratchControlPath,
} from '../lib/guard.js'
import {
  collectDescendantSessions,
  createObservabilityTools,
  readRecentActivity,
} from '../lib/observability.js'
import { createLifecycleManager } from '../lib/lifecycle.js'
import { createDecisionInbox } from '../lib/decisions.js'

const tempDirs = []

function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/**
 * Verify a tool definition conforms to DSH `assertToolDefinition` (0.4.x).
 *
 * @param {any} tool
 */
function assertDshToolDefinition(tool) {
  assert.equal(typeof tool.name, 'string')
  assert.ok(tool.name.length > 0 && tool.name !== 'run_code')
  assert.equal(typeof tool.description, 'string')
  assert.ok(tool.description.length > 0)
  assert.equal(tool.parameters?.type, 'object')
  assert.equal(typeof tool.execute, 'function')
  assert.equal(typeof tool.output, 'object')
  assert.equal(tool.output.schema?.type, 'string')
  assert.equal(typeof tool.output.render, 'function')
  const rendered = tool.output.render({}, 'sample')
  assert.deepEqual(rendered, [{ type: 'text', text: 'sample' }])
}

/**
 * Build a minimal event-emitter mock Cordis context.
 */
function createMockCtx(services = {}) {
  const listeners = new Map()
  const injected = []

  const ctx = {
    get(key) {
      return services[key]
    },
    inject(deps, callback) {
      injected.push({ deps, callback })
      const scoped = { ...services, get: ctx.get, on: ctx.on }
      return callback(scoped)
    },
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(handler)
      return () => {
        listeners.get(event)?.delete(handler)
      }
    },
    emit(event, payload) {
      const results = []
      for (const fn of listeners.get(event) ?? []) {
        results.push(fn(payload))
      }
      return results
    },
    _injected: injected,
  }
  return ctx
}

describe('lib/guard.js — Lead 根会话写守卫', () => {
  const cwd = '/workspace/project'
  const leadAgent = { id: 'lead-root-1', role: 'lead', session: { id: 'lead-root-1', header: { cwd } } }
  const subagent = { id: 'mate-1', role: 'subagent', session: { id: 'mate-1', header: { cwd, origin: 'subagent' } } }
  const officialAgent = { id: 'ptc-1', role: 'official', session: { id: 'ptc-1', header: { cwd } } }
  const guard = createLeadWriteGuard({ isLeadRoot: (agent) => agent?.role === 'lead' })

  it('isScratchControlPath 放行 .scratch/ 子路径并拦截路径逃逸与前缀混淆', () => {
    assert.equal(isScratchControlPath('.scratch/effort-1/anchor.md', cwd), true)
    assert.equal(isScratchControlPath('/workspace/project/.scratch/effort-1/leftovers.md', cwd), true)
    assert.equal(isScratchControlPath('.scratch/anchor.md', undefined), true)

    assert.equal(isScratchControlPath('lib/index.js', cwd), false)
    assert.equal(isScratchControlPath('/workspace/project/lib/index.js', cwd), false)
    assert.equal(isScratchControlPath('.scratch/../lib/index.js', cwd), false)
    assert.equal(isScratchControlPath('.scratch/effort/../../src/app.js', cwd), false)
    assert.equal(isScratchControlPath('.scratch\\..\\src\\app.js', cwd), false)
    assert.equal(isScratchControlPath('.scratch-evil/anchor.md', cwd), false)
    assert.equal(isScratchControlPath('.scratch', cwd), false)
    assert.equal(isScratchControlPath('/etc/passwd', undefined), false)
  })

  it('extractPatchPaths 提取 Add/Update/Delete/Move to 全部路径', () => {
    const patch = [
      '*** Begin Patch',
      '*** Add File: .scratch/e1/anchor.md',
      '+hello',
      '*** Update File: .scratch/e1/leftovers.md',
      '*** Move to: src/escaped.js',
      '*** Delete File: README.md',
      '*** End Patch',
    ].join('\n')
    assert.deepEqual(extractPatchPaths(patch), [
      '.scratch/e1/anchor.md',
      '.scratch/e1/leftovers.md',
      'src/escaped.js',
      'README.md',
    ])
  })

  it('Lead 改业务文件（write / edit / str_replace_editor / apply_patch / run_code）全部被拦截', () => {
    for (const toolName of ['write', 'edit', 'str_replace_editor']) {
      const denial = guard({
        name: toolName,
        agent: leadAgent,
        arguments: { file_path: 'lib/index.js', content: 'x' },
      })
      assert.equal(typeof denial, 'string', `${toolName} 应返回拒绝字符串`)
      assert.match(denial, /Lead 根会话禁止/)
    }

    // 路径逃逸拦截
    const escapeDenial = guard({
      name: 'write',
      agent: leadAgent,
      arguments: { path: '.scratch/e1/../../lib/index.js' },
    })
    assert.equal(typeof escapeDenial, 'string')

    // apply_patch 混入非 .scratch 路径被拦截
    const patchDenial = guard({
      name: 'apply_patch',
      agent: leadAgent,
      arguments: {
        input: [
          '*** Begin Patch',
          '*** Update File: .scratch/e1/anchor.md',
          '*** Move to: src/hack.js',
          '*** End Patch',
        ].join('\n'),
      },
    })
    assert.equal(typeof patchDenial, 'string')
    assert.match(patchDenial, /src\/hack\.js/)

    // run_code 直接调用 Node 写盘 API（含注释伪装与 bracket 调用）被拦截
    const runCodeDenial1 = guard({
      name: 'run_code',
      agent: leadAgent,
      arguments: { code: `fs.writeFileSync('lib/index.js', 'hack') // .scratch/fake` },
    })
    assert.equal(typeof runCodeDenial1, 'string')
    assert.match(runCodeDenial1, /writeFileSync/)

    const runCodeDenial2 = guard({
      name: 'run_code',
      agent: leadAgent,
      arguments: { code: `fs['unlinkSync']('package.json')` },
    })
    assert.equal(typeof runCodeDenial2, 'string')

    const runCodeDenial3 = inspectRunCodeWrite(`fs.renameSync('.scratch/a.md', 'src/b.js')`, cwd)
    assert.equal(runCodeDenial3.blocked, true)
    assert.deepEqual(runCodeDenial3.apis, ['renameSync'])
  })

  it('Lead 改 .scratch/ 台账与常规控制面/只读工具放行；子代理与官方预置全部放行', () => {
    // Lead 写 .scratch 台账放行
    assert.equal(
      guard({ name: 'write', agent: leadAgent, arguments: { file_path: '.scratch/e1/anchor.md' } }),
      undefined,
    )
    assert.equal(
      guard({
        name: 'edit',
        agent: leadAgent,
        arguments: { path: '/workspace/project/.scratch/e1/leftovers.md' },
      }),
      undefined,
    )
    assert.equal(
      guard({
        name: 'apply_patch',
        agent: leadAgent,
        arguments: {
          input: '*** Begin Patch\n*** Update File: .scratch/e1/anchor.md\n*** End Patch',
        },
      }),
      undefined,
    )
    assert.equal(
      guard({
        name: 'run_code',
        agent: leadAgent,
        arguments: {
          code: `
            const p = path.join(cwd, '.scratch', 'e1', 'anchor.md');
            fs.writeFileSync(p, '# anchor');
            await tools.team_task_update({ id: 'T1', status: 'in_progress' });
            await tools.send_message({ to: 'coder', content: 'go' });
          `,
        },
      }),
      undefined,
    )
    // bash / pwsh 不全面禁止
    assert.equal(
      guard({ name: 'bash', agent: leadAgent, arguments: { command: 'git status' } }),
      undefined,
    )
    assert.equal(
      guard({ name: 'pwsh', agent: leadAgent, arguments: { command: 'Get-ChildItem' } }),
      undefined,
    )

    // 子代理与官方预置改业务文件全部放行
    for (const agent of [subagent, officialAgent]) {
      assert.equal(
        guard({ name: 'write', agent, arguments: { file_path: 'lib/index.js' } }),
        undefined,
      )
      assert.equal(
        guard({ name: 'run_code', agent, arguments: { code: `fs.writeFileSync('lib/index.js', 'ok')` } }),
        undefined,
      )
    }
  })

  it('cua_run_code 走同一写守卫：code/program 写业务文件被拒，.scratch、只读/桌面观察与子代理/官方预置放行', () => {
    // `{ code, description }` 写业务文件被拒，拒绝文案带实际工具名 cua_run_code
    const cuaCodeDenial = guard({
      name: 'cua_run_code',
      agent: leadAgent,
      arguments: {
        code: `await fs.writeFile('lib/index.js', 'hack')`,
        description: 'write business file',
      },
    })
    assert.equal(typeof cuaCodeDenial, 'string', 'cua_run_code 写业务文件必须返回拒绝字符串')
    assert.match(cuaCodeDenial, /cua_run_code/, 'cua_run_code 拒绝文案必须带实际工具名')
    assert.match(cuaCodeDenial, /writeFile/, 'cua_run_code 拒绝文案必须列出命中的写盘 API')

    // 兼容旧探针 `{ program }`：unlinkSync 同样被拒
    const cuaProgramDenial = guard({
      name: 'cua_run_code',
      agent: leadAgent,
      arguments: { program: `fs.unlinkSync('package.json')` },
    })
    assert.equal(typeof cuaProgramDenial, 'string', 'cua_run_code 旧 program 探针写业务文件必须被拒')
    assert.match(cuaProgramDenial, /cua_run_code/)
    assert.match(cuaProgramDenial, /unlinkSync/)

    // inspectRunCodeWrite 第三参传入工具名时文案带实际工具名；默认仍兼容 run_code
    const cuaInspection = inspectRunCodeWrite(`fs.writeFileSync('src/app.js', 'x')`, cwd, 'cua_run_code')
    assert.equal(cuaInspection.blocked, true)
    assert.match(cuaInspection.reason ?? '', /禁止在 cua_run_code 中/)
    const defaultInspection = inspectRunCodeWrite(`fs.writeFileSync('src/app.js', 'x')`, cwd)
    assert.equal(defaultInspection.blocked, true)
    assert.match(defaultInspection.reason ?? '', /禁止在 run_code 中/)
    assert.ok(!(defaultInspection.reason ?? '').includes('cua_run_code'), '默认调用不得把 run_code 文案改成 cua_run_code')

    // 写 .scratch/ 台账放行
    assert.equal(
      guard({
        name: 'cua_run_code',
        agent: leadAgent,
        arguments: {
          code: `const p = path.join(cwd, '.scratch', 'e1', 'cua.md'); await fs.writeFile(p, 'ledger')`,
          description: 'append scratch ledger',
        },
      }),
      undefined,
    )

    // 只读 / 桌面只 observe 的程序放行
    assert.equal(
      guard({
        name: 'cua_run_code',
        agent: leadAgent,
        arguments: {
          code: `
            const screenshot = await cua.getScreenshot();
            const windows = await cua.listWindows();
            const text = fs.readFileSync('src/app.js', 'utf8');
            await tools.send_message({ agent: 'coder', message: 'read-only check done' });
            console.log(screenshot, windows, text);
          `,
          description: 'observe desktop only and read files',
        },
      }),
      undefined,
    )

    // 子代理与官方预置的 cua_run_code 全部放行
    for (const agent of [subagent, officialAgent]) {
      assert.equal(
        guard({
          name: 'cua_run_code',
          agent,
          arguments: { code: `fs.writeFileSync('lib/index.js', 'ok')`, description: 'write' },
        }),
        undefined,
      )
    }
  })

  it('raw cua（0.4.1 lead-ptc 的 tools.cua）不带 JS 程序载荷，不在静态扫描面，直接放行', () => {
    // 0.4.1+ lead-ptc 用 exposedTool: cua：PTC SDK 里是 tools.cua 的桌面请求对象，
    // 不是 { code, description } 程序，因此 guard 不按 Node 写盘规则拦它。
    assert.equal(
      guard({
        name: 'cua',
        agent: leadAgent,
        arguments: { action: 'click', x: 10, y: 20 },
      }),
      undefined,
    )
    assert.equal(
      guard({
        name: 'cua',
        agent: leadAgent,
        arguments: { request: { action: 'getState' } },
      }),
      undefined,
    )
    assert.ok(!PROGRAM_WRITE_TOOLS.has('cua'), 'PROGRAM_WRITE_TOOLS 只含 run_code 与 cua_run_code，不含 raw cua')
    assert.ok(PROGRAM_WRITE_TOOLS.has('run_code') && PROGRAM_WRITE_TOOLS.has('cua_run_code'), 'run_code 与 cua_run_code 仍受静态扫描')
  })

  it('installLeadWriteGuard 通过 ctx.inject(["tools"]) 注册到 tools.guard', () => {
    const installed = []
    const ctx = createMockCtx({
      tools: {
        guard(fn) {
          installed.push(fn)
          return () => {}
        },
      },
    })
    installLeadWriteGuard(ctx, { isLeadRoot: (a) => a?.role === 'lead' })
    assert.equal(installed.length, 1)
    assert.equal(typeof installed[0]({ name: 'write', agent: leadAgent, arguments: { file_path: 'src/a.js' } }), 'string')
  })
})

describe('lib/observability.js — lead_activity 与 lead_job_kill', () => {
  const rootAgent = { id: 'lead-1', session: { id: 'lead-1' } }

  it('工具定义满足 DSH assertToolDefinition 契约', () => {
    const ctx = createMockCtx()
    const tools = createObservabilityTools(ctx, rootAgent)
    assert.equal(tools.length, 2)
    for (const tool of tools) assertDshToolDefinition(tool)
  })

  it('lead_activity 在线倒序扫描（零磁盘 IO）、PTC 解析、outcome=error 过滤与长文本截断', async () => {
    const longErr = 'E'.repeat(500)
    const events = [
      { seq: 0, time: 100, type: 'tool/call', data: { name: 'read', arguments: '{"path":"a.js"}' } },
      { seq: 1, time: 101, type: 'tool/result', data: { message: { isError: false, content: [{ type: 'text', text: 'ok' }] } } },
      { seq: 2, time: 102, type: 'tool/ptc-dispatch-start', data: { name: 'grep', arguments: { pattern: 'foo' } } },
      {
        seq: 3,
        time: 103,
        type: 'tool/ptc-dispatch',
        data: { name: 'grep', isError: true, content: [{ type: 'text', text: longErr }], error: { code: 'GREP_FAIL' } },
      },
      { seq: 4, time: 104, type: 'job/registered', data: { jobId: 'bash-1', kind: 'bash', label: 'npm test' } },
      { seq: 5, time: 105, type: 'job/settled', data: { jobId: 'bash-1', status: 'failed', detail: 'exit code 1' } },
      {
        seq: 6,
        time: 106,
        type: 'llm/retry',
        data: { provider: 'deepseek', retry: 1, maxRetries: 3, delayMs: 500, failure: { code: 'RATE_LIMIT', message: '429' } },
      },
      { seq: 7, time: 107, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '正在重试' }] } } },
      { seq: 8, time: 108, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ]

    let diskOpenCalled = false
    const liveMember = {
      id: 'mate-live',
      status: 'running',
      session: {
        id: 'mate-live',
        seq: events.length,
        header: { parentSession: 'lead-1' },
        eventAt: (seq) => events[seq],
      },
    }

    const ctx = createMockCtx({
      agents: {
        get: (id) => (id === 'mate-live' ? liveMember : undefined),
        list: () => [rootAgent, liveMember],
      },
      subagents: {
        listDescendants: async () => [{ kind: 'child', id: 'mate-live', name: 'coder', path: 'coder', parentId: 'lead-1', depth: 1 }],
        resolveName: async (_caller, name) => {
          if (name === 'coder' || name === 'mate-live') return 'mate-live'
          throw new Error('AGENT_NAME_NOT_FOUND')
        },
      },
      sessionPersistence: {
        open: async () => {
          diskOpenCalled = true
          throw new Error('should not hit disk for live session')
        },
      },
    })

    const [leadActivity] = createObservabilityTools(ctx, rootAgent)

    // 全部关键事件
    const allOut = await leadActivity.execute({ agent: 'coder', limit: 20 }, { agent: rootAgent })
    assert.equal(diskOpenCalled, false)
    assert.match(allOut, /来源=live/)
    assert.match(allOut, /tool\/ptc-dispatch: grep ERROR\(GREP_FAIL\)/)
    assert.match(allOut, /job\/settled: bash-1 status=failed/)
    assert.match(allOut, /llm\/retry: deepseek #1\/3/)
    // 验证每行截断保护（每行 <= 245 字符含前缀 `- `）
    for (const line of allOut.split('\n').slice(1)) {
      assert.ok(line.length <= 245, `输出行过长：${line.length}`)
    }

    // outcome=error 仅保留错误结果/失败作业/retry
    const errOut = await leadActivity.execute({ agent: 'coder', outcome: 'error' }, { agent: rootAgent })
    assert.match(errOut, /tool\/ptc-dispatch: grep ERROR/)
    assert.match(errOut, /job\/settled: bash-1 status=failed/)
    assert.match(errOut, /llm\/retry: deepseek/)
    assert.doesNotMatch(errOut, /tool\/call:/)
    assert.doesNotMatch(errOut, /job\/registered:/)
    assert.doesNotMatch(errOut, /turn\/end:/)

    // 越权访问其他子树成员被拒绝
    const denied = await leadActivity.execute({ agent: 'foreign-session-99' }, { agent: rootAgent })
    assert.match(denied, /拒绝访问/)
  })

  it('lead_activity 冷会话使用 sessionPersistence 有界尾读并关闭句柄', async () => {
    const totalEvents = 5000
    const readOffsets = []
    let closed = false

    const ctx = createMockCtx({
      agents: { get: () => undefined, list: () => [rootAgent] },
      subagents: {
        listDescendants: async () => [{ kind: 'child', id: 'mate-cold', name: 'reviewer', path: 'reviewer', parentId: 'lead-1', depth: 1 }],
      },
      sessionPersistence: {
        stat: async (id) => ({ header: { id }, eventCount: totalEvents }),
        open: async (id, mode) => {
          assert.equal(id, 'mate-cold')
          assert.equal(mode, 'read')
          return {
            async read(offset, length) {
              readOffsets.push({ offset, length })
              const out = []
              for (let seq = offset; seq < offset + length; seq += 1) {
                if (seq === totalEvents - 1) {
                  out.push({ seq, type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
                } else if (seq === totalEvents - 2) {
                  out.push({ seq, type: 'tool/ptc-dispatch', data: { name: 'read', isError: false, content: [{ type: 'text', text: 'done' }] } })
                } else {
                  out.push({ seq, type: 'step/start', data: { turn: 1, step: 1 } })
                }
              }
              return { events: out }
            },
            async close() {
              closed = true
            },
          }
        },
      },
    })

    const activity = await readRecentActivity(ctx, 'mate-cold', { limit: 2 })
    assert.equal(activity.source, 'cold')
    assert.equal(closed, true)
    assert.equal(activity.entries.length, 2)
    // 绝不从 offset 0 全量读取 5000 条日志
    assert.ok(readOffsets.length >= 1)
    assert.ok(readOffsets.every((r) => r.offset >= totalEvents - 400), `出现越界全量读：${JSON.stringify(readOffsets)}`)

    const descendants = await collectDescendantSessions(ctx, rootAgent)
    assert.equal(descendants.length, 1)
    assert.equal(descendants[0].sessionId, 'mate-cold')
    assert.equal(descendants[0].online, false)
  })

  it('lead_job_kill 校验子树归属后终止作业，并拒绝越权或不存在的 job', async () => {
    const killedCalls = []
    const jobStore = new Map([
      ['bash-child-1', { jobId: 'bash-child-1', owner: 'mate-a', status: 'running' }],
      ['bash-foreign-1', { jobId: 'bash-foreign-1', owner: 'other-lead-mate', status: 'running' }],
    ])

    const ctx = createMockCtx({
      agents: { get: () => undefined, list: () => [rootAgent] },
      subagents: {
        listDescendants: async () => [
          { kind: 'child', id: 'mate-a', name: 'worker-a', path: 'worker-a', parentId: 'lead-1', depth: 1 },
          { kind: 'child', id: 'mate-b', name: 'worker-b', path: 'worker-b', parentId: 'lead-1', depth: 1 },
        ],
      },
      jobs: {
        get(jobId, owner) {
          const rec = jobStore.get(jobId)
          if (!rec || rec.owner !== owner) throw new Error('JOB_NOT_FOUND_OR_FOREIGN')
          return rec
        },
        kill(jobId, owner, reason) {
          killedCalls.push({ jobId, owner, reason })
          return jobId === 'bash-child-1' ? 'requested' : 'already-finished'
        },
      },
    })

    const [, leadJobKill] = createObservabilityTools(ctx, rootAgent)

    // 归属校验通过并 kill
    const okOut = await leadJobKill.execute({ job_id: 'bash-child-1', agent: 'worker-a', reason: 'stale build' }, { agent: rootAgent })
    assert.match(okOut, /requested/)
    assert.deepEqual(killedCalls, [{ jobId: 'bash-child-1', owner: 'mate-a', reason: 'stale build' }])

    // 越权 job 拒绝（严禁盲杀）
    const foreignOut = await leadJobKill.execute({ job_id: 'bash-foreign-1' }, { agent: rootAgent })
    assert.match(foreignOut, /拒绝终止/)
    assert.equal(killedCalls.length, 1)

    // 不存在的 job 拒绝
    const missingOut = await leadJobKill.execute({ job_id: 'bash-nope' }, { agent: rootAgent })
    assert.match(missingOut, /拒绝终止/)
    assert.equal(killedCalls.length, 1)
  })
})

describe('lib/lifecycle.js — lead_compact 与 lead_switch_model', () => {
  const rootAgent = { id: 'lead-root', session: { id: 'lead-root' } }

  it('lead_compact 直调 compaction.compactNow 与隔离预置回退 /compact', async () => {
    const compactNowCalls = []
    const commandExecCalls = []

    const idleDirectAgent = {
      id: 'mate-direct',
      status: 'idle',
      session: { id: 'mate-direct', header: { parentSession: 'lead-root' } },
      ctx: {
        get: (name) =>
          name === 'compaction'
            ? {
                async compactNow(agent, signal) {
                  compactNowCalls.push({ id: agent.id, hasSignal: Boolean(signal) })
                  return { summary: 'ok' }
                },
              }
            : undefined,
      },
    }

    const idleIsolatedAgent = {
      id: 'mate-isolated',
      status: 'idle',
      session: { id: 'mate-isolated', header: { parentSession: 'lead-root' } },
      ctx: { get: () => undefined },
    }

    const ctx = createMockCtx({
      agents: {
        get: (id) => (id === 'mate-direct' ? idleDirectAgent : id === 'mate-isolated' ? idleIsolatedAgent : undefined),
        list: () => [rootAgent, idleDirectAgent, idleIsolatedAgent],
      },
      subagents: {
        listDescendants: async () => [
          { kind: 'child', id: 'mate-direct', name: 'direct', path: 'direct', parentId: 'lead-root', depth: 1 },
          { kind: 'child', id: 'mate-isolated', name: 'isolated', path: 'isolated', parentId: 'lead-root', depth: 1 },
        ],
      },
      commands: {
        find: (_agent, name) => (name === 'compact' ? { name: 'compact' } : undefined),
        async execute(agent, line, attachments, signal) {
          commandExecCalls.push({ id: agent.id, line, attachments, hasSignal: Boolean(signal) })
          return { commandId: 'cmd-1', result: { kind: 'success', text: 'compacted via command' } }
        },
      },
    })

    const manager = createLifecycleManager(ctx)
    const tools = manager.createTools(rootAgent)
    for (const tool of tools) assertDshToolDefinition(tool)
    const [leadCompact] = tools

    const res1 = await leadCompact.execute({ agent: 'direct' }, { agent: rootAgent })
    assert.match(res1, /compaction\.compactNow/)
    assert.equal(compactNowCalls.length, 1)

    const res2 = await leadCompact.execute({ agent: 'isolated' }, { agent: rootAgent })
    assert.match(res2, /commands:\/compact/)
    assert.equal(commandExecCalls.length, 1)
    assert.equal(commandExecCalls[0].line, '/compact')
  })

  it('lead_compact 运行中与离线延迟压缩：idle 触发 + agent/created 非阻塞 whenIdle 无死锁', async () => {
    const compactedIds = []
    const runningAgent = {
      id: 'mate-busy',
      status: 'running',
      session: { id: 'mate-busy', header: { parentSession: 'lead-root' } },
      ctx: {
        get: (name) =>
          name === 'compaction'
            ? {
                async compactNow(agent) {
                  compactedIds.push(agent.id)
                  return { summary: 'done' }
                },
              }
            : undefined,
      },
    }

    const ctx = createMockCtx({
      agents: {
        get: (id) => (id === 'mate-busy' ? runningAgent : undefined),
        list: () => [rootAgent, runningAgent],
      },
      subagents: {
        listDescendants: async () => [
          { kind: 'child', id: 'mate-busy', name: 'busy', path: 'busy', parentId: 'lead-root', depth: 1 },
          { kind: 'child', id: 'mate-offline', name: 'offline', path: 'offline', parentId: 'lead-root', depth: 1 },
        ],
      },
    })

    const manager = createLifecycleManager(ctx)
    const dispose = manager.attach()
    const [leadCompact] = manager.createTools(rootAgent)

    // 1. running -> 排队并在 agent/status=idle 后异步压缩
    const busyMsg = await leadCompact.execute({ agent: 'busy' }, { agent: rootAgent })
    assert.match(busyMsg, /延迟压缩/)
    assert.ok(manager.getPendingState().compactions['mate-busy'])

    runningAgent.status = 'idle'
    ctx.emit('agent/status', { agent: runningAgent, status: 'idle' })
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(compactedIds, ['mate-busy'])
    assert.equal(manager.getPendingState().compactions['mate-busy'], undefined)

    // 2. offline -> 排队，agent/created 回调必须同步返回 undefined（防死锁），whenIdle resolve 后触发压缩
    const offlineMsg = await leadCompact.execute({ agent: 'offline' }, { agent: rootAgent })
    assert.match(offlineMsg, /离线未加载/)
    assert.ok(manager.getPendingState().compactions['mate-offline'])

    let releaseWhenIdle
    const whenIdlePromise = new Promise((resolve) => {
      releaseWhenIdle = resolve
    })
    const resumedAgent = {
      id: 'mate-offline',
      status: 'idle',
      session: { id: 'mate-offline', header: { parentSession: 'lead-root' } },
      whenIdle: () => whenIdlePromise,
      ctx: {
        get: (name) =>
          name === 'compaction'
            ? {
                async compactNow(agent) {
                  compactedIds.push(agent.id)
                  return { summary: 'resumed' }
                },
              }
            : undefined,
      },
    }

    const listenerReturns = ctx.emit('agent/created', { agent: resumedAgent, source: 'resume' })
    // 关键断言：agent/created 回调同步返回 undefined，而非 Promise
    assert.deepEqual(listenerReturns, [undefined])
    assert.deepEqual(compactedIds, ['mate-busy'])

    // 模拟宿主结束创建流程后 whenIdle 释放
    releaseWhenIdle()
    await new Promise((r) => setTimeout(r, 15))
    assert.deepEqual(compactedIds, ['mate-busy', 'mate-offline'])
    dispose()
  })

  it('lead_switch_model 安全边界立即生效，回合中途暂存并在 agent/inbox/claimed 生效', async () => {
    const selectedHistory = []
    let boundary = { openTurnStartSeq: null, lastStepStartSeq: 4 }

    const member = {
      id: 'mate-route',
      status: 'running',
      session: { id: 'mate-route', header: { parentSession: 'lead-root' } },
      model: {
        select(sel) {
          selectedHistory.push(sel)
        },
      },
    }

    const ctx = createMockCtx({
      agents: {
        get: (id) => (id === 'mate-route' ? member : undefined),
        list: () => [rootAgent, member],
        turnBoundaryOf: () => boundary,
      },
      subagents: {
        listDescendants: async () => [
          { kind: 'child', id: 'mate-route', name: 'coder', path: 'coder', parentId: 'lead-root', depth: 1 },
          { kind: 'child', id: 'mate-cold', name: 'cold', path: 'cold', parentId: 'lead-root', depth: 1 },
        ],
      },
    })

    const manager = createLifecycleManager(ctx)
    const dispose = manager.attach()
    const [, leadSwitchModel] = manager.createTools(rootAgent)

    // 1. 安全边界（openTurnStartSeq === null）立即生效
    const immediateOut = await leadSwitchModel.execute(
      { agent: 'coder', provider: 'deepseek', model: 'deepseek-reasoner', reasoning_effort: 'high' },
      { agent: rootAgent },
    )
    assert.match(immediateOut, /立即/)
    assert.deepEqual(selectedHistory, [{ provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' }])

    // 2. 回合中途（openTurnStartSeq !== null && lastStepStartSeq > openTurnStartSeq）暂存到 pendingRoutes
    boundary = { openTurnStartSeq: 5, lastStepStartSeq: 6 }
    const heldOut = await leadSwitchModel.execute(
      { agent: 'coder', provider: 'openai', model: 'gpt-5.4' },
      { agent: rootAgent },
    )
    assert.match(heldOut, /暂存/)
    assert.equal(selectedHistory.length, 1)
    assert.equal(manager.getPendingState().routes['mate-route']?.model, 'gpt-5.4')

    // 到达下一回合边界（agent/inbox/claimed）自动调用 target.model.select
    ctx.emit('agent/inbox/claimed', { agent: member, turn: 2 })
    assert.equal(selectedHistory.length, 2)
    assert.deepEqual(selectedHistory[1], { provider: 'openai', model: 'gpt-5.4' })
    assert.equal(manager.getPendingState().routes['mate-route'], undefined)

    // 3. 离线成员写入 pendingRoutes，恢复上线（agent/created）自动应用
    const offlineOut = await leadSwitchModel.execute(
      { agent: 'cold', provider: 'anthropic', model: 'claude-sonnet-4' },
      { agent: rootAgent },
    )
    assert.match(offlineOut, /离线/)
    assert.equal(manager.getPendingState().routes['mate-cold']?.model, 'claude-sonnet-4')

    const coldSelected = []
    boundary = { openTurnStartSeq: null, lastStepStartSeq: null }
    ctx.emit('agent/created', {
      agent: {
        id: 'mate-cold',
        status: 'idle',
        session: { id: 'mate-cold' },
        model: { select: (s) => coldSelected.push(s) },
      },
      source: 'resume',
    })
    assert.deepEqual(coldSelected, [{ provider: 'anthropic', model: 'claude-sonnet-4' }])
    assert.equal(manager.getPendingState().routes['mate-cold'], undefined)
    dispose()
  })
})

describe('lib/decisions.js — 非阻塞待决策收件箱与 /decide', () => {
  it('post / list / clear 原子落盘、/decide running->inject 与 idle->followup、systemPrompt.context Prefix Cache 纪律', async () => {
    const dir = makeTempDir('dsh-lead-decisions-')
    const injectedMsgs = []
    const followupMsgs = []

    const leadAgent = {
      id: 'lead-session-42',
      role: 'lead',
      status: 'running',
      session: { id: 'lead-session-42', header: { cwd: dir } },
      inject(msg) {
        injectedMsgs.push(msg)
      },
      followup(msg) {
        followupMsgs.push(msg)
      },
    }
    const subagent = {
      id: 'sub-session-1',
      role: 'subagent',
      status: 'idle',
      session: { id: 'sub-session-1', header: { cwd: dir } },
    }

    const ctx = createMockCtx()
    const inbox = createDecisionInbox(ctx, {
      isLeadRoot: (a) => a?.role === 'lead',
      storageDir: dir,
    })

    const tools = inbox.createTools(leadAgent)
    assert.equal(tools.length, 3)
    for (const tool of tools) assertDshToolDefinition(tool)
    const [postTool, listTool, clearTool] = tools

    // 0 条时 systemPrompt.context 必须返回空串（守住 Prefix Cache）
    assert.equal(inbox.promptContextDefinition.name, 'lead-mode:decisions')
    assert.equal(inbox.promptContextDefinition.order, 90)
    assert.equal(inbox.promptContextDefinition.text({ agent: leadAgent }), '')
    assert.equal(inbox.promptContextDefinition.text({ agent: subagent }), '')

    // 登记 D1 和 D2
    const post1 = await postTool.execute(
      {
        title: '缓存后端选型',
        options: [
          { key: '1', label: 'SQLite 本地落盘', recommended: true },
          { key: '2', label: 'Redis 外部服务' },
        ],
        kind: 'single',
        allow_custom: true,
        reference: 'docs/cache.md',
      },
      { agent: leadAgent },
    )
    assert.match(post1, /D1/)

    const post2 = await postTool.execute(
      {
        title: '发布渠道确认',
        options: [
          { key: 'a', label: 'GitHub Release' },
          { key: 'b', label: 'npm Registry' },
        ],
        kind: 'multi',
        allow_custom: false,
      },
      { agent: leadAgent },
    )
    assert.match(post2, /D2/)

    // 验证原子落盘且无残留 .tmp 文件
    const files = readdirSync(dir)
    assert.equal(files.length, 1)
    assert.ok(files[0].endsWith('.json'))
    const rawDoc = JSON.parse(readFileSync(join(dir, files[0]), 'utf8'))
    assert.equal(rawDoc.rootSessionId, 'lead-session-42')
    assert.equal(rawDoc.items.length, 2)

    // pending > 0 时 Lead 根会话收到单行提示，子代理仍为空串
    assert.equal(
      inbox.promptContextDefinition.text({ agent: leadAgent }),
      'Pending decisions: 2（用 lead_decision_list 查看，用户可用 /decide 拍板）',
    )
    assert.equal(inbox.promptContextDefinition.text({ agent: subagent }), '')

    // /decide 无参数列出 pending 项
    const cmdList = inbox.commandDefinition.handler({ agent: leadAgent, rawInput: '' })
    assert.equal(cmdList.kind, 'success')
    assert.match(cmdList.text, /\[D1\]/)
    assert.match(cmdList.text, /\[推荐\]/)
    assert.match(cmdList.text, /\[D2\]/)

    // running 状态下 /decide D1 1 走 agent.inject
    leadAgent.status = 'running'
    const decide1 = inbox.commandDefinition.handler({ agent: leadAgent, rawInput: 'D1 1' })
    assert.equal(decide1.kind, 'success')
    assert.match(decide1.text, /SQLite 本地落盘/)
    assert.equal(injectedMsgs.length, 1)
    assert.equal(followupMsgs.length, 0)
    assert.equal(injectedMsgs[0].role, 'user')
    assert.match(injectedMsgs[0].content[0].text, /D1/)
    assert.match(injectedMsgs[0].content[0].text, /SQLite 本地落盘/)

    // allow_custom=false 拒绝非法自定义回答
    const invalidCustom = inbox.commandDefinition.handler({ agent: leadAgent, rawInput: 'D2 随便发' })
    assert.equal(invalidCustom.kind, 'error')

    // idle 状态下 /decide D2 a,b 走 agent.followup
    leadAgent.status = 'idle'
    const decide2 = inbox.commandDefinition.handler({ agent: leadAgent, rawInput: 'd2 a,b' })
    assert.equal(decide2.kind, 'success')
    assert.equal(injectedMsgs.length, 1)
    assert.equal(followupMsgs.length, 1)
    assert.match(followupMsgs[0].content[0].text, /GitHub Release/)
    assert.match(followupMsgs[0].content[0].text, /npm Registry/)

    // 全部拍板后 pending=0，systemPrompt.context 重新返回空串
    assert.equal(inbox.promptContextDefinition.text({ agent: leadAgent }), '')

    // lead_decision_list 筛选 answered
    const answeredList = await listTool.execute({ status: 'answered' }, { agent: leadAgent })
    assert.match(answeredList, /\[D1\]/)
    assert.match(answeredList, /\[D2\]/)

    // 新增 D3 并用 lead_decision_clear 清理
    const post3 = await postTool.execute(
      { title: '过时议题', options: [{ label: '跳过' }] },
      { agent: leadAgent },
    )
    assert.match(post3, /D3/)
    assert.match(inbox.promptContextDefinition.text({ agent: leadAgent }), /Pending decisions: 1/)

    const cleared = await clearTool.execute({ id: 'D3', reason: '需求已取消' }, { agent: leadAgent })
    assert.match(cleared, /cleared/)
    assert.equal(inbox.promptContextDefinition.text({ agent: leadAgent }), '')

    // 重建新实例验证持久化恢复
    const reloaded = createDecisionInbox(ctx, { isLeadRoot: (a) => a?.role === 'lead', storageDir: dir })
    assert.equal(reloaded.store.list('lead-session-42', 'answered').length, 2)
    assert.equal(reloaded.store.list('lead-session-42', 'cleared').length, 1)
  })
})
