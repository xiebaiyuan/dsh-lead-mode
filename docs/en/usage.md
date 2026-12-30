# Installation & Usage

[← Back to README](../../README.md) · [中文](../usage.md)

This guide covers installation paths, the three-step startup flow, full details on every capability (presets, two skills, `/lead-mode`, `/decide`, seven scoped `lead_*` control tools, write guard, and standing prompt sections), peer dependencies, and a historical appendix on why legacy host instructions pinned `@0.2.2-rc.1`. For a short overview, see **Quick start** in [README.md](../../README.md); for design tradeoffs, see [design.md](design.md).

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

> `0.6.0` supports only DSH `0.4.0-rc.2` and `0.4.1-alpha.1`. Legacy host lines (`0.2.x`/`0.3.x`, including the old `spawn_teammate` Team form and legacy profile package) are outside this release's support; keep an older plugin release if you still need them.

## Three-step workflow

1. **Select a Lead preset**: Open a new session and choose **Lead · PTC** or **Lead · 创造**. Selecting either preset automatically enables official Team on that root session, registers the 465-character standing Lead instruction (`system prompt` section at `order 610`, `lead-*` root sessions only), and mounts the seven scoped `lead_*` control tools plus the Lead root write guard. Both presets keep their official English personas (`ptc` / `standard`) verbatim, so persona is not a difference.
2. **Run `/lead-mode` to verify dependencies**: This command reports the Team runtime mount state and both preset registrations. When everything is ready it returns `success`; when components are missing it prints the session switch instruction. If a preset failed to load (`broken`), it reports `加载失败` with the first diagnostic line and returns `error` instead of claiming dependencies are ready.
3. **Start delegating**: When ready, the model splits tasks, assigns parallel members, awaits settlement notices, and handles risk-tiered verification and wrap-up; non-blocking user tradeoffs go into the decision inbox (`/decide`), and when Team tools are off, the model stops first and asks you to enable them.

## Using skills without switching presets

You do not have to switch presets to use the workflow. With the plugin installed, any session running `standard`, `ptc`, or a custom preset can invoke `/skill lead-mode` (or let the model auto-load it). On `0.4.1-alpha.1`, `standard` is the legacy mode, the built-in `cordis` preset is removed, and a recorded `cordis` id resolves to `standard`.

The difference is that non-Lead presets neither auto-enable Team nor receive the standing Lead instruction, `lead_*` tools, `/decide` decision count context, or the Lead root write guard (those apply to `lead-*` root sessions only), so ensure the session Team switch is on and run `/lead-mode` once at the start. `team-digest` works across any preset in the same way.

## Provided capabilities

All capabilities leave official `standard` / `ptc` presets untouched (the built-in `cordis` preset was removed in DSH 0.4.1), and runtime controls stay strictly scoped to `lead-*` root sessions (see [design.md](design.md)):

| Capability | Entry point | User action |
|---|---|---|
| Lead presets (two) | **Lead · PTC** / **Lead · 创造** in preset picker | Pick one for the session (auto-enables Team) |
| Lead method skill | `/skill lead-mode` (model-invocable) | Automatic or manual |
| Team digest skill | `/skill team-digest` (before final wrap-up) | Automatic on multi-member/multi-round work |
| Dependency check | `/lead-mode` | Run when dependencies look off |
| Decision inbox command | `/decide` (paired with `lead_decision_*`) | View or resolve pending decisions asynchronously |
| Seven scoped `lead_*` tools | Mounted onto `lead-*` root `agent.ctx.tools` | Automatic; degrades cleanly if services are missing |
| Lead root write guard | Global `tools.guard` filtered by `isLeadRoot` | Automatic; allows `.scratch/` ledgers only; statically scans Node fs writes inside `run_code` / `cua_run_code` (raw `cua` on 0.4.1 PTC has no code payload and is not scanned) |
| Standing instruction & decision count | `lead-mode:role` (`order 610`) & `lead-mode:decisions` (`order 90`) | Automatic |

### 1. Lead presets (`lead-ptc` and `lead-cordis`)

Lead changes workflow discipline rather than tool availability, so each preset mirrors a 0.4.1 official baseline, keeping only necessary changes:

| Preset | Plugin rows | Official baseline | Difference |
|---|---|---|---|
| `lead-ptc` | 29 | `ptc` (`0.4.1-alpha.1`, field by field) | `skill-filesystem` drops `customSkillDirs`; `tool-subagent` sets `agentPreset: ptc`; `tool-cua` (`exposedTool: cua`) uses a package-existence `!!js` condition (enabled on `0.4.1-alpha.1`, disabled on `0.4.0-rc.2`); `tool-plugin-market` stays `disabled: true` |
| `lead-cordis` | 28 | `standard` (`0.4.1-alpha.1`, re-baselined) | `skill-filesystem` drops `customSkillDirs`; `tool-subagent` sets `agentPreset: standard`; `tool-cua` (`exposedTool: cua_run_code`) carries the same condition; `availability: legacy` is not copied; no workflow rows |

The personas are identical to the official `ptc` / `standard` English baselines, so they are not differences. The `tool-plugin-manager` row exists in both official presets and is likewise not a difference; `progress-updates`, `tool-cordis`, and `tool-document` are carried over from the 0.4.1 official baselines.

`lead-cordis` keeps its loader id `preset-lead-cordis`, config id `lead-cordis`, and display name `Lead · 创造` for old-session continuity. Because DSH 0.4.1 removed the built-in `cordis` preset and marks `standard` with `availability: legacy`, `lead-cordis` is re-baselined on `standard` and deliberately omits `availability` so it stays visible and selectable by ID (`order` 6 and 7, after the official 1–4). `lead-ptc` intentionally keeps `tool-plugin-market` at `disabled: true` instead of copying 0.4.1 official `ptc`'s conditional enablement.

- **`lead-ptc`**: Programmatic Tool Calling mode. Only `run_code` accepts direct tool calls; bash, file I/O, search, web, todo, skill, goal, plan, compaction, subagent, `team_task_*`, and the rest run via `tools.xxx()` inside TypeScript. CUA is generational: on `0.4.1-alpha.1` it is preset opt-in through the conditional `tool-cua` row (`exposedTool: cua`), so the PTC root calls the raw `tools.cua` action tool (an action request, not a `{ code, description }` program); on `0.4.0-rc.2` that row is disabled because the package does not exist, CUA is auto-registered by the provider, and the PTC root uses the `tools.cua_run_code` program binding.
- **`lead-cordis`**: direct-tool mode re-baselined on official `standard`, still keeping `tool-cordis`, the `planning` and `compaction` groups, `tool-document`, and `progress-updates`. Workflow was removed upstream, so neither preset ships workflow rows. Direct `cua_run_code` is exposed on both `0.4.1-alpha.1` and `0.4.0-rc.2`.

Both presets omit `customSkillDirs` because the official `ptc` and `standard` `!!js` expressions resolve `@deepseek-ai/dsh-agent-preset` relative to `cordis.patch.yml`, which fails when loaded from an external plugin package. Consequently, `dsh-doc` is not included in either preset's filesystem skill list.

#### Four rules enforced in the standing Lead instruction

| Rule | Execution behavior |
|---|---|
| Decide, delegate, report only | Lead touches control-plane tools (`list_subagent_models`, `list_agents`, `team_task_*`, `send_message`, and the seven scoped `lead_*` tools) and assigns all code, file, log, CI, and package work to members. Halts when Team is off rather than falling back to `subagent` |
| Risk-tiered acceptance | L0 (pure docs or low-risk small edits with green deterministic commands) passes directly after Lead verifies evidence; L1 (medium edits with automated tests) uses a Tier 3 read-only diff/anti-weakening check; L2 (complex/high-risk changes) goes to an independent member who wrote none of the changes (or a fresh read-only member if only the implementer ran) |
| High bar, no self-patching on rework | Require runnable commands, numbers, or `path:line` evidence; reject unverified claims. After two failed rejections, swap the member, narrow scope without lowering criteria, or ask the user |
| Select models from `list_subagent_models` | Always pick valid `provider/model` pairs (plus reasoning effort) from tool output; never invent IDs. A single-entry list means omit model parameters (falls back to `defaultModel` or the Lead's route), not invent alternatives |

**Prerequisite for per-member model selection**: Host **Settings → Subagent → Model selection** is off by default. While off, configured `defaultModel` (if set) takes precedence over inheriting the Lead's model and reasoning effort rather than auto-selecting a cheaper model. To enable per-task routing, turn on **Allow Agent to choose models for subagents** and check allowed models in **Models selectable by Agent**; edits take effect live on the next delegation. On `0.4.1-alpha.1`, the settings page adds a **Same as parent Agent** row (`allowParentModel`, independent of provider and following the parent model at call time), provider-grouped lists with collapse/select-all, and a default item that is always checked and cannot be unchecked; existing configs need one save in the settings page before the default authorization takes effect, and an explicitly selected default that was never authorized in `allowedModels` may be rejected (zero-argument calls still use `defaultModel`).

### 2. Lead method skill (`lead-mode`)

`skills/lead-mode/SKILL.md` (357 lines) is auto-discovered from disk and registers without binding to a preset:

- **Session detection & self-planning kickoff**: Detect PTC vs. native and the active Team shape; stop if Team is off; scout first with a read-only member when repo facts are missing to build a wave roadmap and primary criteria `#1..#M` (compatible with `exit_plan_mode`), align a <=10-line change contract first on high-risk tasks, and write a goal charter `.scratch/<effort>/anchor.md` (<=30 lines, with Non-Goals) for multi-round tasks, prioritizing user corrections via `v1 -> v2` versioning; state decision intent in 1–3 sentences right after the pulse header before every dispatch.
- **Priority triage & ROI-gated parallelism (`§12` & `§9.2`)**: Classify work into **primary**, **supporting** (with explicit blocking criteria and stop line), and **side** items before checking parallelism (`no dependency + disjoint write scope + parallel ROI > overhead`). Side items and deprioritized slow checks skip the parallel queue and go straight to `.scratch/<effort>/leftovers.md` (requiring pasteable commands, paths, or reproducible `target + entry point + criterion` walkthrough steps).
- **Task board, member reuse & self-loop wakes**: Reuse policy distinguishes `fresh` / `amend-same` / `pool` (with an explicit identity-switch declaration at the top of `subagent_fork` prompts); manage `team_task_*` (`list/get/claim/complete`), emit the one-line anchor pulse header and check primary criteria progress first on every wake (`§9.3`), never spawn new work from side reports, rolling-replan remaining waves and dispatch the next wave without yielding empty-handed while `N < M` and no stop-loss gate triggers, and keep nested subagent delegation within host `maxDepth` and shared budgets.
- **4-state receipts, review triage & L0/L1/L2 verification**: Require implementers to self-verify green before handoff and close with a 4-state tag (`DONE` / `DONE_WITH_CONCERNS` / `BLOCKED` / `NEEDS_CONTEXT`), forbidding unilateral load-bearing product/architecture decisions and treating reports as unverified claims until checked; triage review comments (including same-model specialists) item by item with `Accept / Reject + reason`; run L0/L1/L2 verification (independent runs capped at 1/round and default max 2/long-horizon combined, total rework rounds capped at 2/effort, default pass presumption with explicit blocking-defect whitelist, narrow hotfixes passing directly with green repro + regression lock, plus evidence-freshness and semantic-over-proxy rules); apply a controlled one-time same-model plan-only specialist only when three strict conditions hold.
- **Context handoff & long-horizon guardrails**: Covers compaction detection, 4-step escalation ladder, `anchor` / `worklog` / `handoff` file rules (including the 3-tier `anchor.md` update boundary), and multi-round control (every-3-round/phase-change heartbeat re-anchoring, supporting-task bloat circuit breaker, 5-round checkpoint report, authorized `create_goal` guard, Prompt Prefix Cache discipline, and cross-session cold start).

Five reference guides and one standalone model capability config under `skills/lead-mode/references/` load only when needed (resolved via `resourceBase: { kind: 'directory', path }` so the host renders `Base directory for this skill: …`):

| Reference | Load when | Focus |
|---|---|---|
| `ptc-calls.md` | Running inside `lead-ptc` | `run_code` (`scoped-repl`) call patterns, concurrency-safe `Promise.all` reads, and CUA by host generation (0.4.1 raw `tools.cua` / 0.4.0-rc.2 `tools.cua_run_code`) |
| `old-gen.md` | Host exposes `spawn_teammate` (historical; not on 0.4.x hosts) | Legacy `spawn_teammate` args, member statuses, and limits |
| `member-models.md` | Picking per-member models | 5-role 3-tier routing, cross-channel fuzzy matching, 0.4.1 `allowParentModel`/provider grouping/locked default, heterogeneous verification, fallback rules, and stall escalation/step-down |
| `model-roster.json` | Mapping model lists or updating preferred versions | Standalone maintainable capability roster (Opus / Gemini Carbon·Neon / highest GPT `sol`·`astra`, DeepSeek `4.1flash` / Gemini `h*`, MiniMax M4 across Tier 1 planning/aesthetics & Tier 2 execution, lightweight tier) and fallback rules |
| `tool-signatures.md` | Before writing tool calls | Parameter differences (legacy historical vs 0.4.x) |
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
| Both presets | Individual status for `lead-ptc` and `lead-cordis`: registered / not registered (names the row that failed) / failed to load (`broken` with the first diagnostic line); a half-ready pair names the missing one |
| Next step when missing | Session switch path on supported hosts; version-pinned install command on legacy hosts (historical branch, only on old hosts) |

Returns `success` when all dependencies are ready, or `error` with actionable instructions. A preset that failed to load (`broken`) is reported as `error` with the reason and a “cannot select it” line instead of falsely claiming dependencies are ready.

### 5. Standing Lead instruction, write guard & scoped control plane

When a Lead preset is active, the plugin enables the following runtime guardrails and control tools strictly for `lead-*` root sessions (zero output and zero interception on official presets):

1. **Standing Lead instruction (`lead-mode:role`, `order: 610`)**: 465 characters injected only into `lead-*` root sessions, instructing the model to halt and point at `/lead-mode` when Team is off. `subagent`/`subagent_fork` descendants receive the 199-character `TEAMMATE_CLOSING_SECTION` instead (allowing direct file edits and specifying the 4-state, 4-section closing template).
2. **Lead root write guard (`lib/guard.js`)**: Installed globally via `ctx.tools.guard` and filtered at execution time by `isLeadRoot` (subagents and official presets pass through untouched). For `lead-*` roots, `write`, `edit`, `str_replace_editor`, `apply_patch`, and static Node fs writes inside PTC `run_code` or CUA `cua_run_code` (present in both the 0.4.0-rc.2 auto-registered form and the `lead-cordis` direct form; reads `code` and the legacy `program` probe, rejection text names the actual tool; comment-stripped, up to 3 hops of simple bindings) are confined strictly inside `<cwd>/.scratch/`, while read-only or observe-only desktop programs and `bash` / `pwsh` remain unblocked for read-only verification. On `0.4.1-alpha.1`, the raw `tools.cua` action tool on `lead-ptc` has no JS code payload and is not on the static scan surface (the same tradeoff as not blocking `bash`); never use CUA or desktop tools to bypass the guard.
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

On supported 0.4.x hosts, teammates are created through `subagent`, and missing `team_task_*` still triggers a halt so the user turns on the Team collaboration switch; on legacy hosts the model halts on missing Team tools too (historical branch; 0.6.0 does not support old hosts).

## Official peer dependencies & versions

This plugin bundles none of the following packages; they are provided by DSH:

| Package | Requirement | Provider | Impact if missing |
|---|---|---|---|
| `@deepseek-ai/dsh` | `^0.4.0-rc.2 \|\| ^0.4.1-alpha.1` | Host | Install blocked |
| `@deepseek-ai/cordis` | `^4.0.5 \|\| ^4.2.0-alpha.2` | Host | Install blocked |
| `@deepseek-ai/schemastery` | `^3.18.5 \|\| ^3.20.0-alpha.2` | Host | Install blocked |
| `@deepseek-ai/dsh-agent-preset-registry` | `^0.4.0-rc.2 \|\| ^0.4.1-alpha.1` | Host | Presets inactive; `/lead-mode` reports unknown / not registered / failed to load |
| `@deepseek-ai/dsh-skill` | `^0.4.0-rc.2 \|\| ^0.4.1-alpha.1` | Host | Skills skipped; startup warn |
| `@deepseek-ai/dsh-commands` | `^0.4.0-rc.2 \|\| ^0.4.1-alpha.1` | Host | Commands skipped; startup warn |

`package.json` sets `dshTarget` to `0.4.0-rc.2 || 0.4.1-alpha.1` and `engines.node` to `>=24.9.0`; `engines.dsh` and the four `@deepseek-ai/dsh*` peer ranges are all `^0.4.0-rc.2 || ^0.4.1-alpha.1`, targeting `0.4.0-rc.2` and `0.4.1-alpha.1` (both targets were verified in isolated `DSH_HOME`; see the 0.6.0 verification entry in [CHANGELOG.md](../../CHANGELOG.md)). The legacy `@deepseek-ai/dsh-experimental-agent-team-profile` is no longer a dependency or supported package in 0.6.0: it belonged to the old plugin for `<= 0.2.2-rc.1` hosts, and on 0.4.x hosts it is in `RETIRED_BUNDLES`; do not install it.

## Historical appendix: why legacy install hints pinned `@0.2.2-rc.1` (0.6.0 does not support old hosts)

> The rest of this section is a compatibility record for legacy hosts (`<= 0.2.2-rc.1`) and old plugin releases. `0.6.0` supports only `0.4.0-rc.2` and `0.4.1-alpha.1` and no longer installs or supports the profile package; keep this text only for reading old sessions and old releases.

`@deepseek-ai/dsh-experimental-agent-team-profile` exposes three npm dist-tags:

| Dist-tag | Version | Target host |
|---|---|---|
| `latest` | `0.1.5-alpha.2` | 0.1.x |
| `alpha` | `0.2.2-alpha.3` | Early 0.2.2 preview |
| `next` | `0.2.2-rc.1` | Legacy 0.2.2 |

Omitting the version pulls `latest` (`0.1.5-alpha.2`), which silently installs via preflight yet fails to mount on 0.2.2 hosts (verified with `npm view @deepseek-ai/dsh-experimental-agent-team-profile version` returning `0.1.5-alpha.2`).

Therefore, the old-host hints in this plugin (the historical diagnostic branch of `/lead-mode`, old startup warnings, and the historical note in `SKILL.md`) pinned `@0.2.2-rc.1` (matching the legacy `next` tag, whereas `0.6.0`'s `dshTarget: 0.4.0-rc.2 || 0.4.1-alpha.1` covers only the supported 0.4.x hosts). The standing Lead instruction (465 characters) omits the command text to stay concise.

See [agent-teams.md](agent-teams.md) for the side-by-side generation matrix and parallelism rules.
