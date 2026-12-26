import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

// check:fingerprints runs under tsx because the guard imports a .ts module.
const tsx = import.meta.resolve('tsx')
const classic = '.next/server/app'
const adapter = '.next/server/route-cache/APP_PAGE'

function adapterRoot(module) {
  return join(adapter, module.repeat(64), '$')
}

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'build-outputs-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  return {
    write(file, content) {
      const path = join(cwd, file)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content)
    },
    check(guard, status, message) {
      const script = fileURLToPath(new URL(`./check-${guard}.mjs`, import.meta.url))
      const args = guard === 'pub-fingerprints' ? ['--import', tsx, script] : [script]
      const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8' })
      if (result.error) throw result.error
      const output = result.stdout + result.stderr
      assert.equal(result.status, status, output)
      assert.match(output, message)
    },
  }
}

for (const [layout, home, pubs] of [
  ['classic', classic, classic],
  ['adapter', adapterRoot('a'), adapterRoot('b')],
]) {
  test(`both guards find ${layout} output and fingerprints ignore non-pub HTML`, (t) => {
    const { write, check } = fixture(t)
    write(join(home, 'index.html'), '<h1>Home</h1>')
    write(join(home, 'index.rsc'), 'homepage payload')
    write(join(pubs, 'fremantle.html'), '<h1>Fremantle</h1>')
    for (let page = 0; page < 25; page++) {
      const sections = '<section></section>'.repeat(page % 6)
      write(join(pubs, 'fremantle', `pub-${page}.html`),
        '<h1>Fixture Pub</h1><script type="application/ld+json">{"@type":"BarOrPub"}</script>' + sections)
    }
    check('pub-fingerprints', 0, /25 pub pages → 6 distinct shells[\s\S]*\[fingerprint-guard\] PASS/)
    check('homepage-payload', 0, /PASS: .*index\.html[\s\S]*PASS: .*index\.rsc/)
  })

  test(`homepage guard rejects over-budget ${layout} output`, (t) => {
    const { write, check } = fixture(t)
    write(join(home, 'index.html'), Buffer.alloc(500_001))
    write(join(home, 'index.rsc'), 'homepage payload')
    check('homepage-payload', 1, /index\.html is 500001 bytes; budget is 500000/)

    write(join(home, 'index.html'), '<h1>Home</h1>')
    write(join(home, 'index.rsc'), Buffer.alloc(425_001))
    check('homepage-payload', 1, /index\.rsc is 425001 bytes; budget is 425000/)
  })
}

test('both guards reject HTML in both layouts', (t) => {
  const { write, check } = fixture(t)
  write(join(classic, 'index.html'), '')
  write(join(adapterRoot('a'), 'index.html'), '')
  check('pub-fingerprints', 1, /output found in both/)
  check('homepage-payload', 1, /output found in both/)
})

for (const [complete, stray] of [
  [classic, adapterRoot('a')],
  [adapterRoot('a'), classic],
]) {
  test(`both guards reject a stray RSC payload in ${stray === classic ? 'classic' : 'adapter'} output`, (t) => {
    const { write, check } = fixture(t)
    write(join(complete, 'index.html'), '<h1>Home</h1>')
    write(join(complete, 'index.rsc'), 'homepage payload')
    write(join(stray, 'index.rsc'), Buffer.alloc(425_001))
    check('pub-fingerprints', 1, /output found in both/)
    check('homepage-payload', 1, /output found in both/)
  })
}

test('both guards reject missing build output', (t) => {
  const { check } = fixture(t)
  check('pub-fingerprints', 1, /only 0 pub page\(s\) prerendered/)
  check('homepage-payload', 1, /homepage index\.html; found 0/)
})

test('homepage guard rejects a missing RSC payload', (t) => {
  const { write, check } = fixture(t)
  write(join(adapterRoot('a'), 'index.html'), '')
  check('homepage-payload', 1, /homepage index\.rsc; found 0/)
})

test('homepage guard rejects duplicated adapter homepage files', (t) => {
  const { write, check } = fixture(t)
  write(join(adapterRoot('a'), 'index.html'), '')
  write(join(adapterRoot('b'), 'index.rsc'), '')
  write(join(adapterRoot('a'), 'index.rsc'), '')
  check('homepage-payload', 1, /homepage index\.rsc; found 2/)

  write(join(adapterRoot('b'), 'index.html'), '')
  check('homepage-payload', 1, /homepage index\.html; found 2/)
})

test('homepage guard rejects homepage files split across adapter directories', (t) => {
  const { write, check } = fixture(t)
  write(join(adapterRoot('a'), 'index.html'), '')
  write(join(adapterRoot('b'), 'index.rsc'), '')
  check('homepage-payload', 1, /different directories/)
})
