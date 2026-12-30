# Why dsh-lead-mode exists

[← Back to README](../../README.md) · [中文](../why.md)

## Problem 1: Agent Teams is off by default

DSH ships two distinct delegation mechanisms with different capabilities:

| Dimension | Classic `subagent` | Agent Teams |
|---|---|---|
| Tool names | `subagent`, `subagent_fork` | Legacy: `spawn_teammate`, `send_message`, `team_task_*` · New: `subagent`, `send_message`, `team_task_*` |
| Visibility across children | Isolated; children cannot see each other | Shared task board and direct messaging |
| Interaction model | Fire once from parent; returns final result and ends | Persistent Lead and members across multiple rounds |
| Mid-run course correction | None; wait until the child completes | Yes; steer via `send_message` at the next step boundary |
| Enabled by default | No; separate from presets | No; legacy hosts require a profile package (historical), supported 0.4.x hosts use a per-session switch |

When you start a session with an official preset (`standard` or `ptc`; since 0.4.1 `standard` is the legacy mode and the built-in `cordis` preset is gone), the model sees only classic `subagent`. Asking it to run three modules in parallel while coordinating mid-flight forces it into plain `subagent` calls: fire three independent children, wait for each to finish, with zero shared task state or mid-run steering.

The bottleneck is missing runtime tools and workflow rules, not model capability.

## Problem 2: Missing tools fail silently

Supported 0.4.x hosts (where "host" means the DSH application) ship the official Team runtime in the base and web compositions; earlier host generations provisioned it differently, and the legacy path is kept below as historical reference:

- **Legacy hosts (`<= 0.2.2-rc.1`, historical; not supported by 0.6.0)**: Provided by an official profile package that must be installed explicitly:

```bash
dsh plugin --profile <your profile> add @deepseek-ai/dsh-experimental-agent-team-profile@0.2.2-rc.1
```

`0.2.2-rc.1` is the final released legacy host line; replace the version pin with the output of `dsh --version`.

- **Supported 0.4.x hosts (`0.4.0-rc.2`, `0.4.1-alpha.1`)**: Do not install the package above. Team plugins ship with the base and web bundles, controlled per session under **Models & Reasoning Level → Agent team collaboration** (labeled **Use agent team** on earlier previews). `@deepseek-ai/dsh-experimental-agent-team-profile` is in `RETIRED_BUNDLES` and should not be installed on newer hosts. Selecting `lead-ptc` or `lead-cordis` automatically enables official Team for that root session; the manual switch is only needed when running `/skill lead-mode` under a non-Lead preset.

Because official system prompts contain no instruction telling the model when Team tools are absent, models typically fall back to working serially in one context or misusing `subagent` as a teammate replacement—leaving the user unaware of which switch or package is missing.

## What this plugin adds

Three layers, leaving official presets untouched and scoping runtime controls strictly to `lead-*` root sessions:

### 1. Two presets: `lead-ptc` and `lead-cordis`

`cordis.patch.yml` inserts two `@deepseek-ai/dsh-agent-preset` entries: one mirrors 0.4.1 official `ptc` (29 rows), and one is re-baselined on 0.4.1 official `standard` (28 rows; the old official `cordis` preset is gone, so the `lead-cordis` id and display name `Lead · 创造` are kept for old-session continuity). The necessary deltas are: `skill-filesystem` drops `customSkillDirs`; `tool-subagent` sets `agentPreset` (`ptc` / `standard`); `tool-cua` carries a package-existence `!!js` condition (enabled on `0.4.1-alpha.1`: `lead-ptc` uses `exposedTool: cua`, `lead-cordis` uses `exposedTool: cua_run_code`; disabled on `0.4.0-rc.2`, where CUA is auto-registered by the provider); `lead-ptc` also keeps `tool-plugin-market` at `disabled: true` on purpose. `lead-cordis` does not copy `standard`'s `availability: legacy`, staying visible and selectable by ID; workflow was removed upstream, so neither preset has workflow rows or a `delegation` group shell. The personas stay identical to the official `ptc` / `standard` English baselines and are not a difference (see [design.md](design.md)).

Two separate presets exist because Lead discipline changes workflow, not tool capabilities. Merging PTC and direct-tool (`standard`) presets would force an unnecessary capability tradeoff. Root sessions that select `lead-ptc` or `lead-cordis` automatically enable official Team and isolate prompts between root and child agents:

Separately from the presets, a 465-character standing Lead instruction (`LEAD_ROLE_SECTION`) is registered via `ctx.systemPrompt.section` as `lead-mode:role` at `order: 610`, injected only for `lead-*` root sessions (descendants receive the 199-character `TEAMMATE_CLOSING_SECTION`, and official presets receive nothing). It has six short blocks visible to the model every turn:

1. **Role & priority boundaries**: Decide, split, and delegate only; members handle all exploration and risk-tiered verification (L0 direct Lead evidence check; L1/L2 independent verification), and the Lead evaluates and reports conclusions. Protect primary goals first, move side items to leftovers, require concrete criteria, and never patch rework directly.
2. **Load the workflow skill**: Load `lead-mode` before delegating for generation rules, model selection, task board flow, write scopes, parallel dispatch, acceptance, self-planning & closed-loop drive, long-horizon stop-loss, and escalation.
3. **Model list discipline**: Call `list_subagent_models` before spawning and pick valid `provider/model` pairs without inventing IDs. The standing line abbreviates this as “single entry follows the parent model”; since 0.4.1 the actual single-entry semantics are to omit model parameters, falling back to `defaultModel` or inheriting the parent route, and the settings page can authorize the parent model separately via **Same as parent Agent** (`allowParentModel`) (see [member-models.md](../../skills/lead-mode/references/member-models.md)).
4. **Event-driven waiting & parallelism**: End turns immediately after delegating without calling `wait_agent` or polling; nudge via `send_message`, and dispatch parallelizable tasks together instead of one by one.
5. **Startup Team check**: Check `team_task_*` in the PTC SDK block or tool list; if absent, stop immediately, avoid solo work or `subagent` stand-ins, and tell the user to run `/lead-mode`.
6. **Worklog first step**: Instruct every member to create `.scratch/<effort>/worklog-<mate>.md` first and append a final entry before wrapping up.

The cap for this standing instruction is 479 characters (errors at 480; checked in `scripts/check-patch.mjs` and `test/preset.test.mjs`) to keep every-turn prompt overhead small while leaving install commands, tool signatures, and long-horizon mechanics in on-demand skills and reference files. The persona itself stays on the official English baseline: one line for both `ptc` and `standard`, with no Chinese instructions added.

`test/preset.test.mjs` verifies both presets against the 0.4.1 official fixture files so any unintended plugin row change fails CI immediately.

### 2. Two runtime skills: `lead-mode` and `team-digest`

- **`lead-mode`** ([SKILL.md](../../skills/lead-mode/SKILL.md), with six `references/` files): Covers priority triage, disjoint write scopes, `team_task_*` lifecycle, settlement-driven waiting, L0/L1/L2 tiered verification, 4-state closing receipts, `Accept / Reject` review triage, and long-horizon stop-loss.
- **`team-digest`** ([SKILL.md](../../skills/team-digest/SKILL.md)): Preset-independent wrap-up skill that merges member closing messages and worklogs into `reports/<YYYY-MM-DD>-<effort>.md` whenever work uses `>= 2` members or spans `>= 2` rounds, opening with `主目标：达成/部分达成/未达成（N/M）`.

### 3. Commands & scoped runtime control plane: `/lead-mode`, `/decide`, seven `lead_*` tools, and write guard

- **`/lead-mode` diagnostic command**: Checks whether the Team runtime is mounted and whether both `lead-ptc` and `lead-cordis` are registered, returning `success` when ready or `error` with the exact host-appropriate next step. A preset marked `broken` (failed to load) is also reported as `error` with its reason instead of claiming dependencies are ready.
- **Seven scoped `lead_*` tools & `/decide`**: Mounted onto `lead-*` root sessions when supported by host services for subtree observability (`lead_activity`), safe background job termination (`lead_job_kill`), idle-boundary compaction (`lead_compact`), turn-boundary model switching (`lead_switch_model`), and the non-blocking decision inbox (`lead_decision_post` / `lead_decision_list` / `lead_decision_clear` + `/decide` + `order 90` context). Gracefully falls back when services are absent.
- **Lead root write guard**: Installs a global `ctx.tools.guard` filtered by `isLeadRoot` so `lead-*` root sessions can only mutate `<cwd>/.scratch/` ledgers via `write`/`edit`/`str_replace_editor`/`apply_patch` or static Node fs writes inside `run_code` or `cua_run_code` (`cua_run_code` is present in both the 0.4.0-rc.2 auto-registered form and the `lead-cordis` direct form, and shares the same static scan as `run_code`; on `0.4.1-alpha.1`, the raw `tools.cua` action tool on `lead-ptc` has no JS code payload and is not on the static scan surface, the same tradeoff as not blocking `bash`, so never use it to bypass the guard), while subagents and official presets pass through untouched and `bash`/`pwsh` remain unblocked for read-only verification.

## Historical appendix: why the legacy install command pinned `@0.2.2-rc.1` (0.6.0 does not support old hosts)

> The rest of this section is a compatibility record for legacy hosts (`<= 0.2.2-rc.1`) and old plugin releases. `0.6.0` supports only `0.4.0-rc.2` and `0.4.1-alpha.1` and no longer installs or supports the profile package.

`@deepseek-ai/dsh-experimental-agent-team-profile` publishes three npm dist-tags:

| Dist-tag | Version | Target |
|---|---|---|
| `latest` | `0.1.5-alpha.2` | Legacy 0.1.x hosts |
| `alpha` | `0.2.2-alpha.3` | Early 0.2.2 preview |
| `next` | `0.2.2-rc.1` | Legacy 0.2.2 host line |

Installing without a version resolves `latest` (`0.1.5-alpha.2`), which fails to mount Team tools on 0.2.2 hosts. Every legacy install hint in old plugin releases pinned `@0.2.2-rc.1` and matched `dsh --version`, guarded by `test/preset.test.mjs` and `test/smoke.test.mjs`. (Supported 0.4.x hosts `0.4.0-rc.2` / `0.4.1-alpha.1` do not use this package at all, so this section is kept for `<= 0.2.2-rc.1` legacy reference only.)

Historical empirical comparison captured by old plugin releases against the `0.2.1-rc.3` host line (whose manifest and package structure match `0.2.2-rc.1`):

### Why host preflight checks miss the mismatch

DSH inspects a package's manifest (`namedSpecManifest` in `dsh-plugin-manager/lib/index.js`) and checks compatibility in `unmetRequirements` (`dsh-app-boot/lib/index.js`):

1. If `engines.dsh` is present, check only `engines.dsh` and skip `peerDependencies`.
2. Otherwise, check only `peerDependencies` named `@deepseek-ai/dsh` or starting with `@deepseek-ai/dsh-`.

Measured upstream manifests:

| Version | `engines` | `peerDependencies` |
|---|---|---|
| `0.1.5-alpha.2` | None | `@deepseek-ai/cordis: ^4.0.2` |
| `0.2.1-rc.3` | None | `@deepseek-ai/cordis: ~4.0.5` |

Because neither declares `engines.dsh` and both list only `@deepseek-ai/cordis`, `unmetRequirements` skips every entry and silently installs `0.1.5-alpha.2`.

### Consequence of installing the wrong version

Inspecting `cordis.patch.yml` across the two tarballs reveals four differences:

| Entry | `0.1.5-alpha.2` | `0.2.1-rc.3` |
|---|---|---|
| `tool-subagent` | Adds `backgroundMode: one-shot` | `disabled: true` |
| `tool-subagent-fork` | Adds `backgroundMode: one-shot` | `disabled: true` |
| `agent-team` `maxPendingMessagesPerMember` | `64` | Omitted |
| `ui-agent-team` | Absent | Present |

With `0.1.5-alpha.2`, classic subagent stays enabled and collides with Team tools (`list_agents`, `send_message`, `interrupt_agent`), while the Web Team UI stays missing.

### How `dsh-lead-mode` prevents mismatched installs

`package.json` explicitly declares `"engines": { "dsh": "^0.4.0-rc.2 || ^0.4.1-alpha.1", "node": ">=24.9.0" }`, so DSH preflight rejects incompatible host versions cleanly instead of silently installing. It reads `engines.dsh` only; `engines.node` and the repo-local `dshTarget` field (`0.4.0-rc.2 || 0.4.1-alpha.1`) are informational.

## Why the plugin does not bundle the Team runtime

Early prototypes attempted to insert `@deepseek-ai/dsh-experimental-agent-team` directly inside `cordis.patch.yml`. That fails because `@deepseek-ai/dsh-experimental-tool-agent-team` hooks the global `agent/created` event on the host plane; mounting it again from a preset creates duplicate tool registrations and conflicts.

Keeping the Team runtime on the host side—via the session switch on newer hosts or explicit profile install on legacy hosts—leaves ownership clear.

## Comparison with a hand-written patch

You can replicate this setup manually by copying `ptc` (29 rows) and the `standard` re-baseline (28 rows) into your profile's `cordis.patch.yml` and maintaining local `SKILL.md` files:

| Factor | Hand-written patch | `dsh-lead-mode` |
|---|---|---|
| Maintaining 57 preset rows (`29 + 28`) | Manual copy; silent drift risk | Regression-tested against 0.4.1 official fixtures, with package-existence conditionals |
| Upstream preset updates | Manual diff and merge | Update the plugin package |
| Distributing `SKILL.md` & references | Manual copy and registration | Auto-discovered and bundled |
| Runtime write guard & member controls | None | `isLeadRoot` write guard, seven `lead_*` tools, and `/decide` |
| Dependency diagnostics | None | `/lead-mode` command |
| Removal | Delete lines by hand | Uninstall package |

A hand-written patch is faster for a one-off experiment; the plugin saves maintenance across profiles and machines.

## Boundaries

- **Official presets untouched**: `cordis.patch.yml` only inserts two presets; all runtime tools, write guards, and standing instructions apply only to `lead-*` root sessions, leaving official presets and subagents unaffected.
- **Explicit legacy install**: On supported 0.4.x hosts, selecting `lead-*` auto-enables official Team on that root session (non-Lead presets still use the manual switch); the legacy profile package belongs to old plugin releases and is not supported by 0.6.0.
- **Graceful degradation**: If `skills`, `commands`, or `agentTeams` is missing, the plugin still mounts, logs a warning, and disables only that surface; if `sessionPersistence` or `jobs` is unavailable, `lead_*` tools degrade cleanly.

See [usage.md](usage.md) for installation and daily workflows, and [design.md](design.md) for preset deltas and isolation guarantees.
