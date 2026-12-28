# bilibili Toy — agent skills + DSH plugin

English · [简体中文](README.md)

Two ways to drive the Bilibili **Toy** creator platform from an agent:

- **Agent skills** — [`skills/toy`](skills/toy/SKILL.md), packaged in the
  [Agent Skills Specification](https://github.com/agentskills/agentskills). Install it into
  Claude Code, Codex, Cursor, DeepSeek Harness and 50+ other agents with one
  command.
- **DSH plugin** — [`dsh/`](dsh/), a [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
  bundle with a full Web UI and `toy_*` model tools for the same CLI.

Both paths wrap the official [`toy`](https://github.com/bilibili/toy) CLI; the
skill is documentation, while the plugin's safety rules (preview → confirmation
→ submit) are enforced in code.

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

The skill and DSH check each non-HTML filename for a content hash. A single
warning counts files with no recognizable hash, including source maps and other
auxiliary files. Those files appear last in the examples. The warning does
not block uploads or predict cache hits.
Resource diagnostics omit URL queries and fragments.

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

- DeepSeek Harness `0.2.1-rc.2` through `0.4.x` (the package's `engines.dsh` is
  `>=0.2.1-rc.2 <0.5.0`)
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

## Layout

```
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
  packages/toy/           # @bilibili/dsh-toy bundle: host, Web UI, tests
  packages/dsh-typert-protocol/  # vendored Typert protocol the build targets
.github/workflows/        # CI: build/test, and tag-driven release tarballs
```

## Development

The offline doctor also reads ZIP entries with `./` prefixes or backslash
separators, checking the entry HTML and its resources as package-relative paths.

```sh
pnpm --dir dsh install    # build/test toolchain
pnpm --dir dsh check      # build + node:test suite (fake toy binary)
python3 -m unittest discover -s tests -p 'test_*.py' -v   # toy_doctor.py regressions (stdlib, offline)
```

Agents and contributors: the working rules, verification playbooks and release
checklist are in [`AGENTS.md`](AGENTS.md).

## License

[MIT](LICENSE)
