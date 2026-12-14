// Every relative link and in-file anchor in the top-level docs and docs/*.md resolves: the file exists and the heading exists
// under GitHub's slug rules. Run: node --test tests/docs-links.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const FILES = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md', ...readdirSync(resolve(ROOT, 'docs')).filter(f => f.endsWith('.md')).map(f => `docs/${f}`)]

const read = path => readFileSync(resolve(ROOT, path), 'utf8').replaceAll('\r\n', '\n')
const withoutFences = text => text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, '')

// GitHub's heading id: markup stripped, lower-cased, punctuation dropped, spaces to hyphens; repeats get -1, -2.
export function slugs(text) {
  const seen = new Map()
  const out = new Set()
  for (const line of withoutFences(text).split('\n')) {
    const m = /^ {0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)
    if (!m) continue
    const base = m[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*_~]/g, '').toLowerCase().replace(/[^\p{L}\p{N}\- ]/gu, '').replaceAll(' ', '-')
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    out.add(n === 0 ? base : `${base}-${n}`)
  }
  return out
}

export function linksOf(text) {
  const body = withoutFences(text).replace(/`[^`\n]*`/g, '')
  return [...body.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map(m => m[1])
}

test('the slug rules match GitHub on the shapes these docs use', () => {
  const s = slugs('# A\n## Reports, notes and long messages\n## `/team` mode (1)\n## A\n```\n## not a heading\n```\n')
  assert.deepEqual([...s], ['a', 'reports-notes-and-long-messages', 'team-mode-1', 'a-1'])
})

for (const file of FILES) {
  test(`${file}: every relative link and anchor resolves`, () => {
    const bad = []
    for (const link of linksOf(read(file))) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue
      const [target, anchor] = link.split('#')
      const path = target === '' ? resolve(ROOT, file) : resolve(dirname(resolve(ROOT, file)), decodeURIComponent(target))
      if (!existsSync(path)) { bad.push(`${link}: no such file`); continue }
      if (anchor && statSync(path).isFile() && path.endsWith('.md') && !slugs(readFileSync(path, 'utf8').replaceAll('\r\n', '\n')).has(anchor)) bad.push(`${link}: no such heading`)
    }
    assert.deepEqual(bad, [])
  })
}
