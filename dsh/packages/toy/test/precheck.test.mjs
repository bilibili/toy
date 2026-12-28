import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { precheck } from '../src/precheck.js'
import { buildZip } from './helpers/zip-writer.mjs'

const roots = []

async function workspace() {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-toy-precheck-'))
  roots.push(dir)
  return dir
}

after(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

function errors(result) {
  return result.findings.filter(finding => finding.severity === 'ERROR')
}

function warnings(result) {
  return result.findings.filter(finding => finding.severity === 'WARN')
}

async function packageWith(files) {
  const root = await workspace()
  for (const [name, content] of Object.entries(files)) {
    const full = join(root, name)
    await mkdir(join(full, '..'), { recursive: true })
    await writeFile(full, content)
  }
  return root
}

const GOOD_INDEX = '<!doctype html><html><head><title>Toy</title></head><body>ok</body></html>'
const fixtureUrl = new URL('../../../../tests/fixtures/content-fingerprints.json', import.meta.url)
const fingerprints = JSON.parse(await readFile(fixtureUrl, 'utf8'))

test('accepts a minimal valid package', async () => {
  const root = await packageWith({ 'index.html': GOOD_INDEX, 'app.js': 'console.log(1)' })
  const result = await precheck(root)
  assert.equal(result.ok, true, JSON.stringify(errors(result)))
  assert.equal(result.kind, 'dir')
})

test('errors when there is no index.html at all', async () => {
  const root = await packageWith({ 'page.html': '<html></html>' })
  const result = await precheck(root)
  assert.equal(result.ok, false)
  assert.match(errors(result)[0].message, /missing index\.html/)
})

test('errors on root-relative HTML resources, which go white under /toy/<slug>/', async () => {
  const root = await packageWith({
    'index.html': '<html><head><title>x</title><script src="/assets/app.js"></script><link href=\'/style.css\'></head></html>',
  })
  const result = await precheck(root)
  assert.equal(result.ok, false)
  assert.ok(errors(result).some(finding => finding.message.includes('/assets/app.js')))
  assert.ok(errors(result).some(finding => finding.message.includes('/style.css')))
})

test('errors on a missing local resource but ignores anchors and remote URLs', async () => {
  const root = await packageWith({
    'index.html': '<html><head><title>x</title></head><body><a href="#section">s</a><img src="https://i0.hdslb.com/a.png"><script src="./missing.js"></script></body></html>',
  })
  const result = await precheck(root)
  assert.equal(result.ok, false)
  const messages = errors(result).map(finding => finding.message).join('\n')
  assert.match(messages, /missing\.js/)
  assert.doesNotMatch(messages, /#section/)
  assert.doesNotMatch(messages, /hdslb/)
})

test('keeps paths and severities but omits queries and fragments from resource diagnostics', async () => {
  const root = await packageWith({
    'index.html': [
      '<html><head><title>Test</title><base href="/assets/?key=PRIVATE_BASE"></head><body>',
      '<img src="missing.png?sig=PRIVATE_IMAGE&amp;v=1#PRIVATE_ANCHOR">',
      '<script src="/app.js#PRIVATE_SCRIPT"></script>',
      '<a href="../other.htm?key=PRIVATE_LINK">link</a>',
      '<img src="escaped.png%3Fsig=PRIVATE_ENCODED">',
      '</body></html>',
    ].join(''),
    'style.css': 'body { background: url(tile.png?key=PRIVATE_CSS) }',
  })
  const result = await precheck(root)
  assert.equal(result.ok, false)
  const messages = errors(result).map(finding => finding.message).join('\n')
  for (const path of ['/assets/', 'missing.png', '/app.js', 'escaped.png', 'tile.png']) {
    assert.ok(messages.includes(path), messages)
  }
  assert.ok(warnings(result).some(finding => finding.message.includes('../other.htm')))
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_/)
})

test('flags root-relative CSS url() inside style blocks and attributes, not JS URLs', async () => {
  const root = await packageWith({
    'index.html': '<html><head><title>x</title><style>body{background:url(/bg.png)}</style></head><body><div style="background:url(\'/x.png\')"></div><script>const u = new URL(location)</script></body></html>',
  })
  const result = await precheck(root)
  const messages = errors(result).map(finding => finding.message).join('\n')
  assert.match(messages, /\/bg\.png/)
  assert.match(messages, /\/x\.png/)
  assert.doesNotMatch(messages, /new URL/)
})

test('errors when the entry index.html decompresses over 1 MB', async () => {
  const root = await packageWith({ 'index.html': `<html><head><title>x</title></head><body>${'a'.repeat(1024 * 1024)}</body></html>` })
  const result = await precheck(root)
  assert.equal(result.ok, false)
  assert.match(errors(result).map(finding => finding.message).join('\n'), /over the 1 MB limit/)
})

test('warns (not errors) when index.html is only inside a first-level folder', async () => {
  const root = await packageWith({ 'dist/index.html': GOOD_INDEX, 'dist/app.js': '1' })
  const result = await precheck(root)
  assert.equal(result.ok, true, JSON.stringify(result.findings))
  assert.ok(warnings(result).some(finding => finding.message.includes('dist/index.html')))
})

test('requireRootIndex turns the first-level case into an error', async () => {
  const root = await packageWith({ 'dist/index.html': GOOD_INDEX })
  const result = await precheck(root, { requireRootIndex: true })
  assert.equal(result.ok, false)
})

test('errors when two first-level index.html files make the entry ambiguous', async () => {
  const root = await packageWith({ 'a/index.html': GOOD_INDEX, 'b/index.html': GOOD_INDEX })
  const result = await precheck(root)
  assert.equal(result.ok, false)
  assert.ok(errors(result).some(finding => finding.message.includes('multiple first-level index.html')))
})

test('validates slug rules exactly like the server', async () => {
  const root = await packageWith({ 'index.html': GOOD_INDEX })
  const bad = await precheck(root, { slug: 'has space' })
  assert.equal(bad.ok, false)
  const long = await precheck(root, { slug: 'a'.repeat(65) })
  assert.equal(long.ok, false)
  const good = await precheck(root, { slug: 'my_toy-1' })
  assert.equal(good.ok, true, JSON.stringify(errors(good)))
})

test('validates the poster format and prefers a 4:3 landscape cover', async () => {
  const root = await packageWith({
    'index.html': GOOD_INDEX,
    'poster.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x03, 0x20, 0, 0, 0x03, 0x20]),
    'portrait.gif': (() => {
      const gif = Buffer.alloc(10)
      gif.write('GIF89a', 0, 'ascii')
      gif.writeUInt16LE(32, 6)
      gif.writeUInt16LE(64, 8)
      return gif
    })(),
    'notes.txt': 'x',
  })
  const portrait = await precheck(root, { poster: join(root, 'portrait.gif') })
  // A suffix/content mismatch is advice, not a blocker: the CLI validates by
  // content and stays the final authority.
  assert.equal(portrait.ok, true)
  assert.ok(warnings(portrait).some(finding => finding.message.includes('poster formats')))
  assert.ok(warnings(portrait).some(finding => finding.message.includes('poster content is gif')))

  const square = await precheck(root, { poster: join(root, 'poster.png') })
  assert.equal(square.ok, true)
  assert.ok(warnings(square).some(finding => finding.message.includes('4:3 landscape')))
})

test('warns (not errors) when an icon is over the CLI limits, since the limits are versioned', async () => {
  const root = await packageWith({
    'index.html': GOOD_INDEX,
    'icon.png': Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x08, 0x00, 0, 0, 0x08, 0x00]),
      Buffer.alloc(512 * 1024),
    ]),
  })
  const result = await precheck(root, { icon: join(root, 'icon.png') })
  assert.equal(result.ok, true, JSON.stringify(result.findings))
  const messages = warnings(result).map(finding => finding.message).join('\n')
  assert.match(messages, /icon is \d+ bytes/)
  assert.match(messages, /1024px/)
})

test('inspects a ZIP package using decompressed sizes', async () => {
  const big = `<html><head><title>x</title></head><body>${'a'.repeat(1024 * 1024)}</body></html>`
  const archive = buildZip([
    { name: 'index.html', data: big },
    { name: 'assets/app.js', data: 'console.log(1)' },
  ])
  const dir = await workspace()
  const file = join(dir, 'toy.zip')
  await writeFile(file, archive)
  const result = await precheck(file)
  assert.equal(result.kind, 'zip')
  assert.equal(result.ok, false)
  assert.match(errors(result).map(finding => finding.message).join('\n'), /over the 1 MB limit/)
})

test('a ZIP alias cannot hide an error in the exact entry or inflate its size', async () => {
  const file = join(await workspace(), 'toy.zip')
  const broken = GOOD_INDEX.replace('ok', '<img src="missing.png">')
  await writeFile(file, buildZip([
    { name: './index.html', data: GOOD_INDEX },
    { name: 'index.html', data: broken },
    { name: './index.html', data: 'x'.repeat(1024 * 1024 + 1) },
  ]))
  const result = await precheck(file)
  assert.equal(result.ok, false)
  assert.equal(result.errors, 1)
  assert.match(errors(result)[0].message, /missing\.png/)
})

test('treats a single HTML file as the package root index.html', async () => {
  const dir = await workspace()
  const file = join(dir, 'game.html')
  await writeFile(file, '<html><head><title>x</title></head><body><img src="./nope.png"></body></html>')
  const result = await precheck(file)
  assert.equal(result.kind, 'html')
  // A single HTML upload has no sibling assets, so a relative reference is
  // reported exactly like it would be inside a zip with the same entries.
  assert.equal(result.ok, false)
})

test('warns on a framework source root and on assets without content hashes', async () => {
  const root = await packageWith({
    'index.html': GOOD_INDEX,
    'package.json': '{}',
    'src/main.js': '1',
    'app.js': '1',
    'style.css': '2',
  })
  const result = await precheck(root)
  assert.equal(result.ok, true)
  const messages = warnings(result).map(finding => finding.message).join('\n')
  assert.match(messages, /framework source root/)
  assert.match(messages, /content hash/)
})

async function cacheWarning(target) {
  const result = await precheck(target)
  assert.equal(result.ok, true, JSON.stringify(result.findings))
  assert.equal(result.findings.length, 1)
  assert.equal(result.findings[0].severity, 'WARN')
  assert.match(result.findings[0].message, /content hash/)
  return result.findings[0].message
}

test('one hashed asset does not hide unfingerprinted public/classic assets', async () => {
  const root = await packageWith({
    'index.html': GOOD_INDEX,
    'assets/index-Ct-l33m_.js': '1',
    'game.js': '2',
    'assets/logo-a1b2c3.png': '3',
  })
  const message = await cacheWarning(root)
  assert.match(message, /1 non-HTML resource/)
  assert.match(message, /game\.js/)
  assert.doesNotMatch(message, /index-Ct-l33m_|logo-a1b2c3/)
  assert.match(message, /local/i)
})

test('a version query does not change the filename of a single classic script', async () => {
  const root = await packageWith({
    'index.html': GOOD_INDEX.replace('ok', '<script src="game.js?v=20261228"></script>'),
    'game.js': '1',
  })
  const message = await cacheWarning(root)
  assert.match(message, /game\.js/)
  assert.match(message, /\?v=/)
})

test('warns about a large image even when there are no scripts or styles', async () => {
  const root = await packageWith({
    'index.html': GOOD_INDEX.replace('ok', '<img src="hero.png">'),
    'hero.png': Buffer.alloc(1024 * 1024),
  })
  assert.match(await cacheWarning(root), /hero\.png \(1\.0 MiB\)/)
})

test('unfingerprinted assets each trigger a cache warning', async () => {
  for (const name of fingerprints.unfingerprinted) {
    const root = await packageWith({ 'index.html': GOOD_INDEX, [name]: 'x' })
    assert.ok((await cacheWarning(root)).includes(name), name)
  }
})

test('auxiliary files count but follow regular assets in ZIP examples', async () => {
  const archive = buildZip([
    { name: 'index.html', data: GOOD_INDEX.replace('ok', '<a href="robots.txt">file</a>') },
    { name: 'config.json', data: '{}' },
    ...['docs/ReadMe.MD', 'LICENSE', 'robots.txt', 'build-info.json'].map(name => ({ name, data: 'data' })),
  ])
  const file = join(await workspace(), 'toy.zip')
  await writeFile(file, archive)
  const message = await cacheWarning(file)
  assert.match(message, /5 non-HTML resources \(18 B total\), including config\.json \(2 B\)/)
  assert.match(message, /robots\.txt/)
})

test('a missing auxiliary file reference still blocks uploads', async () => {
  const missing = await packageWith({ 'index.html': GOOD_INDEX.replace('ok', '<a href="robots.txt">file</a>') })
  const broken = await precheck(missing)
  assert.equal(broken.ok, false)
  assert.match(errors(broken)[0].message, /robots\.txt/)
})

test('large source maps count but do not displace scripts in cache warning examples', async () => {
  const root = await packageWith({
    'index.html': GOOD_INDEX,
    'game.js': '1',
    ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`chunk-${i}.js.map`, Buffer.alloc(1048576)])),
  })
  const message = await cacheWarning(root)
  assert.match(message, /6 non-HTML resources \(5\.0 MiB total\), including game\.js \(1 B\)/)
  assert.equal(message.match(/\.js\.map/g)?.length, 4)
  assert.match(message, /and 1 more/)
})

test('summarizes sizes, fills five slots and puts minified files last', async () => {
  const root = await packageWith({
    'index.html': GOOD_INDEX,
    'vendor.min.js': ' '.repeat(2 * 1024 * 1024),
    'intro.mp4': Buffer.alloc(1024 * 1024),
    'app.mjs': '1',
    'hero.png': Buffer.alloc(24),
    'data-20261228.json': '{}',
    'sound.ogg': 'abc',
  })
  const message = await cacheWarning(root)
  assert.match(message, /6 non-HTML resources/)
  assert.match(message, /3\.0 MiB/)
  assert.match(message, /1 more/)
  assert.doesNotMatch(message, /vendor\.min\.js/)
  assert.match(message, /intro\.mp4.*app\.mjs.*hero\.png.*sound\.ogg.*data-20261228\.json/)
})

test('counts a ZIP resource once using the exact member over an alias', async () => {
  const archive = buildZip([
    { name: 'index.html', data: GOOD_INDEX },
    { name: 'game.js', data: ' '.repeat(4096) },
    { name: './game.js', data: ' '.repeat(16384) },
  ])
  const file = join(await workspace(), 'toy.zip')
  await writeFile(file, archive)
  const message = await cacheWarning(file)
  assert.match(message, /1 non-HTML resource/)
  assert.equal(message.match(/game\.js/g)?.length, 1)
  assert.match(message, /4\.0 KiB/)
  assert.doesNotMatch(message, /16\.0 KiB/)
})

test('accepts mixed-case build hashes and hex fingerprints with or without a prefix', async () => {
  const root = await packageWith({
    'index.html': GOOD_INDEX,
    'help.HTM': GOOD_INDEX,
    ...Object.fromEntries(fingerprints.fingerprinted.map(name => [name, 'x'])),
  })
  const result = await precheck(root)
  assert.equal(result.ok, true)
  assert.deepEqual(result.findings, [])
})

test('warns about polling cloud-storage calls without blocking', async () => {
  const root = await packageWith({
    'index.html': GOOD_INDEX,
    'app.js': 'setInterval(() => toy.setCloudStorage({ a: 1 }), 1000)',
  })
  const result = await precheck(root)
  assert.equal(result.ok, true)
  assert.ok(warnings(result).some(finding => finding.message.includes('setCloudStorage')))
})

test('reports a missing path instead of throwing', async () => {
  const result = await precheck('/tmp/definitely-missing-toy-package-xyz')
  assert.equal(result.ok, false)
  assert.equal(result.kind, 'dir')
  assert.match(errors(result)[0].message, /path does not exist/)
})

test('errors on a packaged image with a side at or over the CLI 10000px limit', async () => {
  const png = Buffer.alloc(33)
  png.write('89504e470d0a1a0a', 0, 'hex')
  png.writeUInt32BE(13, 8)
  png.write('IHDR', 12, 'ascii')
  png.writeUInt32BE(12000, 16)
  png.writeUInt32BE(400, 20)
  const root = await packageWith({ 'index.html': GOOD_INDEX, 'assets/huge.png': png })
  const result = await precheck(root)
  assert.equal(result.ok, false)
  assert.match(errors(result).map(finding => finding.message).join('\n'), /12000x400/)
})

test('warns when the icon content is not PNG/JPEG even with an image suffix', async () => {
  const root = await packageWith({
    'index.html': GOOD_INDEX,
    'icon.png': (() => {
      const gif = Buffer.alloc(10)
      gif.write('GIF89a', 0, 'ascii')
      gif.writeUInt16LE(32, 6)
      gif.writeUInt16LE(32, 8)
      return gif
    })(),
  })
  const result = await precheck(root, { icon: join(root, 'icon.png') })
  assert.equal(result.ok, true, JSON.stringify(result.findings))
  assert.match(warnings(result).map(finding => finding.message).join('\n'), /icon content is gif/)
})

test('warns about ZIP entries that escape the archive root', async () => {
  const archive = buildZip([
    { name: 'index.html', data: GOOD_INDEX },
    { name: '../evil.js', data: 'x' },
  ])
  const dir = await workspace()
  const file = join(dir, 'toy.zip')
  await writeFile(file, archive)
  const result = await precheck(file)
  assert.equal(result.ok, true, JSON.stringify(result.findings))
  assert.ok(warnings(result).some(finding => /escaping the archive root/.test(finding.message)))
})

test('does not block valid references: self/dir links, query-only hrefs, comments, data URIs', async () => {
  const root = await packageWith({
    'index.html': [
      '<html><head><title>x</title><base href="./"></head><body>',
      '<a href="./">home</a>',
      '<a href=".">self</a>',
      '<a href="?x=1">query</a>',
      '<a href="./sub/">dir</a>',
      '<!-- <script src="/assets/commented-out.js"></script> -->',
      '<img srcset="data:image/png;base64,AAAA 1x, ./real.png 2x">',
      '</body></html>',
    ].join(''),
    'sub/index.html': '<html><head><title>sub</title></head><body>ok</body></html>',
    'real.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x00, 0x10, 0, 0, 0x00, 0x10]),
  })
  const result = await precheck(root)
  assert.equal(result.ok, true, JSON.stringify(errors(result)))
})

test('does not block query-only, directory, <base>-relative or entity references', async () => {
  const root = await packageWith({
    'index.html': [
      '<html><head><title>x</title><base href="./sub/"></head><body>',
      '<a href="./?x=1">q</a>',
      '<a href="./sub/?q=1">dirq</a>',
      '<img srcset="./sub/b.png?w=1,2 1x">',
      '<img src="a&amp;b.png">',
      '<script src="app.js"></script>',
      '</body></html>',
    ].join(''),
    'sub/index.html': '<html><head><title>sub</title></head><body>ok</body></html>',
    'sub/a&b.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x00, 0x10, 0, 0, 0x00, 0x10]),
    'sub/app.js': 'console.log(1)',
  })
  const result = await precheck(root)
  assert.equal(result.ok, true, JSON.stringify(errors(result)))
})
