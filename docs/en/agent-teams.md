# Agent Teams Across Two Generations

[← Back to README](../../README.md) · [中文](../agent-teams.md)

Lead mode delegates through the official DSH Agent Teams runtime rather than bundling its own. Two host generations implement different APIs, identified by inspecting the session's tool list rather than version strings. `0.6.0` supports only DSH `0.4.0-rc.2` and `0.4.1-alpha.1`, both of which use the newer `subagent` form; the legacy generation below is historical reference only, and 0.6.0 no longer supports old hosts. This page compares both generations, shows how to enable each, notes PTC-specific call rules, and details parallel dispatch constraints.

## Side-by-side comparison

The legacy generation ended with `0.2.2-rc.1` (historical reference; not supported by 0.6.0); the newer generation ships with base/web bundles, starting at `rc.3` of the `0.2.2` line, and is what supported 0.4.x hosts (`0.4.0-rc.2`, `0.4.1-alpha.1`) use. This boundary describes the runtime API only; `dsh-lead-mode` `0.6.0` supports `^0.4.0-rc.2 || ^0.4.1-alpha.1` only.

| Dimension | Legacy (`<= 0.2.2-rc.1`, historical reference) | New (including supported 0.4.x hosts) |
|---|---|---|
| Package location | `@deepseek-ai/dsh-experimental-tool-agent-team@0.2.2-rc.1` in desktop `asar` | `packages/team/tool-agent-team` & `packages/subagent/*` |
| Spawn member | `spawn_teammate({ name, description, prompt, context })` | `subagent({ description, prompt, name?, agent_preset?, provider?, model?, reasoning_effort? })` (the child shares the parent's working directory; the parameter list has no `cwd`); `subagent_fork` to inherit history |
| Identity | Persistent named teammate addressed by `target` | Session ID + path from root (`reviewer/checker`), root fixed as `lead` |
| Messaging | `send_message({ target, message })` | `send_message({ agent, message })` → `{ messageId }` |
| Interrupt | `interrupt_agent({ target })` | `interrupt_agent({ agent })` → `{ accepted }` (the tool's own `interrupt` parameter defaults to `true`, but the official `ptc`/`standard` baselines and both `lead-*` presets set `interrupt: false`) |
| Roster | `list_agents({})` lists Lead and teammates | `list_agents({})` lists the full tree `{ name, status, description? }`, adding `corrupt`, `unsupported`, `unavailable` |
| `wait_agent` semantics | Team-scoped: waits for member status, messages, or task changes; returns `noProgress` immediately if idle | Subagent control tool: waits only on the caller's inbox (messages, completion, user input); returns `{ timedOut }` only |
| Task board owner | Four `team_task_*` tools; owner is member name | Same four tools; owner is name or Session ID (`ownerName` → `ownerId`) |
| How to enable | Install `@deepseek-ai/dsh-experimental-agent-team-profile@0.2.2-rc.1` | **Do not install profile package** (`RETIRED_BUNDLES`; app-boot deletes it). Enable session switch **Agent team collaboration** (earlier: **Use agent team**) in Models & Reasoning menu |
| Member model | Inherits Lead; `spawn_teammate` has no model args | `subagent` accepts `provider`, `model`, `reasoning_effort`, and `agent_preset` |
| Member limit | `agentTeams.config.maxMembers` | `maxMembers` config key rejected; cap unavailable |

Newer hosts removed `spawn_teammate` and moved `wait_agent` into general subagent control tools scoped to the caller's inbox.

## Detecting which generation you are running

Check the active tool list rather than guessing from version numbers:

| Visible tools | Generation | Next step |
|---|---|---|
| `spawn_teammate` present | Legacy (historical) | Only old plugin releases support it; on 0.6.0 keep using an older plugin release |
| No `spawn_teammate`, but `subagent` + `team_task_*` present | New | Do not install anything; session Team switch is already active |
| No `team_task_*` tools at all | Team is off | Check the session switch first; install the profile package only if on a legacy host without that switch |

Never install the retired profile package on a newer host; `app-boot` deletes it automatically.

## Enabling legacy hosts: profile package (historical; not supported by 0.6.0)

> Kept only for reading old host records. `0.6.0` supports `0.4.0-rc.2` and `0.4.1-alpha.1` only and no longer installs or supports the profile package in this section.

```bash
dsh plugin --profile <your profile> add @deepseek-ai/dsh-experimental-agent-team-profile@0.2.2-rc.1
```

`0.2.2-rc.1` is the final released legacy line; replace the pin to match `dsh --version`. **Always include the version pin**—omitting it installs `0.1.5-alpha.2` (`latest`), which fails to mount on `0.2.2` hosts. Restart DSH and verify with `/lead-mode`. See [usage.md](usage.md) for the dist-tag details.

## Enabling supported hosts (0.4.x): automatic on Lead presets, or session switch

Do not run the install command above on supported 0.4.x hosts (`0.4.0-rc.2`, `0.4.1-alpha.1`), where Team plugins ship in the base/web composition. Since `0.4.1-alpha.1`, new Web/Desktop sessions default to `ptc`, `standard` is the legacy mode (hidden by default), and the built-in `cordis` preset is removed (a recorded `cordis` id resolves to `standard`).

Selecting `lead-ptc` or `lead-cordis` automatically enables official Team on that root session via `ctx.agentTeams.setEnabled(agent, true)`. If you use `/skill lead-mode` in a non-Lead preset or turned the switch off manually, open **Models & Reasoning Level** inside your session and turn on **Agent team collaboration** (or **Use agent team**). This setting is per-session, not per-profile.

## Complementing Team primitives with optional `lead_*` tools

On supported 0.4.x hosts, the plugin mounts seven subtree-scoped control tools onto `lead-*` root sessions (`agent.ctx.tools`) to cover runtime blind spots without altering official Team primitives (older hosts or sessions missing backing services skip them gracefully):

- `lead_activity` / `lead_job_kill`: inspects recent key or error events within the calling Lead's subtree (zero-disk-IO reverse scan for online members, bounded tail-window reads for cold members) and verifies job ownership before terminating a stuck background job.
- `lead_compact` / `lead_switch_model`: queues active compaction for idle boundaries and holds mid-turn model switches until the next turn boundary to prevent cross-model `reasoning_content` replay failures.
- `lead_decision_post` / `lead_decision_list` / `lead_decision_clear` (paired with `/decide`): records non-blocking decisions without halting parallel tracks and delivers user answers back via `inject` / `followup`.

## Calling Team tools under PTC

`lead-ptc` runs tools through `run_code`, while `lead-cordis` invokes tools directly:

- **`lead-ptc` only**: Only `run_code` is directly callable; call `await tools.team_task_list({})`, `subagent`, and `send_message` inside your TypeScript program. CUA is generational: on `0.4.1-alpha.1` it is preset opt-in, and the conditional `tool-cua` row (`exposedTool: cua`) lets `lead-ptc` call the raw action tool `await tools.cua({ ... })` inside `run_code` (an action request, not a `{ code, description }` program; it has no JS write payload and is not on the static scan surface). On `0.4.0-rc.2`, CUA is still auto-registered and `cua_run_code` appears on `lead-ptc` as the `tools.cua_run_code` program binding, invoked as `await tools.cua_run_code({ code, description })`.
- **Both presets (CUA by generation)**: Since `0.4.1-alpha.1`, CUA is preset opt-in: the conditional `tool-cua` row on `lead-ptc` exposes the raw `tools.cua` action request, while `tool-cua` on `lead-cordis` exposes `cua_run_code` as a direct tool (parameters `{ code, description }`, with the legacy `{ program }` probe) and stays on the static Lead write-guard scan, rejecting Node fs writes outside `.scratch/`. On `0.4.0-rc.2`, CUA is auto-registered (`tool-cua` stays disabled because the package does not exist): native roots such as `lead-cordis` get `cua_run_code` as a direct tool, and the PTC root `lead-ptc` calls it through the `tools.cua_run_code` binding; both forms go through the same static scan as `run_code`. Raw `tools.cua` has no JS code payload and is not on the scan surface (the same tradeoff as not blocking `bash`), so never use CUA or desktop tools to bypass the guard.
- **`lead-ptc` only**: `team_task_list`, `team_task_get`, and `list_agents` are concurrency-safe and can run concurrently with `Promise.all`.
- **Both presets**: Never call `wait_agent` to wait on members (it wastes `run_code`'s 120s default / 600s max budget); end your turn after delegating and nudge via `send_message`.
- **Both presets**: The official `ptc` / `standard` baselines and both `lead-*` presets set `interrupt: false` on `tool-subagent-control` (the tool's own default is `true`); ask the user to enable it before hard interrupts, or send a message instructing the member to stop at a safe checkpoint.

## Why the presets do not embed the Team runtime

`@deepseek-ai/dsh-experimental-tool-agent-team` was the legacy host-level Team plugin; its `apply()` hooks `agent/created` globally across the host plane. Placing it inside a preset would double-mount Team tools and clash with host registration. Keeping runtime activation on the host side (the per-session switch; the legacy profile install is historical and not supported by 0.6.0) keeps boundaries clean.

## Which tasks can run in parallel

Parallel dispatch targets shorter wall-clock time and follows strict ordering: first triage every item under [skills/lead-mode/SKILL.md](../../skills/lead-mode/SKILL.md) `§12` so **only primary tasks and blocking supporting tasks** enter the parallel queue. Side items skip the queue even when their write scopes do not overlap, going straight into `.scratch/<effort>/leftovers.md`.

Queued items launch together in one batch whenever all three rules hold:

1. **No output dependency**: Task B does not read Task A's output (if changing A's findings invalidates B, chain them serially).
2. **Disjoint write scopes**: Partition ownership by file or directory—never schedule concurrent edits to the same file or mutable shared state.
3. **Parallel ROI exceeds overhead**: Merge tiny chunks, over-split read-only checks, or open-ended exploration into one member instead of spawning multiple teammates.

| Parallel-friendly pattern | How to split | Example |
|---|---|---|
| Read-only investigation | Partition by angle or subsystem | One inspects `skills/`, one checks `docs/`, one checks upstream behavior |
| Inventory & audits | Partition by directory or dimension | One audits terminology, one verifies test coverage |
| Risk-tiered verification | L0 passes via Lead check; L1 uses read-only diff review; L2 runs independently per chunk | Verify completed docs right away while code edits continue elsewhere |
| Disjoint implementation | Separate files, modules, or skills | One edits `docs/`, one edits `skills/`, one updates `test/` |

Three hard non-parallel cases:

- Dependent outputs: chain with `blocked_by`.
- Same-file edits: concurrent writes silently overwrite each other.
- Contended mutable state: concurrent `git commit` calls racing on `.git/index.lock`, shared temp profiles, or shared ports.

### Dispatch checklist

- No artificial batch cap—only the host's session member limit applies (visible as `maxMembers` on legacy `/lead-mode`; omitted on supported 0.4.x hosts).
- Include four fields in every prompt: **priority tier & primary criterion `#k`, member name, write scope, and verification criteria**.
- End your turn immediately after dispatching to await settlement notices.
- Use `blocked_by` only for truly dependent edges; launch independent work together.
- On every wake, inspect `#1..#M` primary criteria progress first instead of chasing side findings; process completed primary/supporting chunks as they arrive.

*(Note: `Promise.all` above refers to parallel read-only tool calls inside one `run_code` turn, distinct from dispatching multiple team members in parallel.)*
