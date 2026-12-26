# bilibili Toy — agent skills + DSH plugin + MCP server

English · [简体中文](README.md)

Three ways to drive the Bilibili **Toy** creator platform from an agent:

- **Agent skills** — [`skills/toy`](skills/toy/SKILL.md), packaged in the
  [Agent Skills Specification](https://github.com/agentskills/agentskills). Install it into
  Claude Code, Codex, Cursor, DeepSeek Harness and 50+ other agents with one
  command.
- **DSH plugin** — [`dsh/`](dsh/), a [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
  bundle with a full Web UI and `toy_*` model tools for the same CLI.
- **MCP server & Agent Plugins bundle** — [`dsh/packages/toy-mcp`](dsh/packages/toy-mcp/README.md)
  is a stdio MCP server built on the shared core; the root [`plugin.json`](plugin.json) +
  [`mcp.json`](mcp.json) package that MCP server together with the Skill as an
  Agent Plugins 1.0.0 plugin.

All three wrap the official [`toy`](https://github.com/bilibili/toy) CLI; the
skill is documentation, while the DSH plugin and MCP server share one core and
enforce the safety rules (preview → confirmation → submit) in code.

## Skills

### Install

```sh
# Interactive: choose the skills and agents
npx skills add bilibili/toy

# Non-interactive, for one agent:
npx skills add bilibili/toy -a claude-code      # project: .claude/skills
npx skills add bilibili/toy -a codex -g         # global:  ~/.agents/skills
npx skills add bilibili/toy -a codex            # project: .agents/skills
```

`npx skills` discovers skills under the top-level [`skills/`](skills/) directory.
With no `-a`, it installs to every supported agent; pick one when you only want a
specific agent's directory. DSH itself scans `<project>/.agents/skills`
(rank 200) and `~/.agents/skills` (rank 500), so the `codex` target is the
DSH-ready one.

### Update

```sh
npx skills check
npx skills update
```

### What's inside

| Skill | What it does |
| ----- | ------------ |
| [`toy`](skills/toy/SKILL.md) | Publish, update, preview, and inspect Toy pages through the official `toy` CLI |

- `references/installation.md` — installing/logging in to the CLI
- `references/content-checklist.md` — what a Toy package needs before review
- `references/error-codes.md` — CLI errors and how to react
- `scripts/toy_doctor.py` — zero-dependency static preflight for a package

A skill is a directory with a `SKILL.md` whose frontmatter carries a
lowercase-hyphen `name` (matching the directory name) and a `description`; see
the [format specification for Agent Skills](https://agentskills.io/specification).

## DSH plugin

[`dsh/`](dsh/) is a [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
plugin bundle (package `@bilibili/dsh-toy`, `dsh/` is a small pnpm workspace for
building it). It adds a **bilibili Toy** panel to the sidebar — My Toys, PV/UV
stats, the precheck → preview → explicit-confirm publish wizard, and local
history — plus the same operations as `toy_*` tools for the model. One Host
implementation backs both, so the rules cannot drift.


### Requirements

- DeepSeek Harness `0.2.1-rc.2` (see the package's `engines.dsh`)
- the `toy` CLI on the host, plus a logged-in session (`toy login`); `v0.8.1+`
  is recommended (`toy upgrade`). Feature-specific requirements:
  - the live Toy square (weekly picks and official videos on the consumer
    home shown to signed-out users and accounts without a published Toy)
    needs `v0.8.1+`; an older CLI shows an upgrade error there
  - server-defined notification categories need `v0.6.8+`; an older CLI falls
    back to the panel's built-in category names
  - no explicit minimum is documented for publish/update/list/stats; an older
    CLI may lack newer features, so upgrade first if something fails
- Node.js 22.20+ only for `npx skills` installs and building from source

### Install

```sh
dsh plugin --profile web add https://github.com/bilibili/toy/releases/latest/download/bilibili-dsh-toy.tgz
```

Pinned versions, source builds and update/restart notes are in the
[package README](dsh/packages/toy/README.md#install).

### The skill is not bundled

The plugin does not ship a copy of the skill; install it with the command under
[Skills](#skills). The panel's **Skill** card shows the installed version,
content hash and update time and can run the same update after a confirmation.

Full details — tabs, configuration, the security model and known limitations —
are in [`dsh/packages/toy/README.md`](dsh/packages/toy/README.md).

## MCP server and Agent Plugins

DSH and MCP share the harness-neutral core in
[`dsh/packages/toy-core`](dsh/packages/toy-core): CLI boundary, precheck,
package/poster/icon fingerprints, pending store, publish/submit/history-clear
gates and the `toy_*` tool contract. The DSH package keeps its Cordis entry,
Typert Remote, Web UI and tool cards; [`dsh/packages/toy-mcp`](dsh/packages/toy-mcp/README.md)
is a standalone stdio MCP server exposing the same eight `toy_*` tools and
result shapes.

- **Confirmation** — uses MCP `elicitation/create` when available; otherwise
  opens a one-shot loopback-only (`127.0.0.1`) browser confirmation page with
  validated `Host`/`Origin`/`Sec-Fetch-Site`, host-side pending data and a nonce
  that never appears in tool output or logs. If neither channel is usable it
  fails closed and never submits.
- **Login** — `toy_account action=login` returns the authorization URL
  immediately; poll `toy_account action=status` afterwards.
- **Agent Plugins 1.0.0** — the root [`plugin.json`](plugin.json) +
  [`mcp.json`](mcp.json) package `skills/toy` and the bundled `mcp/server.js`
  at the fixed locations; `npx skills add bilibili/toy` still works unchanged.
  CI builds a clean directory archive on `agent-plugin-v*` tags
  (`bilibili-toy-agent-plugin-<version>.tar.gz`, stable alias
  `bilibili-toy-agent-plugin.tar.gz`) and never commits generated output.
- **Requirements** — Node.js 22+ and an installed, logged-in `toy` CLI on the
  host; see the [toy-mcp README](dsh/packages/toy-mcp/README.md) for
  environment configuration.
- **No Web UI** — Agent Plugins v1 has no UI component; other harnesses get
  the Skill and MCP tools. DSH continues to use its native plugin, whose
  tarball still does not bundle the skill.

```sh
# Validate the root Agent Plugins manifests and fixed paths
node scripts/build-agent-plugin.mjs --check

# Build the single-file MCP server used by the Agent Plugins archive
pnpm --dir dsh --filter @bilibili/toy-mcp build
```

## Layout

```
plugin.json               # Agent Plugins 1.0.0 manifest (skill + MCP)
mcp.json                  # Agent Plugins MCP config (stdio, node ${PLUGIN_ROOT}/mcp/server.js)
mcp/
  server.js               # local-checkout launcher; the release archive replaces it with the bundled server
scripts/
  build-agent-plugin.mjs  # Agent Plugins validation and release directory assembly
skills/
  toy/
    SKILL.md              # skill definition (YAML frontmatter: name, description)
    references/           # supporting docs loaded on demand
      installation.md
      content-checklist.md
      error-codes.md
    scripts/
      toy_doctor.py       # zero-dependency static preflight for Toy packages
tests/                    # stdlib unittest regressions for toy_doctor.py (not shipped with the skill)
dsh/
  package.json            # private pnpm workspace (build/test toolchain)
  packages/toy-core/      # @bilibili/toy-core: harness-neutral core + shared tool contract
  packages/toy/           # @bilibili/dsh-toy: DSH adapter (host, Web UI, tests)
  packages/toy-mcp/       # @bilibili/toy-mcp: stdio MCP adapter and single-file build
  packages/dsh-typert-protocol/  # vendored Typert protocol the build targets
.github/workflows/        # CI: DSH plugin / Agent Plugins builds, tests and releases
```

## Development

The offline doctor also reads ZIP entries with `./` prefixes or backslash
separators, checking the entry HTML and its resources as package-relative paths.

```sh
pnpm --dir dsh install    # build/test toolchain
pnpm --dir dsh check      # build + all workspace node:test suites (fake toy binary)
node scripts/build-agent-plugin.mjs --check   # validate root Agent Plugins manifests/fixed paths
python3 -m unittest discover -s tests -p 'test_*.py' -v   # toy_doctor.py regressions (stdlib, offline)
```

Agents and contributors: the working rules, verification playbooks and release
checklist are in [`AGENTS.md`](AGENTS.md); MCP/Agent Plugins details are in
[`dsh/packages/toy-mcp/README.md`](dsh/packages/toy-mcp/README.md).

## License

[MIT](LICENSE)
