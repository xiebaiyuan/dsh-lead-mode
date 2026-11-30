# Design Tradeoffs

[← Back to README](../../README.md) · [中文](../design.md)

`dsh-lead-mode` avoids modifying DSH internals, layering a clean, removable workflow discipline beside official presets. This note records how it stays non-intrusive and documents every exact delta between the Lead presets and their official baselines. For motivation and boundaries, see [why.md](why.md).

## Staying out of the host's way

- **Additive only**: `cordis.patch.yml` contains exactly three `insert` entries: the plugin row (`dsh-lead-mode`) and the two new presets (`lead-ptc`, `lead-cordis`). Official `standard`, `ptc`, and `cordis` presets are untouched.
- **Zero tool registration or lifecycle hooks**: `lib/index.js` writes only to the `skills` and `commands` registries (plus startup warnings when services are absent). Uninstalling removes every trace.
- **First-come collision yielding**: If a host or another plugin already registers `lead-mode` or `team-digest`, DSH keeps the existing registration, logs a warning, and yields on this plugin's duplicate.

## Preset deltas vs. official baselines

Lead mode alters workflow rather than tool capabilities, so each preset mirrors an official preset field by field, keeping only two necessary changes:

| Preset | Plugin rows | Official baseline | Delta |
|---|---|---|---|
| `lead-ptc` | 24 | `ptc` | `skill-filesystem` drops `customSkillDirs`; `tool-subagent` sets `agentPreset: ptc` |
| `lead-cordis` | 23 | `cordis` (Create) | `skill-filesystem` drops `customSkillDirs`; `tool-subagent` sets `agentPreset: cordis` |

The persona is identical to the official English baseline and is not a delta. The `tool-plugin-manager` row and `skill-filesystem`'s `excludedSkills` (`lead-cordis` only) already exist in the official presets and are likewise not deltas: the three official fixtures in `test/fixtures/` match host `0.2.3-alpha.3` row for row.

Separately from the presets, a 475-character standing Lead instruction (`LEAD_ROLE_SECTION`) is registered via `ctx.systemPrompt.section` as `lead-mode:role` at `order: 610` (ten slots past the host's `TEAM_POLICY` section at 600). It is injected only for `lead-*` root sessions; `subagent`/`subagent_fork` descendants get `TEAMMATE_CLOSING_SECTION` (121 characters), and official presets get nothing. Its six directives are:

1. Decide, split, and delegate only; members perform all exploration and independent verification, while the Lead evaluates and reports conclusions; protect primary goals, log side items as leftovers, require concrete criteria, and never self-patch rework.
2. Load `lead-mode` before delegating for generation diffs, fresh/fork selection, model picking, task boards, write scopes, parallelism, verification, self-planning & closed-loop drive, long-horizon stop-loss, and escalation.
3. Call `list_subagent_models` first to pick valid `provider/model` pairs without inventing IDs (single entry inherits parent route).
4. End the turn after delegating to await settlement notices; never poll with `wait_agent`, nudge with `send_message`, and dispatch independent tasks together.
5. Check `team_task_*` up front (SDK block in PTC, tool list otherwise); halt when missing, never work solo or fake teammates with `subagent`, and direct the user to `/lead-mode`.
6. Instruct members to create `.scratch/<effort>/worklog-<mate>.md` as step 1 and append a closing update before finishing.

The length cap for this standing instruction is 479 characters (errors at 480) to keep standing per-turn prompt overhead small.

### Detailed preset configuration notes

- **`lead-ptc`**: Reproduces the three official deltas between `ptc` and `standard` — `workflow-ptc` and `tool-workflow` both `disabled: true`, and `tool-cordis` replaced by `tool-registry-ptc` — plus the preset's own `id`/`order`. Only `run_code` runs directly; all other tools execute via `tools.xxx()`.
- **`lead-cordis`**: Mirrors official `cordis` directly—keeps `tool-cordis`, the `planning` group, and active `workflow` rows, while omitting the `ptc`-side `tool-registry-ptc`. `tool-document` appears in both presets (renamed from `tool-office` in `0.2.3-alpha.2`).
- **Why `customSkillDirs` is omitted**: Both official `ptc` and `cordis` define `skill-filesystem`'s `customSkillDirs` via a `!!js` expression resolving `@deepseek-ai/dsh-agent-preset/package.json` relative to the patch file's `baseUrl`. Inside `app.asar`, that resolves; from `node_modules/dsh-lead-mode/`, it throws at load time. Mounting `skill-filesystem` without that config avoids the crash, at the cost of excluding `dsh-doc` from both presets' filesystem skill directories.
- **Synced `0.2.3-alpha.3` baseline**: Keeps `config.interrupt: false` on `tool-subagent-control` in both presets, matching the official baselines, so `lead-mode` treats hard interrupts as conditional.
- **Classic subagent rows preserved**: `tool-subagent-control` (which now registers `list_agents` directly), `tool-subagent`, and `tool-subagent-fork` stay enabled. Team tools remain controlled by the host runtime, never by the presets.
