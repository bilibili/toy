#!/usr/bin/env node
/**
 * Local-checkout entry for the Agent Plugins MCP server.
 *
 * Requires the workspace dependencies to be installed (`pnpm --dir dsh install`).
 * The release archive replaces this file with the self-contained bundle built
 * from `@bilibili/toy-mcp`, so the packaged plugin does not need a checkout or
 * workspace install.
 */

import { main } from '../dsh/packages/toy-mcp/src/server.js'

main()
