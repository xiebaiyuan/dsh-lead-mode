# 开发与发布

[← 返回 README](../README.zh-CN.md) · [English](en/development.md)

## 仓库结构

```text
package.json                     包元数据，dsh.bundle.patch 指向 cordis.patch.yml
cordis.patch.yml                 三条 insert：插件本体 + lead-ptc 预置 + lead-cordis 预置
lib/                             宿主入口与运行时控制模块（共 5 个零依赖 ESM 模块）：
  index.js                         扫描 skills/、注册 /lead-mode 与 /decide、自动开 Team、挂载工具与提示词
  guard.js                         Lead 根防误写守卫（tools.guard，按 isLeadRoot 过滤，只放行 .scratch/；静态扫描 run_code / cua_run_code 的 Node 写盘，raw cua 无代码载荷不在扫描面）
  observability.js                 lead_activity 与 lead_job_kill（子树隔离观测与安全杀作业）
  lifecycle.js                     lead_compact 与 lead_switch_model（空闲/回合边界延迟执行队列）
  decisions.js                     lead_decision_*、/decide 命令与 lead-mode:decisions 提示词上下文
locale/                          插件管理页多语言元数据（zh.json、en.json，随 npm 包发布）
skills/lead-mode/SKILL.md        Lead 工作法主文档（357 行）
skills/lead-mode/references/     六份按需参考：ptc-calls、old-gen、member-models、model-roster.json、tool-signatures、long-horizon
skills/team-digest/SKILL.md      团队汇总 skill（155 行）
dsh-plugin.naming.json           插件命名清单（含 7 个 lead_* 工具、2 条命令、2 个 skill）
test/                            4 份零依赖行为测试，共 96 条用例（fixtures/ 为 0.4.1 官方预置对照基线）
scripts/                         校验与发布脚本（check-patch、validate-names、changelog-section、sync-naming-validator）
assets/                          图标（icon.svg 随 npm 包发布）、社交预览图、机制图与实机截图
docs/                            中文补充文档（docs/en/ 为对应英文版，均不打进 npm 包）
reports/                         按 effort 归档的核对报告与团队汇总
obsidian-docs/adr/               架构决策记录（ADR）
README.md / README.zh-CN.md      中英文主页说明（随 npm 包发布）
GLOSSARY.md / CHANGELOG.md       领域术语表与版本更新记录
```

## 本地开发与校验

仓库测试与检查脚本零外部依赖，不需要执行 `npm install`（否则会为 `peerDependencies` 拉取九百多个 `@deepseek-ai/*` 包）：

```bash
npm test
npm run check
npm run pack:dry
```

等价底层命令：

```bash
node --check lib/index.js && node --check lib/guard.js && node --check lib/observability.js && node --check lib/lifecycle.js && node --check lib/decisions.js
node --test test/*.test.mjs
node scripts/validate-names.mjs --manifest ./dsh-plugin.naming.json
node scripts/check-patch.mjs
```

注意：`node --test test` 的目录形式在 Node 24 上不可用（`engines.node >= 24.9.0`），会报 `Cannot find module '/…/test'`（目录被当成模块路径解析）；Node 26.8.0 起才支持传入目录并递归。因此 `package.json` 保留 `test/*.test.mjs` glob 展开。CI 在 Node 24 与 26 上验证，并检查 `docs/`、`test/`、`.github/`、`scripts/`、`references/` 不会混入 npm 包。

## 发布新版本

向 GitHub 推送 `v*` tag 会自动触发 `.github/workflows/release.yml`，通过 npm 的 Trusted Publishing（OIDC）直接发包，无需保存静态 token，也不弹窗要求 2FA，并在发包后自动抽取 `CHANGELOG.md` 对应章节创建 GitHub Release。

首次发布前需在 npmjs.com 的包设置中配置一次 Trusted Publisher：

| 字段 | 填写值 |
|---|---|
| Organization or user | `xiebaiyuan` |
| Repository | `dsh-lead-mode` |
| Workflow filename | `release.yml` |
| Allowed actions | 勾选 `npm publish` |

注意不要只留默认的 `npm stage publish`，否则 CI 只会暂存而不会正式上线。

配置完成后按以下流程发版（确保 `CHANGELOG.md` 已包含对应版本章节，下面以示例版本 `0.3.5` 为例）：

```bash
npm version patch --no-git-tag-version
git commit -am "chore: bump to 0.3.5"
git tag v0.3.5
git push origin main --tags
```

Git tag 去掉 `v` 后必须与 `package.json` 的 `version` 完全一致，且不能低于当前 npm `latest`，否则 workflow 会直接中止退出。
