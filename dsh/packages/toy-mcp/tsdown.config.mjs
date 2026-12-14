/**
 * Bundle the MCP server into one self-contained ESM file for the Agent
 * Plugins release archive (and for local `mcp.json` use after a build).
 */
export default {
  entry: ['src/server.js'],
  outDir: 'dist',
  format: 'esm',
  platform: 'node',
  clean: true,
  dts: false,
  deps: {
    alwaysBundle: [/^@bilibili\/toy-core(?:\/.*)?$/],
  },
  outputOptions: {
    entryFileNames: 'server.js',
  },
}
