# Development & Release

[← Back to README](../../README.md) · [中文](../development.md)

## Repository layout

```text
package.json                     Package metadata; dsh.bundle.patch → cordis.patch.yml
cordis.patch.yml                 Three inserts: host plugin + lead-ptc + lead-cordis
lib/                             Host entry & scoped runtime controls (5 zero-dependency ESM modules):
  index.js                         Auto-discover skills/, register /lead-mode & /decide, auto-enable Team, mount tools & prompts
  guard.js                         Lead root write guard (tools.guard filtered by isLeadRoot, .scratch/ allowlist; statically scans Node fs writes inside run_code / cua_run_code, raw cua has no code payload and is not scanned)
  observability.js                 lead_activity & lead_job_kill (subtree-scoped observation & safe job termination)
  lifecycle.js                     lead_compact & lead_switch_model (idle/turn-boundary deferred queues)
  decisions.js                     lead_decision_*, /decide command & lead-mode:decisions prompt context
locale/                          Plugin manager i18n metadata (zh.json, en.json; shipped in npm tarball)
skills/lead-mode/SKILL.md        Core Lead method skill (357 lines)
skills/lead-mode/references/     Six on-demand files: ptc-calls, old-gen, member-models, model-roster.json, tool-signatures, long-horizon
skills/team-digest/SKILL.md      Team wrap-up digest skill (155 lines)
dsh-plugin.naming.json           DSH plugin naming manifest (7 lead_* tools, 2 commands, 2 skills)
test/                            4 zero-dependency test suites, 96 tests (fixtures/ mirrors 0.4.1 official presets)
scripts/                         CI & release helpers (check-patch, validate-names, changelog-section, sync-naming-validator)
assets/                          Icons (icon.svg shipped in npm), social preview, diagrams, and UI screenshots
docs/                            Chinese supplemental docs (docs/en/ holds English counterparts; excluded from npm)
reports/                         Archived digests and compatibility audit reports
obsidian-docs/adr/               Architecture Decision Records
README.md / README.zh-CN.md      English & Chinese homepages (shipped in npm tarball)
GLOSSARY.md / CHANGELOG.md       Canonical vocabulary and release notes
```

## Local development & checks

The test suite and checks rely solely on built-in Node.js modules. Avoid running `npm install`, which would pull 900+ `@deepseek-ai/*` transitive packages from `peerDependencies`:

```bash
npm test
npm run check
npm run pack:dry
```

Equivalent direct commands:

```bash
node --check lib/index.js && node --check lib/guard.js && node --check lib/observability.js && node --check lib/lifecycle.js && node --check lib/decisions.js
node --test test/*.test.mjs
node scripts/validate-names.mjs --manifest ./dsh-plugin.naming.json
node scripts/check-patch.mjs
```

Note: `node --test test` does not work on Node 24 (`engines.node >= 24.9.0`) — it fails with `Cannot find module '/…/test'` because the directory is resolved as a module path; only Node 26.8.0+ accepts a directory and recurses. `package.json` therefore keeps the `test/*.test.mjs` glob expansion. CI runs Node 24 and Node 26 and asserts that `docs/`, `test/`, `.github/`, `scripts/`, and `references/` are excluded from `npm pack`.

## Releasing a new version

Pushing a `v*` tag triggers `.github/workflows/release.yml`, publishing via npm Trusted Publishing (OIDC) without stored tokens or 2FA prompts, and automatically creating a GitHub Release using the matching section from `CHANGELOG.md`.

Configure the Trusted Publisher once in npmjs.com package settings:

| Field | Value |
|---|---|
| Organization or user | `xiebaiyuan` |
| Repository | `dsh-lead-mode` |
| Workflow filename | `release.yml` |
| Allowed actions | Check `npm publish` |

Do not leave only `npm stage publish` selected, or CI will stall waiting for manual promotion.

Release steps (after adding the release section to `CHANGELOG.md`, using `0.3.5` as an example):

```bash
npm version patch --no-git-tag-version
git commit -am "chore: bump to 0.3.5"
git tag v0.3.5
git push origin main --tags
```

The tag version (without the `v` prefix) must match `package.json` `version` and exceed the published `latest` version on npm, or the release workflow aborts before publishing.
