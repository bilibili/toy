# AGENTS.md

Repository-wide instructions for AI coding agents (and contributors). This
repository ships these products, and most changes belong to one of them:

| Path | Product | Distribution |
|---|---|---|
| `skills/toy/` | The `toy` agent skill (workflow, references, `toy_doctor.py`) | `npx skills add bilibili/toy` |
| `dsh/` | `@bilibili/dsh-toy`, the DeepSeek Harness adapter (Web UI + `toy_*` tools) | GitHub Release tarball |
| `dsh/packages/toy-core/` | `@bilibili/toy-core`, harness-neutral core + shared tool contract | bundled into adapters (private) |
| `dsh/packages/toy-mcp/`, `plugin.json`, `mcp.json`, `mcp/` | `@bilibili/toy-mcp` stdio MCP server + Agent Plugins 1.0.0 bundle | GitHub Release archive (`agent-plugin-v*`) |

**Plugin work has its own guide: [`dsh/AGENTS.md`](dsh/AGENTS.md).** Read it
before touching anything under `dsh/`.

## Rules that apply everywhere

- **`skills/toy` is the only copy of the skill.** The DSH plugin does not bundle
  it; the Agent Plugins release archive packages this same directory. Never add
  a `skill/` copy, provider or build step for it.
- **Never run Toy write commands against the real platform** while testing:
  publish, update, submit, bind, shared-storage writes, history clear, login or
  logout. The plugin's tests and manual checks use
  `dsh/packages/toy/test/fixtures/fake-toy.mjs` and a throwaway `DSH_HOME`.
  Read-only queries against a real account are fine.
- **No secrets and no npm release channel.** CI uses only the automatic
  `GITHUB_TOKEN`.
- **Releases and merges are human-approved:** do not push tags, force-push
  `main`, or merge PRs unless a human asked for that exact action.
- **Never commit generated output or installs:** `dsh/packages/toy/lib/`,
  `dsh/packages/toy-mcp/dist/`, `release/`, `node_modules/`, `*.tgz`,
  `dsh/packages/toy/skill/`.
- Keep changes minimal; update the relevant README when behaviour, commands or
  configuration change.

## Skill changes (`skills/toy/`)

- `SKILL.md` must keep `name: toy` and a `description`; the directory name stays
  `toy` (skills discovery rules).
- Every referenced file (`references/*.md`, `scripts/toy_doctor.py`) must exist.
- Update the root [`README.md`](README.md) skill list when adding/removing files.
- **No plugin version bump and no tag.** Users get skill changes through
  `npx skills update` (or the panel's Skill card); DSH watches the agents
  directory.

## Where to look

- Skill install/update: root `README.md` → Skills.
- Plugin install/update, the panel, tools, configuration, safety model:
  root `README.md` → DSH plugin and `dsh/packages/toy/README.md`.
- MCP server / Agent Plugins manifests, confirmation and environment config:
  `dsh/packages/toy-mcp/README.md` and root `README.md` → MCP Server 与 Agent Plugins.
- Plugin development, verification, versioning and release: `dsh/AGENTS.md`.
- CI: `.github/workflows/dsh-plugin.yml` and `.github/workflows/agent-plugin.yml`.
- Agent Plugins release tags are `agent-plugin-v<plugin.json version>`; DSH tags
  remain `dsh-plugin-v<package.json version>`. Do not push tags unless a human
  asked for that exact release.

## Quick commands

```sh
# Plugin / core / MCP (build + tests, fake toy binary; no real platform access)
pnpm --dir dsh install
pnpm --dir dsh check

# Agent Plugins manifest + fixed-path validation
node scripts/build-agent-plugin.mjs --check

# Skill: nothing to build; run the doctor regressions and review the edited files and links
python3 -m unittest discover -s tests -p 'test_*.py' -v
```
