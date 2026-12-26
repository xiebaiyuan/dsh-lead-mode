# Installation & Usage

[← Back to README](../../README.md) · [中文](../usage.md)

This guide covers installation paths, the three-step startup flow, full details on every capability (presets, two skills, `/lead-mode`, `/decide`, seven scoped `lead_*` control tools, write guard, and standing prompt sections), peer dependencies, and why legacy host instructions pin `@0.2.2-rc.1`. For a short overview, see **Quick start** in [README.md](../../README.md); for design tradeoffs, see [design.md](design.md).

## Install the plugin

Pick either source:

From npm:

```bash
dsh plugin --profile <your profile> add dsh-lead-mode
```

From GitHub:

```bash
dsh plugin --profile <your profile> add https://github.com/xiebaiyuan/dsh-lead-mode
```

Restart DSH afterward so **Lead · PTC** and **Lead · 创造** (`Lead · Create`) appear in the preset picker.

## Three-step workflow

1. **Select a Lead preset**: Open a new session and choose **Lead · PTC** or **Lead · 创造**. Selecting either preset automatically enables official Team on that root session, registers the 466-character standing Lead instruction (`system prompt` section at `order 610`, `lead-*` root sessions only), and mounts the seven scoped `lead_*` control tools plus the Lead root write guard. Both presets keep the official English persona verbatim, so persona is not a difference.
2. **Run `/lead-mode` to verify dependencies**: This command reports the Team runtime mount state and both preset registrations. If anything is missing, it prints either the session switch instruction (newer hosts) or the version-pinned install command (legacy hosts).
3. **Start delegating**: When ready, the model splits tasks, assigns parallel members, awaits settlement notices, and handles risk-tiered verification and wrap-up; non-blocking user tradeoffs go into the decision inbox (`/decide`), and when Team tools are off, the model stops first and asks you to enable them.

## Using skills without switching presets

You do not have to switch presets to use the workflow. With the plugin installed, any session running `standard`, `ptc`, or a custom preset can invoke `/skill lead-mode` (or let the model auto-load it).

The difference is that non-Lead presets neither auto-enable Team nor receive the standing Lead instruction, `lead_*` tools, `/decide` decision count context, or the Lead root write guard (those apply to `lead-*` root sessions only), so ensure the session Team switch is on and run `/lead-mode` once at the start. `team-digest` works across any preset in the same way.

## Provided capabilities

All capabilities leave official `standard` / `ptc` / `cordis` presets untouched, and runtime controls stay strictly scoped to `lead-*` root sessions (see [design.md](design.md)):

| Capability | Entry point | User action |
|---|---|---|
| Lead presets (two) | **Lead · PTC** / **Lead · 创造** in preset picker | Pick one for the session (auto-enables Team) |
| Lead method skill | `/skill lead-mode` (model-invocable) | Automatic or manual |
| Team digest skill | `/skill team-digest` (before final wrap-up) | Automatic on multi-member/multi-round work |
| Dependency check | `/lead-mode` | Run when dependencies look off |
| Decision inbox command | `/decide` (paired with `lead_decision_*`) | View or resolve pending decisions asynchronously |
| Seven scoped `lead_*` tools | Mounted onto `lead-*` root `agent.ctx.tools` | Automatic; degrades cleanly if services are missing |
| Lead root write guard | Global `tools.guard` filtered by `isLeadRoot` | Automatic; allows `.scratch/` ledgers only; statically scans Node fs writes inside `run_code` / `cua_run_code` |
| Standing instruction & decision count | `lead-mode:role` (`order 610`) & `lead-mode:decisions` (`order 90`) | Automatic |

### 1. Lead presets (`lead-ptc` and `lead-cordis`)

Lead changes workflow discipline rather than tool availability, so each preset copies an official baseline row for row, keeping only necessary changes:

| Preset | Plugin rows | Official baseline | Difference |
|---|---|---|---|
| `lead-ptc` | 26 (24 baseline + 2 dual-version conditional rows) | `ptc` (field by field) | `skill-filesystem` drops `customSkillDirs`; `tool-subagent` sets `agentPreset: ptc`; `tool-registry-ptc`/`tool-executor-ptc` and `tool-document`/`tool-office` select via `!!js` conditionals |
| `lead-cordis` | 23 | `cordis` / Create (field by field) | `skill-filesystem` drops `customSkillDirs`; `tool-subagent` sets `agentPreset: cordis` |

The persona is identical to the official English baseline, so it is not a difference. The `tool-plugin-manager` row and `excludedSkills` (`lead-cordis` only) exist in the official presets too and are likewise not differences.

- **`lead-ptc`**: Programmatic Tool Calling mode. Only `run_code` accepts direct tool calls; `cua_run_code` (CUA is on by default since DSH `0.3.0-rc.3`) is exposed as the `tools.cua_run_code` program binding, while bash, file I/O, search, web, todo, skill, goal, plan, compaction, subagent, office, and `team_task_*` run via `tools.xxx()` inside TypeScript. Both `workflow` rows remain disabled as in official `ptc`.
- **`lead-cordis`**: Direct-tool creator mode. Includes `tool-cordis`, the `planning` group, and active `workflow` rows for modifying DSH itself or developing plugins, while omitting the `ptc`-side `tool-registry-ptc` and `tool-document`.

Both presets omit `customSkillDirs` because the official `!!js` expression resolves `@deepseek-ai/dsh-agent-preset` relative to `cordis.patch.yml`, which fails when loaded from an external plugin package. Consequently, `dsh-doc` is not included in either preset's filesystem skill list.

#### Four rules enforced in the standing Lead instruction

| Rule | Execution behavior |
|---|---|
| Decide, delegate, report only | Lead touches control-plane tools (`list_subagent_models`, `list_agents`, `team_task_*`, `send_message`, and the seven scoped `lead_*` tools) and assigns all code, file, log, CI, and package work to members. Halts when Team is off rather than falling back to `subagent` |
| Risk-tiered acceptance | L0 (pure docs or low-risk small edits with green deterministic commands) passes directly after Lead verifies evidence; L1 (medium edits with automated tests) uses a Tier 3 read-only diff/anti-weakening check; L2 (complex/high-risk changes) goes to an independent member who wrote none of the changes (or a fresh read-only member if only the implementer ran) |
| High bar, no self-patching on rework | Require runnable commands, numbers, or `path:line` evidence; reject unverified claims. After two failed rejections, swap the member, narrow scope without lowering criteria, or ask the user |
| Select models from `list_subagent_models` | Always pick valid `provider/model` pairs (plus reasoning effort) from tool output; never invent IDs. Single-entry output means members inherit the Lead's route |

**Prerequisite for per-member model selection**: Host **Settings → Subagent → Model selection** is off by default. While off, configured `defaultModel` (if set) takes precedence over inheriting the Lead's model and reasoning effort rather than auto-selecting a cheaper model. To enable per-task routing, turn on **Allow Agent to choose models for subagents** and check allowed models in **Models selectable by Agent**: on `0.2.3+`, edits take effect live on the next delegation (older sessions lock their allowlist at session creation and require a new session, otherwise throwing `child LLM route "…" is not allowed for this Session`).

### 2. Lead method skill (`lead-mode`)

`skills/lead-mode/SKILL.md` (552 lines) is auto-discovered from disk and registers without binding to a preset:

- **Session detection & self-planning kickoff**: Detect PTC vs. native and legacy vs. subagent Team generation; stop if Team is off; scout first with a read-only member when repo facts are missing to build a wave roadmap and primary criteria `#1..#M` (compatible with `exit_plan_mode`), align a <=10-line change contract first on high-risk tasks, and write a goal charter `.scratch/<effort>/anchor.md` (<=30 lines, with Non-Goals) for multi-round tasks, prioritizing user corrections via `v1 -> v2` versioning; state decision intent in 1–3 sentences right after the pulse header before every dispatch.
- **Priority triage & ROI-gated parallelism (`§12` & `§9.2`)**: Classify work into **primary**, **supporting** (with explicit blocking criteria and stop line), and **side** items before checking parallelism (`no dependency + disjoint write scope + parallel ROI > overhead`). Side items and deprioritized slow checks skip the parallel queue and go straight to `.scratch/<effort>/leftovers.md` (requiring pasteable commands, paths, or reproducible `target + entry point + criterion` walkthrough steps).
- **Task board, member reuse & self-loop wakes**: Reuse policy distinguishes `fresh` / `amend-same` / `pool` (with an explicit identity-switch declaration at the top of `subagent_fork` prompts); manage `team_task_*` (`list/get/claim/complete`), emit the one-line anchor pulse header and check primary criteria progress first on every wake (`§9.3`), never spawn new work from side reports, rolling-replan remaining waves and dispatch the next wave without yielding empty-handed while `N < M` and no stop-loss gate triggers, and keep nested subagent delegation within host `maxDepth` and shared budgets.
- **4-state receipts, review triage & L0/L1/L2 verification**: Require implementers to self-verify green before handoff and close with a 4-state tag (`DONE` / `DONE_WITH_CONCERNS` / `BLOCKED` / `NEEDS_CONTEXT`), forbidding unilateral load-bearing product/architecture decisions and treating reports as unverified claims until checked; triage review comments (including same-model specialists) item by item with `Accept / Reject + reason`; run L0/L1/L2 verification (independent runs capped at 1/round and default max 2/long-horizon combined, total rework rounds capped at 2/effort, default pass presumption with explicit blocking-defect whitelist, narrow hotfixes passing directly with green repro + regression lock, plus evidence-freshness and semantic-over-proxy rules); apply a controlled one-time same-model plan-only specialist only when three strict conditions hold.
- **Context handoff & long-horizon guardrails**: Covers compaction detection, 4-step escalation ladder, `anchor` / `worklog` / `handoff` file rules (including the 3-tier `anchor.md` update boundary), and multi-round control (every-3-round/phase-change heartbeat re-anchoring, supporting-task bloat circuit breaker, 5-round checkpoint report, authorized `create_goal` guard, Prompt Prefix Cache discipline, and cross-session cold start).

Five reference guides and one standalone model capability config under `skills/lead-mode/references/` load only when needed (resolved via `resourceBase: { kind: 'directory', path }` so the host renders `Base directory for this skill: …`):

| Reference | Load when | Focus |
|---|---|---|
| `ptc-calls.md` | Running inside `lead-ptc` | `run_code` (`scoped-repl`) call patterns and concurrency-safe `Promise.all` reads |
| `old-gen.md` | Host exposes `spawn_teammate` | Legacy `spawn_teammate` args, member statuses, and limits |
| `member-models.md` | Picking per-member models | 5-role 3-tier routing, cross-channel fuzzy matching, heterogeneous verification, fallback rules, and stall escalation/step-down |
| `model-roster.json` | Mapping model lists or updating preferred versions | Standalone maintainable capability roster (Opus / Gemini Carbon·Neon / highest GPT `sol`·`astra`, DeepSeek `4.1flash` / Gemini `h*`, MiniMax M4 across Tier 1 planning/aesthetics & Tier 2 execution, lightweight tier) and fallback rules |
| `tool-signatures.md` | Before writing tool calls | Parameter differences across both Agent Teams generations |
| `long-horizon.md` | Multi-round or cross-module work (`>= 2` rounds) | Scout-first self-planning & wave roadmaps (with `exit_plan_mode` sync), kickoff model roster, `anchor.md` goal charter (<=30 lines, 3-tier update boundaries), per-wake anchor pulse header & intent statement, `N/M` criteria ledger & Prefix Cache rules, L0/L1/L2 acceptance (max 2 combined runs) with drift audit, stronger-model `fresh` takeover after 2 stagnant rounds or supporting-task bloat with step-down after breakthrough, 5-round checkpoint, heartbeat re-anchoring, 5-step self-loop & authorized `create_goal` guard, and cross-session cold start |

**Two runtime facts verified from DSH source**:

| Host fact | Workflow impact |
|---|---|
| Settlement delivers the member's final message (`Its closing message:`) | End your turn after delegating; no polling needed |
| `team_task_*` updates never wake an idle Lead | Legacy wakes only `wait_agent`; newer hosts only watch the caller's inbox |

Accordingly, the Lead **never calls `wait_agent`** (which blocks only its own inbox and burns `run_code`'s 120s budget) or `list_agents` polling loops; nudge via `send_message` and instruct members to put deliverables in their closing message.

### 3. Team digest skill (`team-digest`)

When closing out multi-member or multi-round efforts, `team-digest` consolidates scattered logs into one lasting summary:

| Aspect | Rule |
|---|---|
| Trigger | Before final answer when `>= 2` members or `>= 2` rounds |
| Output path | `reports/<YYYY-MM-DD>-<effort>.md`, written once at wrap-up |
| Six fixed sections | Conclusion / Who did what / Acceptance evidence / Deviations & unverified / Dead ends & decisions / Open items & next steps |
| Source priority | Closing messages first → worklogs for detail → session logs as fallback |

Section 1 opens with `主目标：达成/部分达成/未达成（N/M）` (falling back to `主目标：未验证（缺主目标判据）` if invoked standalone without criteria). Two early historical samples in `reports/` (`2026-10-29-team-digest.md` and `2026-11-11-readme-redesign.md`) carry deprecation notices and should not be copied as current templates. See [skills/team-digest/SKILL.md](../../skills/team-digest/SKILL.md).

### 4. `/lead-mode` diagnostic command

| Check | Output |
|---|---|
| Team runtime | Mounted or unmounted; prints `maxMembers` on legacy hosts |
| Both presets | Individual registration status for `lead-ptc` and `lead-cordis` |
| Next step when missing | Session switch path on newer hosts; version-pinned install command on legacy hosts |

Returns `success` when all dependencies are ready, or `error` with actionable instructions.

### 5. Standing Lead instruction, write guard & scoped control plane

When a Lead preset is active, the plugin enables the following runtime guardrails and control tools strictly for `lead-*` root sessions (zero output and zero interception on official presets):

1. **Standing Lead instruction (`lead-mode:role`, `order: 610`)**: 466 characters injected only into `lead-*` root sessions, instructing the model to halt and point at `/lead-mode` when Team is off. `subagent`/`subagent_fork` descendants receive the 199-character `TEAMMATE_CLOSING_SECTION` instead (allowing direct file edits and specifying the 4-state, 4-section closing template).
2. **Lead root write guard (`lib/guard.js`)**: Installed globally via `ctx.tools.guard` and filtered at execution time by `isLeadRoot` (subagents and official presets pass through untouched). For `lead-*` roots, `write`, `edit`, `str_replace_editor`, `apply_patch`, and static Node fs writes inside PTC `run_code` or CUA `cua_run_code` (CUA default-on since DSH `0.3.0-rc.3`; reads `code` and the legacy `program` probe, rejection text names the actual tool; comment-stripped, up to 3 hops of simple bindings) are confined strictly inside `<cwd>/.scratch/`, while read-only or observe-only desktop programs and `bash` / `pwsh` remain unblocked for read-only verification.
3. **Seven subtree-scoped `lead_*` tools (mounted onto `rootAgent.ctx.tools`)**:

| Tool | Parameters & behavior | Boundaries & fallback |
|---|---|---|
| `lead_activity` | `agent`, `limit?` (default 20, max 50), `outcome?` (`all` \| `error`) | Reverse memory scan of `session.eventAt` (up to 400 raw events, zero disk IO) for online members; bounded tail reads via `sessionPersistence` for cold members; subtree-scoped |
| `lead_job_kill` | `job_id`, `agent?`, `reason?` | Verifies job ownership in the Lead's subtree via `jobs.get(jobId, ownerSessionId)` before `jobs.kill(...)`, rejecting cross-tree or blind kills |
| `lead_compact` | `agent`, `reason?` | Compacts idle members immediately (`compaction.compactNow`, falling back to `/compact` on isolated presets); queues running or offline members for idle boundaries |
| `lead_switch_model` | `agent`, `provider`, `model`, `reasoning_effort?` | Inspects `agents.turnBoundaryOf`; holds mid-turn or offline switches in `pendingRoutes` until the next turn boundary to prevent `reasoning_content` replay errors |
| `lead_decision_post` | `title`, `options`, `kind?`, `allow_custom?`, `reference?` | Returns `D1`, `D2`, … immediately without blocking the current turn |
| `lead_decision_list` | `status?` (`pending` \| `answered` \| `cleared` \| `all`) | Lists pending items and user answers |
| `lead_decision_clear` | `id`, `reason?` | Marks resolved or obsolete items as `cleared` |

4. **`/decide` command & decision context (`lead-mode:decisions`, `order: 90`)**:
   - `/decide` lists all pending items; `/decide D1 1` or `/decide 1 <custom text>` records the answer and delivers a receipt back to the Lead via `agent.inject` (when running) or `agent.followup` (when idle).
   - Stored atomically per root session at `<cwd>/.scratch/.decisions/<sha256(rootSessionId)>.json` (temp file + `renameSync`, capped at 200 items/session).
   - `lead-mode:decisions` returns `''` when pending count is 0 or outside `lead-*` roots to preserve Prompt Prefix Cache.

Separately, a startup warning and `/lead-mode` address the user:

| Channel | Audience | When shown |
|---|---|---|
| Standing Lead instruction (`order 610`) & decision count (`order 90`) | Model | Automatically on `lead-ptc` / `lead-cordis`, `lead-*` root sessions only |
| Startup warning & `/lead-mode` | User | When the `skills` / `commands` / `agentTeams` services are missing, or on demand |

On legacy hosts, the model halts instead of using `subagent` as a teammate replacement; on newer hosts where teammates use `subagent`, missing `team_task_*` still triggers a halt so the user turns on the Team collaboration switch.

## Official peer dependencies & versions

This plugin bundles none of the following packages; they are provided by DSH (or installed explicitly on legacy hosts):

| Package | Requirement | Provider | Impact if missing |
|---|---|---|---|
| `@deepseek-ai/dsh-experimental-agent-team-profile` | `0.2.2-rc.1` | User-installed on legacy hosts only | Legacy delegation unavailable; `/lead-mode` errors + startup warn |
| `@deepseek-ai/dsh` | `~0.2.2-rc.5 \|\| ^0.2.3-alpha.3 \|\| ^0.3.0-rc.2` | Host | Install blocked |
| `@deepseek-ai/cordis` | `^4.0.5 \|\| ^4.2.0-alpha.2` | Host | Install blocked |
| `@deepseek-ai/schemastery` | `^3.18.5 \|\| ^3.20.0-alpha.2` | Host | Install blocked |
| `@deepseek-ai/dsh-agent-preset-registry` | `~0.2.2-rc.5 \|\| ^0.2.3-alpha.3 \|\| ^0.3.0-rc.2` | Host | Presets inactive; `/lead-mode` reports unknown |
| `@deepseek-ai/dsh-skill` | `~0.2.2-rc.5 \|\| ^0.2.3-alpha.3 \|\| ^0.3.0-rc.2` | Host | Skills skipped; startup warn |
| `@deepseek-ai/dsh-commands` | `~0.2.2-rc.5 \|\| ^0.2.3-alpha.3 \|\| ^0.3.0-rc.2` | Host | Commands skipped; startup warn |

`package.json` sets `dshTarget` to `0.2.2-rc.5 || 0.2.3-alpha.3 || 0.3.0-rc.5` and `engines.node` to `>=24.9.0`, tested through `0.3.0-rc.5`. On newer hosts, `@deepseek-ai/dsh-experimental-agent-team-profile` is retired (`RETIRED_BUNDLES`) and must not be installed.

## Why legacy install hints pin `@0.2.2-rc.1`

`@deepseek-ai/dsh-experimental-agent-team-profile` exposes three npm dist-tags:

| Dist-tag | Version | Target host |
|---|---|---|
| `latest` | `0.1.5-alpha.2` | 0.1.x |
| `alpha` | `0.2.2-alpha.3` | Early 0.2.2 preview |
| `next` | `0.2.2-rc.1` | Legacy 0.2.2 |

Omitting the version pulls `latest` (`0.1.5-alpha.2`), which silently installs via preflight yet fails to mount on 0.2.2 hosts (verified with `npm view @deepseek-ai/dsh-experimental-agent-team-profile version` returning `0.1.5-alpha.2`).

Therefore, all legacy instructions in `/lead-mode`, startup warnings, and `SKILL.md` pin `@0.2.2-rc.1` (matching the legacy `next` tag, whereas `package.json` `dshTarget: 0.2.2-rc.5 || 0.2.3-alpha.3 || 0.3.0-rc.5` covers the multi-host newer baseline). The standing Lead instruction (466 characters) omits the command text to stay concise.

See [agent-teams.md](agent-teams.md) for the side-by-side generation matrix and parallelism rules.
