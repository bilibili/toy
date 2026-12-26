# @bilibili/toy-mcp

A zero-dependency stdout/stderr stdio MCP server for the Bilibili [Toy](https://www.bilibili.com/toy)
creator CLI, built on `@bilibili/toy-core`. It exposes the same eight `toy_*`
tools as the DSH plugin:

`toy_account`, `toy_list`, `toy_stats`, `toy_history`, `toy_precheck`,
`toy_publish`, `toy_submit`, `toy_run`.

- **preview → explicit confirmation → submit** — `toy_publish` only prepares a
  preview (or plans a metadata-only update) and never passes `--yes`;
  `toy_submit` asks for a human confirmation and only then re-runs the exact
  prepared argv with `--yes`. Package/poster/icon fingerprints are checked
  before the prompt and again by the core service.
- **no upload while precheck has an ERROR**, and `toy_run` is validated against
  the live `toy --help-json` as read-only.
- **destructive local history clear** (`toy_history clear: true`) goes through
  the same confirmation gate and a one-shot Host ticket.

## Confirmation

The server supports two confirmation channels:

1. **MCP elicitation** (`elicitation/create`) when the client advertises the
   `elicitation` capability in `initialize`;
2. a **loopback-only browser confirmation page** (`127.0.0.1`, random
   one-shot path, validated `Host`/`Origin`/`Sec-Fetch-Site`, 120s timeout)
   when elicitation is unavailable.

The loopback URL/nonce is never logged or returned to the model. If neither
channel is usable, the server fails closed and nothing is submitted.
Set `TOY_MCP_CONFIRMATION=deny` to disable both channels (useful for read-only
harnesses and tests).

Prepared publish intents are kept in memory by the running server process and
scoped to a per-connection owner id. Restarting the MCP server drops the pending
store (and its owner id), so a preview prepared before a restart must be
prepared again with `toy_publish`; the owner scope also prevents one session
from submitting another session's preview.

## Configuration

All configuration is optional and read from environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `TOY_BINARY` | `''` | Path to the `toy` binary; empty checks `PATH`, then the default install location |
| `TOY_TIMEOUT_MS` | `60000` | Read-only CLI timeout |
| `TOY_UPLOAD_TIMEOUT_MS` | `600000` | Package upload / submit timeout |
| `TOY_LOGIN_TIMEOUT_MS` | `300000` | Browser OAuth wait timeout |
| `TOY_MAX_OUTPUT_BYTES` | `8388608` | Captured stdout/stderr budget per call |
| `TOY_PRECHECK` | `block` | `block` / `warn` / `off` |
| `TOY_PENDING_TTL_MS` | `1800000` | Preview → submit window |
| `TOY_MCP_CONFIRMATION` | `auto` | `auto` / `elicitation` / `loopback` / `deny` |
| `TOY_MCP_CONFIRM_TIMEOUT_MS` | `120000` | Loopback / elicitation confirmation timeout |

The `toy` CLI must be installed and logged in on the host (`toy login`); the
server spawns it with credential-like environment variables removed (name
segments `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `CREDENTIAL`, `COOKIE`, `AUTH`;
non-secret names such as `TOKENIZERS_PARALLELISM` are kept). `toy_account action=login`
starts the OAuth flow and returns the authorization URL immediately; poll
`toy_account action=status` after the user authorizes.

## Development

```sh
pnpm --dir dsh install
node dsh/packages/toy-mcp/test/server.test.mjs # or: pnpm --dir dsh -r test
```

Tests use `dsh/packages/toy/test/fixtures/fake-toy.mjs` and never touch the
real platform.
