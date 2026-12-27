// The benchmark harness is out of the plugin: no tracked file sits under bench/, no file bench/ held ships under another
// path, CI no longer runs it, and every doc link into it is pinned to the commit that keeps it.
// Run: node --test tests/step02-bench-out.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
// The last commit with bench/ in it; its blob IDs are in the fixture (IDs only), since a shallow CI clone cannot look them up.
const HARNESS_COMMIT = '495874dbe1999e1d786e4850f66a5aad5241729a'
const REPO_URL = 'https://github.com/afel6/section-team'
const RETIRED_BLOB_COUNT = 532

const read = path => readFileSync(join(ROOT, path), 'utf8')
// One "<mode> <blob> <stage>\t<path>" entry per tracked file.
const tracked = () => execFileSync('git', ['ls-files', '-s', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)
const pathOf = entry => entry.slice(entry.indexOf('\t') + 1)
const blobOf = entry => entry.split(' ')[1]

test('no tracked file is under bench/, and the checkout has no bench/ folder', () => {
  assert.deepEqual(tracked().map(pathOf).filter(path => path.startsWith('bench/')), [])
  assert.ok(!existsSync(join(ROOT, 'bench')), 'bench/ is still in the checkout')
})

test('no tracked file has the content of a file bench/ held, so none ships under another path', () => {
  const retired = new Set(read('tests/fixtures/retired-bench-blobs.txt').split(/\r?\n/).filter(Boolean))
  assert.equal(retired.size, RETIRED_BLOB_COUNT, 'the fixture holds every retired blob ID')
  assert.deepEqual([...retired].filter(id => !/^[0-9a-f]{40}$/.test(id)), [], 'the fixture holds blob IDs only')
  assert.deepEqual(tracked().filter(entry => retired.has(blobOf(entry))).map(pathOf), [])
})

test('CI, the pull request template and package.json name no bench/ path', () => {
  const workflows = readdirSync(join(ROOT, '.github/workflows')).map(name => `.github/workflows/${name}`)
  for (const path of [...workflows, '.github/PULL_REQUEST_TEMPLATE.md', 'package.json']) assert.ok(!read(path).includes('bench/'), path)
})

test('every doc link into bench/ is pinned to the harness commit by its full SHA, tree for a folder and blob for a file', () => {
  const docs = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md', ...readdirSync(join(ROOT, 'docs')).filter(name => name.endsWith('.md')).map(name => `docs/${name}`)]
  const pinnedAs = target => ['tree', 'blob'].find(kind => {
    const root = `${REPO_URL}/${kind}/${HARNESS_COMMIT}/bench`
    return target === root || target.startsWith(`${root}/`)
  })
  const bad = []
  for (const doc of docs) {
    for (const [, link] of read(doc).matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = link.split('#')[0]
      if (!/(^|\/)bench(\/|$)/.test(target)) continue
      const kind = pinnedAs(target)
      const isFile = /\.[^/]+$/.test(target)
      if (kind !== (isFile ? 'blob' : 'tree')) bad.push(`${doc}: ${link}`)
    }
  }
  assert.deepEqual(bad, [])
})
