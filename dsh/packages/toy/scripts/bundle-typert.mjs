/**
 * The Typert generator emits ESM artifacts that import zod. The plugin market
 * requires runtime dependencies to be bundled, so inline zod into both
 * generated artifacts while keeping DSH's own peer packages external.
 */
import { build } from 'esbuild'
import { rename } from 'node:fs/promises'

const shared = {
  bundle: true,
  format: 'esm',
  target: 'node22',
  external: ['@deepseek-ai/*'],
  legalComments: 'inline',
  logLevel: 'warning',
}

for (const name of ['typert.host', 'typert.remote-client']) {
  const file = `lib/${name}.js`
  const temporary = `lib/${name}.bundled.js`
  await build({
    ...shared,
    ...(name === 'typert.remote-client' ? { platform: 'browser' } : { platform: 'node' }),
    entryPoints: [file],
    outfile: temporary,
  })
  await rename(temporary, file)
}
