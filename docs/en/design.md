# Design Tradeoffs

[← Back to README](../../README.md) · [中文](../design.md)

`dsh-lead-mode` avoids modifying DSH core internals, layering a removable workflow discipline and `lead-*` root-scoped runtime guardrails beside official presets. This note records its isolation boundaries and documents every exact delta between the Lead presets and their official baselines. For motivation and compatibility background, see [why.md](why.md).

## Scoped isolation & staying out of the host's way

- **Additive presets only**: `cordis.patch.yml` contains exactly three `insert` entries: the plugin row (`dsh-lead-mode`) and the two new presets (`lead-ptc`, `lead-cordis`). Official `standard`, `ptc`, and `cordis` presets are untouched, and the patch registers no global tools.
- **Root/child prompt split & Prefix Cache protection**: `lead-mode:role` (`order: 610`, ten slots past `TEAM_POLICY`) returns an empty string for official presets, injects the 466-character `LEAD_ROLE_SECTION` only for `lead-*` root sessions, and injects the 199-character `TEAMMATE_CLOSING_SECTION` for `subagent`/`subagent_fork` descendants (so children never inherit "do not write code"). `lead-mode:decisions` (`order: 90`) outputs a single count line only for `lead-*` roots with pending decisions and returns `''` when zero are pending to preserve Prompt Prefix Cache.
- **Global write guard filtered by `isLeadRoot`**: Because DSH's `ctx.tools.guard` is a plugin-level hook, `lib/guard.js` installs one guard that immediately returns `undefined` unless `isLeadRoot(execution.agent) === true`. Official presets and all subagents pass through untouched; `lead-*` roots are restricted to `<cwd>/.scratch/` for `write`, `edit`, `str_replace_editor`, `apply_patch`, and static Node fs write APIs inside PTC `run_code` or CUA `cua_run_code` (CUA default-on since DSH `0.3.0-rc.3`; `cua_run_code` shares the `run_code` scan, which strips JS comments, resolves up to 3 hops of simple variable bindings, reads `code` and the legacy `program` probe, and names the actual tool in rejection text). `bash` / `pwsh` remain unblocked so the Lead retains read-only verification capability.
- **Subtree-scoped control tools**: All seven `lead_*` tools (`lead_activity`, `lead_job_kill`, `lead_compact`, `lead_switch_model`, `lead_decision_post` / `lead_decision_list` / `lead_decision_clear`) mount strictly onto each `lead-*` root's `rootAgent.ctx.tools`, never into the global tool registry, and validate target membership via `collectDescendantSessions` / `resolveDescendantTarget` to block cross-tree access or blind kills.
- **Non-blocking lifecycle hooks**: The plugin listens to `agent/created`, `agent-preset/selected`, `agent/status`, and `agent/inbox/claimed` to auto-enable Team for `lead-*` roots and drain deferred compaction/model-switch queues. `agent/created` returns synchronously and never awaits `agent.whenIdle()` inline, preventing agent-creation deadlocks.
- **Collision yielding & graceful degradation**: Each host service (`skills`, `commands`, `agentTeams`, etc.) is acquired through its own `ctx.inject()` call so missing services warn and skip only that surface. If another plugin already registers `lead-mode` or `team-digest`, DSH keeps the first registration and this plugin yields.

## Preset deltas vs. official baselines

Lead mode alters workflow rather than tool capabilities, so each preset mirrors an official preset field by field, keeping only necessary changes:

| Preset | Plugin rows | Official baseline | Delta |
|---|---|---|---|
| `lead-ptc` | 26 (24 baseline + 2 dual-version conditional rows) | `ptc` | `skill-filesystem` drops `customSkillDirs`; `tool-subagent` sets `agentPreset: ptc`; two renamed package pairs use `!!js` conditionals |
| `lead-cordis` | 23 | `cordis` (Create) | `skill-filesystem` drops `customSkillDirs`; `tool-subagent` sets `agentPreset: cordis` |

The persona is identical to the official English baseline and is not a delta. The `tool-plugin-manager` row and `skill-filesystem`'s `excludedSkills` (`lead-cordis` only) already exist in the official presets and are likewise not deltas; `test/fixtures/` retains the official preset snapshots used for structural regression checks.

The standing Lead instruction (`LEAD_ROLE_SECTION`, 466 characters, capped at 479 / errors at 480) has six concise directives:

1. Decide, split, and delegate only; members perform all exploration and risk-tiered verification (L0 direct evidence check; L1/L2 independent verification), while the Lead evaluates and reports conclusions; protect primary goals, log side items as leftovers, require concrete criteria, and never self-patch rework.
2. Load `lead-mode` before delegating for generation diffs, model picking, task boards, write scopes, parallelism, verification, self-planning & closed-loop drive, long-horizon stop-loss, and escalation.
3. Call `list_subagent_models` first to pick valid `provider/model` pairs without inventing IDs (single entry inherits parent route).
4. End the turn after delegating to await settlement notices; never poll with `wait_agent`, nudge with `send_message`, and dispatch parallelizable tasks together.
5. Check `team_task_*` up front (SDK block in PTC, tool list otherwise); halt when missing, never work solo or fake teammates with `subagent`, and direct the user to `/lead-mode`.
6. Instruct members to create `.scratch/<effort>/worklog-<mate>.md` as step 1 and append a closing update before finishing.

Descendant subagents receive `TEAMMATE_CLOSING_SECTION` (199 characters), clarifying that they may explore, edit code, and run tests directly without delegating further and specifying the 4-state, 4-section closing template.

### Detailed preset configuration notes

- **`lead-ptc`**: Reproduces the official deltas between `ptc` and `standard` — `workflow-ptc` and `tool-workflow` both `disabled: true`, and `tool-cordis` replaced by `tool-registry-ptc` — plus the preset's own `id`/`order`. It also carries two `!!js` conditional rows so `tool-registry-ptc` / `tool-executor-ptc` and `tool-document` / `tool-office` select whichever package the host installs across `0.2.2-rc.5` and `0.2.3-alpha.3+`. Only `run_code` runs directly (the default-on CUA `cua_run_code` is a `tools.cua_run_code` program binding, not a direct tool here); all other tools execute via `tools.xxx()`.
- **`lead-cordis`**: Mirrors official `cordis` directly—keeps `tool-cordis`, the `planning` group, and active `workflow` rows, while omitting the `ptc`-side `tool-registry-ptc` and `tool-document` / `tool-office`.
- **Why `customSkillDirs` is omitted**: Both official `ptc` and `cordis` define `skill-filesystem`'s `customSkillDirs` via a `!!js` expression resolving `@deepseek-ai/dsh-agent-preset/package.json` relative to the patch file's `baseUrl`. Inside `app.asar`, that resolves; from `node_modules/dsh-lead-mode/`, it throws at load time. Mounting `skill-filesystem` without that config avoids the crash, at the cost of excluding `dsh-doc` from both presets' filesystem skill directories.
- **Official interrupt setting preserved**: Keeps `config.interrupt: false` on `tool-subagent-control` in both presets, matching the official baselines, so `lead-mode` treats hard interrupts as conditional.
- **Classic subagent rows preserved**: `tool-subagent-control` (which registers `list_agents` directly), `tool-subagent`, and `tool-subagent-fork` stay enabled. Team tools remain controlled by the host runtime, never by the presets.
