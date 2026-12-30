<div align="center">

<img src="https://raw.githubusercontent.com/xiebaiyuan/dsh-lead-mode/main/assets/icon.svg" width="112" alt="dsh-lead-mode icon">

# dsh-lead-mode

A Lead workflow plugin for DeepSeek Harness (DSH): the Lead model plans, delegates, and reports conclusions, while members explore, build, and run independent verification. DSH provides the tools; this plugin supplies the method.

[![npm version](https://img.shields.io/npm/v/dsh-lead-mode?color=4D6BFE)](https://www.npmjs.com/package/dsh-lead-mode)
[![dsh version](https://img.shields.io/badge/dsh-%5E0.4.0--rc.2%20%7C%7C%20%5E0.4.1--alpha.1-4D6BFE)](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/package.json)
[![license](https://img.shields.io/badge/license-MITNC-1.0-3DA639)](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/LICENSE)
[![tests](https://img.shields.io/badge/tests-96%20passing-3DA639)](https://github.com/xiebaiyuan/dsh-lead-mode/actions/workflows/ci.yml)
[![downloads](https://img.shields.io/npm/dm/dsh-lead-mode)](https://www.npmjs.com/package/dsh-lead-mode)
[![CI](https://github.com/xiebaiyuan/dsh-lead-mode/actions/workflows/ci.yml/badge.svg)](https://github.com/xiebaiyuan/dsh-lead-mode/actions/workflows/ci.yml)

`dsh plugin --profile <your profile> add dsh-lead-mode`

[中文](README.zh-CN.md) | English

</div>

## What it is

A Lead workflow plugin for DSH (DeepSeek Harness). Current release: `0.6.0`, targeting hosts `^0.4.0-rc.2 || ^0.4.1-alpha.1` and Node.js `>= 24.9.0`; both targets `0.4.0-rc.2 || 0.4.1-alpha.1` were verified in isolated `DSH_HOME` (see [CHANGELOG.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/CHANGELOG.md)). It supports only these 0.4.x hosts; older host lines are not supported (keep an older plugin release for them). MITNC-1.0 licensed (MIT terms for everyone except Anthropic, PBC).

The official Agent Teams runtime gives the model delegation primitives (`subagent`, `send_message`, `team_task_*`, and automatic settlement notices on supported 0.4.x hosts). What the runtime leaves unspecified is the operating discipline: when to split work, who owns which files, how to wait without polling, how to verify output independently, and when to stop or escalate.

This plugin adds that method layer through two presets (`Lead · PTC` and `Lead · Create`), two runtime skills (`lead-mode` and `team-digest`), one diagnostic command (`/lead-mode`), seven subtree-scoped `lead_*` control tools (`lead_activity`, `lead_job_kill`, `lead_compact`, `lead_switch_model`, `lead_decision_post` / `lead_decision_list` / `lead_decision_clear`) plus a `/decide` decision-inbox command, a Lead root write guard, and a standing Lead instruction injected only for `lead-*` root sessions. Official presets stay untouched, and runtime tools, guards, and prompt sections activate only for `lead-*` root sessions.

It complements official Team mode rather than replacing it. When Team tools are absent, the Lead stops and hands you the exact command or menu switch to enable them.

## Why use it

Official Agent Teams is off by default; a per-session switch controls it on supported 0.4.x hosts. When those tools are missing, sessions usually fall into one of two failure modes: the model does everything serially in one context, or calls plain `subagent` in place of teammates. Neither gives the user a clear signal about what was missing.

This plugin closes three gaps:

1. **Two capability-preserving presets**: `lead-ptc` mirrors the 0.4.1 official `ptc` (29 rows) and `lead-cordis` is re-baselined on the 0.4.1 official `standard` (28 rows), each keeping only necessary deltas. `lead-ptc`: `skill-filesystem` drops `customSkillDirs`; `tool-subagent` sets `agentPreset: ptc`; `tool-cua` (`exposedTool: cua`) is gated by a package-existence `!!js` condition (enabled on `0.4.1-alpha.1`, disabled on `0.4.0-rc.2` where CUA is auto-registered); `tool-plugin-market` stays `disabled: true` on purpose. `lead-cordis`: `skill-filesystem` drops `customSkillDirs`; `tool-subagent` sets `agentPreset: standard`; `tool-cua` (`exposedTool: cua_run_code`) carries the same condition; it keeps its own `lead-cordis` id and display name `Lead · 创造` for continuity, does not copy `standard`'s `availability: legacy`, and ships no workflow rows (removed upstream). Personas stay identical to the official English baselines.
2. **Executable team routines & runtime guardrails**: Two runtime skills standardize task triage, disjoint write scopes, shared task boards, L0/L1/L2 tiered acceptance, long-horizon stop-loss, and final team digests, backed by seven scoped `lead_*` control tools and a Lead root write guard.
3. **Clear startup diagnostics**: One `/lead-mode` command plus a 465-character standing Lead instruction (`system prompt` section at `order 610`, `lead-*` roots only) check runtime readiness; the instruction makes the model stop and point at `/lead-mode` when official Team is off, and the command prints the exact switch or install command.

Vision:

> Let your AI team pin down your requirements; the Lead oversees the full split and execution and gets 200% out of the model.

`200%` is an aspirational target, not a benchmark measurement.

Three invariants guide every change in this repository:

1. **The method outlives tool renames.** Carrying the Lead method across DSH 0.4 host upgrades without changing the Lead persona or role instruction tests this rule directly.
2. **Deliverables stay on disk.** Progress logs, handoff notes, and team digests live in files you can inspect days later.
3. **Missing prerequisites surface concrete next steps.** Never fail silently, and never improvise a workaround.

## Quick start

1. **Install the plugin.**

```bash
dsh plugin --profile <your profile> add dsh-lead-mode
```

2. **Enable the official Team runtime.** On supported hosts (`0.4.0-rc.2` and `0.4.1-alpha.1`), open the **Models & Reasoning Level** menu in your session and enable **Agent team collaboration** (labeled **Use agent team** on earlier previews). Selecting **Lead · PTC** or **Lead · Create** (`Lead · 创造`) enables official Team automatically for that root session, so the manual switch is only needed when running `/skill lead-mode` outside a Lead preset.

Restart DSH, pick **Lead · PTC** or **Lead · Create** (`Lead · 创造`) in a new session, and run `/lead-mode`. Once it reports success, you are ready to delegate.

> **Historical note:** `0.6.0` supports DSH `0.4.0-rc.2` and `0.4.1-alpha.1` only. Legacy host generations (`<= 0.3.x`, including the old `spawn_teammate` Team form and profile-package installs) are not supported; use an older plugin release if you still run them.

You can also use the skills directly in any preset by running `/skill lead-mode` or `/skill team-digest`. You only skip the standing Lead instruction (it applies to `lead-*` root sessions only); the workflow rules load the same way.

## Choose a preset

Lead mode changes workflow discipline, not tool capabilities, so each preset mirrors a 0.4.1 official baseline:

| Preset | Plugin rows | Official baseline | Difference |
|---|---|---|---|
| `lead-ptc` | 29 | `ptc` (`0.4.1-alpha.1`) | `tool-subagent` sets `agentPreset: ptc`; `skill-filesystem` omits `customSkillDirs`; `tool-cua` (`exposedTool: cua`) is gated by a package-existence `!!js` condition; `tool-plugin-market` stays `disabled: true` on purpose |
| `lead-cordis` | 28 | `standard` (`0.4.1-alpha.1`, re-baselined) | `tool-subagent` sets `agentPreset: standard`; `skill-filesystem` omits `customSkillDirs`; `tool-cua` (`exposedTool: cua_run_code`) carries the same condition; `availability` omitted; no workflow rows |

- **Pick `lead-ptc`** for coding, bulk file edits, shell pipelines, and data processing. Under PTC, only `run_code` accepts direct calls; every other tool runs inside TypeScript via `tools.xxx()`. On `0.4.1-alpha.1`, CUA is preset opt-in: the conditional `tool-cua` row enables `exposedTool: cua`, so PTC calls the raw `tools.cua` action tool (an action request, not a `{ code, description }` program). On `0.4.0-rc.2`, CUA is still auto-registered and surfaces as the `tools.cua_run_code` binding, which stays on the static write-guard scan.
- **Pick `lead-cordis`** for direct tool calls. It is re-baselined on official `standard` because DSH 0.4.1 removed the built-in `cordis` preset; the `lead-cordis` id and display name `Lead · 创造` are kept for old-session continuity. Direct `cua_run_code` remains exposed on both `0.4.1-alpha.1` and `0.4.0-rc.2` (still scanned). `workflow` rows are gone (removed upstream).
- **Automatic Team & member isolation**: Selecting `lead-ptc` or `lead-cordis` automatically enables official Agent Teams on the root session, injects Lead instructions only to the root agent via `lead-mode:role`, routes spawned members to official `ptc` / `standard`, and gives forked children only the compact teammate closing contract.
- **Standalone skills preserved**: Official `ptc` / `standard` presets stay untouched (on `0.4.1-alpha.1` the built-in `cordis` preset is removed and recorded `cordis` ids resolve to `standard`), and any session can still invoke `/skill lead-mode` or `/skill team-digest` directly.

Both presets omit `customSkillDirs` on purpose because the upstream `!!js` expression resolves `@deepseek-ai/dsh-agent-preset` relative to `cordis.patch.yml`'s location, which throws when loaded from an external plugin package. As a result, `dsh-doc` is not mounted in either preset's filesystem skill list.

Both presets mirror the web-app preset structure and target desktop or Web profiles only. Headless profiles lack those UI/tool rows and should not use Lead presets. Neither preset sets `availability`, so both stay visible and selectable by ID (`order` 6 and 7, after the official 1–4); on `0.4.1-alpha.1` new Web/Desktop sessions default to `ptc`, `standard` is the legacy mode, and the built-in `cordis` preset is gone.

## How delegation works

![Workflow diagram: Request enters Lead on the control plane, Lead triages and delegates to parallel members via the shared task board and worklogs, an independent verifier confirms evidence, and completion notices loop back until all primary criteria pass](https://raw.githubusercontent.com/xiebaiyuan/dsh-lead-mode/main/assets/diagram-en.svg)

Delegation separates the **control plane** (Lead) from the **work plane** (members) across four stages:

### 1. Control plane vs. work plane

The Lead handles only decisions, task splitting, delegation, and final reporting. It interacts exclusively with control-plane tools (`list_subagent_models`, `list_agents`, `team_task_*`, `send_message`, plus the seven scoped `lead_*` tools when mounted) and leaves code reading, edits, test runs, log checks, CI verification, and packaging to members; a global `tools.guard` filtered to `lead-*` roots blocks direct writes outside `<cwd>/.scratch/`, including Node fs writes inside `run_code` and `cua_run_code` (on `0.4.1-alpha.1` the raw `tools.cua` action tool has no JS payload and is not on the static scan surface — the same tradeoff as not blocking `bash`/`pwsh`; never use CUA or desktop tools to bypass the guard).

- Before spawning members, the Lead calls `list_subagent_models` and picks valid `provider/model` pairs (and reasoning effort when authorized), never inventing model IDs. When the list has a single entry, omit model parameters (the member falls back to the host `defaultModel` or inherits the Lead's route); on `0.4.1-alpha.1` the `allowParentModel` setting and the locked default item also shape the allowed list (see [member models](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/skills/lead-mode/references/member-models.md)).
- If Team tools are unavailable, the Lead halts and asks you to enable Team instead of working solo or substituting plain `subagent` for teammates.

### 2. Shared task board, worklogs & priority guardrails

- **Priority triage (`§12`)**: Requests are tagged as **primary** (`#1..#M` must-have criteria), **supporting** (blocking prerequisites with an explicit stop line), or **side** items. Side items stay out of the parallel queue and go straight into `.scratch/<effort>/leftovers.md`.
- **Disjoint write scopes & task boards**: Non-overlapping tasks launch together in parallel; dependent tasks chain via `blocked_by`. Each member starts by creating `.scratch/<effort>/worklog-<mate>.md` (append-only round log) so progress survives context compaction.

### 3. Event-driven wakes, async decisions & tiered acceptance

The Lead never polls with `wait_agent`. After delegating, it ends its turn and resumes when the runtime delivers a member's completion notice (`Its closing message:` with a 4-state status tag: `DONE` / `DONE_WITH_CONCERNS` / `BLOCKED` / `NEEDS_CONTEXT`) or `send_message` nudge (`send_message` addresses members by `agent` on supported 0.4.x hosts). Load-bearing tradeoffs that do not block other parallel tracks can be posted via `lead_decision_post` for you to resolve anytime with `/decide`.

Every reported conclusion requires verifiable evidence (`path:line`, a pasteable command, a worklog section, or `session-<id>#seq`). Acceptance follows L0/L1/L2 risk tiers: L0 (pure doc/copy updates or low-risk small code edits with green deterministic commands) passes after the Lead verifies evidence; L1 (medium changes with solid automated tests) sends a Tier 3 read-only member to inspect the diff and prevent silent criteria weakening; L2 (complex or high-risk changes) requires an independent member who did none of the implementation to re-run full verification (or a fresh read-only member if only the implementer ran), never the Lead itself.

## In action

![Lead · PTC and Lead · Create in the DSH preset picker](https://raw.githubusercontent.com/xiebaiyuan/dsh-lead-mode/main/assets/screenshots/preset-picker.png)

*Preset picker in a new DSH session showing **Lead · PTC** and **Lead · 创造** (`Lead · Create`).*

![The /lead-mode entry in the slash command panel showing both command and skill](https://raw.githubusercontent.com/xiebaiyuan/dsh-lead-mode/main/assets/screenshots/lead-mode-command-panel.png)

*Typing `/lead-mode` surfaces both the diagnostic command and the `lead-mode` skill.*

Sample `/lead-mode` output on a supported `0.4.x` host:

```text
Team 运行时：已挂载（新一代，teammate 走 subagent）
lead-ptc 预置：已注册
lead-cordis 预置：已注册

依赖齐了。切到 lead-ptc 或 lead-cordis 就能派活。
切到 lead-ptc 或 lead-cordis 会自动开启官方 Team，成员自动使用对应官方预置；不切预置也可直接 /skill lead-mode。
Team 开关是会话级的：模型与推理等级菜单里打开「开启智能体团队协作」（旧宿主叫「使用智能体团队」）。
```

If a preset fails to load, `/lead-mode` reports `lead-… 预置：加载失败（<first diagnostic line>）`, appends a “cannot select this preset” error line with the reason, and returns `error` instead of claiming dependencies are ready.

## Skills & task tools

| Capability | Entry point | User action |
|---|---|---|
| Lead presets | `Lead · PTC` or `Lead · Create` (`Lead · 创造`) in preset picker | Select one for the session |
| Lead method skill | `/skill lead-mode` (also model-invocable) | Automatic or invoke on demand |
| Team summary skill | `/skill team-digest` (invoked before wrap-up) | Automatic on multi-member/multi-round work |
| Dependency check | `/lead-mode` | Run whenever Team readiness looks unclear |
| Decision inbox command | `/decide` (paired with `lead_decision_*` tools) | View or resolve non-blocking pending decisions |
| Seven scoped `lead_*` tools | Mounted only on `lead-*` root sessions (`lead_activity`, `lead_job_kill`, `lead_compact`, `lead_switch_model`, `lead_decision_post`/`list`/`clear`) | Automatic; falls back cleanly if unmounted |
| Lead root write guard | Global `tools.guard` filtered by `isLeadRoot` | Automatic; allows `.scratch/` ledgers only; statically scans Node fs writes inside `run_code` and `cua_run_code` (raw `cua` on 0.4.1 PTC has no code payload and is not scanned) |
| Standing Lead instruction & decision count | `lead-mode:role` (`order 610`, 465 chars, `lead-*` roots only) and `lead-mode:decisions` (`order 90`, empty when 0 pending) | Automatic |

### `lead-mode` skill & six on-demand references

The core skill ([skills/lead-mode/SKILL.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/skills/lead-mode/SKILL.md), 357 lines) defines goal alignment, runtime generation detection, self-contained delegation prompts (with 4-state closing templates), disjoint write scopes, `team_task_*` lifecycle, event-driven waiting, 4-step context handoff, L0/L1/L2 tiered acceptance with a 2-retry rework cap (swap member, narrow scope without lowering criteria, or ask the user), `Accept / Reject` review triage, and a rare last-resort escalation to one plan-only specialist on the Lead's model.

Six reference files under `skills/lead-mode/references/` load only when relevant:

| Reference | Loaded when | Focus |
|---|---|---|
| `ptc-calls.md` | Running inside `lead-ptc` | Calling `tools.xxx()` inside `run_code`, `scoped-repl` & `Promise.all` reads, and raw `tools.cua` vs `tools.cua_run_code` by host generation |
| `old-gen.md` | Host has `spawn_teammate` (historical; not on 0.4.x hosts) | Legacy `spawn_teammate` parameters, states, and limits |
| `member-models.md` | Selecting per-member models | 3-tier `list_subagent_models` routing, 0.4.1 `allowParentModel`/provider grouping/locked default, heterogeneous acceptance, and stall escalation |
| `model-roster.json` | Mapping model lists or updating preferred versions | Standalone capability roster (Opus, Gemini, GPT `sol`/`astra`, DeepSeek `4.1flash`, MiniMax M4) and fallbacks |
| `tool-signatures.md` | Writing delegation calls | Side-by-side parameter diffs (legacy historical vs 0.4.x) |
| `long-horizon.md` | Multi-round or cross-module work (`>= 2` rounds) | Scout-first self-planning & wave roadmaps, non-terminal continuous self-loop (plus authorized `create_goal` guard), `N/M` criteria ledger & Prefix Cache rules, tiered verification (default max 2 combined runs), stronger-model `fresh` escalation after 2 stagnant rounds, and 3-step post-compaction re-anchoring |

### `team-digest` & the standing Lead instruction

- **`team-digest`** ([skills/team-digest/SKILL.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/skills/team-digest/SKILL.md)) consolidates worklogs and closing messages into `reports/<YYYY-MM-DD>-<effort>.md` whenever work involves `>= 2` members or `>= 2` rounds. It enforces six sections starting with `主目标：达成/部分达成/未达成（N/M）`.
- **Delegation tool groups**: `subagent` / `subagent_fork` to spawn members (`spawn_teammate` on legacy hosts is historical and not on supported 0.4.x hosts), `send_message` to nudge or continue, and `team_task_create` / `team_task_get` / `team_task_list` / `team_task_update` for shared task tracking.
- **Zero standing bloat**: Preset personas stay on the official English baselines (`ptc` / `standard`). A separate 465-character standing Lead instruction (`order 610`, `lead-*` roots only; descendants receive the 199-char `TEAMMATE_CLOSING_SECTION`) anchors priority protection, self-planning & closed-loop drive, and long-horizon stop-loss, while `lead-mode:decisions` (`order 90`) returns an empty string when 0 decisions are pending to protect Prefix Cache. If a skill or command name collides, the host's existing registration wins and this plugin yields.

## Compatibility & limits

| Item | Behavior & limit |
|---|---|
| Host & runtime | Requires `dsh ^0.4.0-rc.2 || ^0.4.1-alpha.1` (`engines.dsh`) and Node.js `>= 24.9.0`; both targets `0.4.0-rc.2 || 0.4.1-alpha.1` were verified in isolated `DSH_HOME`; supports only 0.4.x hosts (`0.2.x`/`0.3.x` are not supported) |
| Agent Teams | 0.4.x `subagent` generation; selecting `lead-*` presets enables official Team automatically |
| CUA & `cua_run_code` | On `0.4.1-alpha.1`, CUA is preset opt-in: `lead-ptc` loads `tool-cua` (`exposedTool: cua`), so PTC calls the raw `tools.cua` action tool (no JS code payload; not on the static write-guard scan, same tradeoff as `bash`/`pwsh`), while `lead-cordis` exposes direct `cua_run_code` (still scanned). On `0.4.0-rc.2`, CUA is auto-registered: `lead-ptc` gets the `tools.cua_run_code` binding and `lead-cordis` direct `cua_run_code`; both forms go through the same static Node fs scan as `run_code` and stay confined to `.scratch/`, while read-only/observe-only desktop programs pass. The `tool-cua` row stays disabled on `0.4.0-rc.2` because the package does not exist there |
| Profile scope | Presets mirror web-app presets and apply only to desktop or Web profiles |
| Subagent models | Host **Subagent → Model selection** is off by default; when off, `defaultModel` (if configured) takes precedence over inheriting the parent route (a single-entry list means call without model parameters). On `0.4.1-alpha.1` the settings page adds **Same as parent Agent** (`allowParentModel`), provider-grouped lists, and a locked default item; existing configs take effect after saving once. Setting edits apply live on the next delegation |
| Interrupting members | The tool's own `interrupt` parameter defaults to `true`, but the official `ptc`/`standard` baselines and the `lead-*` presets all set `interrupt: false`; ask the user to enable it before issuing hard interrupts |
| Host footprint | `cordis.patch.yml` has only 3 `insert` entries (plugin + 2 presets) and registers no global tools; `tools.guard` is installed globally at plugin level, filters by `isLeadRoot` (subagents and official presets pass through untouched), and statically scans Node fs writes inside `run_code` / `cua_run_code` (raw `cua` has no code payload and is not scanned); seven `lead_*` tools and `lead-mode:decisions` mount only on `lead-*` root sessions. No HTTP request interceptors |
| Graceful degradation | If `skills`, `commands`, or `agentTeams` is missing, the plugin still mounts, logs a warning, and skips only that surface; if `sessionPersistence` or `jobs` is absent, `lead_*` tools fall back cleanly |
| Team enablement scope | Selecting `lead-ptc` or `lead-cordis` automatically enables official Team on supported 0.4.x hosts (the manual switch is only needed when running `/skill lead-mode` in non-Lead presets); the legacy profile package is not supported by `0.6.0` |

See [docs/en/agent-teams.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/en/agent-teams.md) for a field-by-field runtime comparison and [docs/en/why.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/en/why.md) for version-mismatch diagnostics.

## Documentation

| Topic | English | 中文 |
|---|---|---|
| Motivation, problem breakdown, boundaries | [docs/en/why.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/en/why.md) | [docs/why.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/why.md) |
| Installation, enabling Team, usage, peer dependencies | [docs/en/usage.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/en/usage.md) | [docs/usage.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/usage.md) |
| Two generations of Agent Teams & parallel rules | [docs/en/agent-teams.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/en/agent-teams.md) | [docs/agent-teams.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/agent-teams.md) |
| Design tradeoffs & preset diffs | [docs/en/design.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/en/design.md) | [docs/design.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/design.md) |
| Repository layout, testing & release flow | [docs/en/development.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/en/development.md) | [docs/development.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/docs/development.md) |
| Lead method skill | [skills/lead-mode/SKILL.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/skills/lead-mode/SKILL.md) | — |
| Team digest skill | [skills/team-digest/SKILL.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/skills/team-digest/SKILL.md) | — |
| Glossary, changelog & sample reports | [CHANGELOG.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/CHANGELOG.md) · [reports/](https://github.com/xiebaiyuan/dsh-lead-mode/tree/main/reports) | [GLOSSARY.md](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/GLOSSARY.md) |

`docs/` is excluded from the published npm tarball, so all links above point directly to GitHub and work from both GitHub and npmjs.com.

## Friendly link: dsh-context

This plugin covers only Lead workflow discipline. Visualizing fleet-wide state, spend, and inter-agent messages is handled by [dsh-context](https://github.com/bowenliang123/dsh-context), an independent project.

| Item | Value |
|---|---|
| Repo | https://github.com/bowenliang123/dsh-context |
| Author | bowenliang123 |
| License | Apache-2.0 |
| Install | `dsh plugin --profile <your profile> add dsh-context` |

`dsh-context` is not bundled with or required by `dsh-lead-mode`. The Fleet UI appears only when you install it separately, adding a **Fleet** tab next to **Context** with five sections:

| Section | What you see |
|---|---|
| Overview | Member status, live context usage, estimated spend, task progress |
| Agent Network | Current agent, its parent, and all child members as individual cards |
| Fleet Members | Role, model, latest reply, runtime duration, step count, open task count |
| Tasks | Team tasks and member delegations grouped by owner with `blocked_by` chains |
| Agent Comms | Team messages, mailbox deliveries, and runtime settlement notices |

## Friendly link: LINUX DO

- [LINUX DO](https://linux.do/) — Developer and tech community.

## License

MIT + NO CLAUDE License (MITNC-1.0). Full text in [LICENSE](https://github.com/xiebaiyuan/dsh-lead-mode/blob/main/LICENSE).

MIT terms for everyone except Anthropic, PBC and its affiliates, which get no license or right of any kind, including no right to access, train on, evaluate on, distill from, or mine the Work.
