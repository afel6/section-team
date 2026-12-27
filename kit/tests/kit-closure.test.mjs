import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { KIT } from './helpers.mjs'

const REPO = dirname(KIT)
// The section-team files the kit runs on, copied under kit/ at the same relative path: its whole import closure, the packet script
// its citations name, the reviewer agent both arms call and the licence.
const COPIES = Object.freeze([
  'hooks/lib/citation.mjs', 'hooks/lib/deadline.mjs', 'hooks/lib/digest.mjs', 'hooks/lib/grade.mjs', 'hooks/lib/head-context.mjs', 'hooks/lib/mode.mjs',
  'hooks/lib/packet.mjs', 'hooks/lib/paths.mjs', 'hooks/lib/project-settings.mjs', 'hooks/lib/report.mjs', 'hooks/lib/transcript.mjs', 'scripts/packet.mjs',
  'agents/reviewer.md', 'LICENSE',
])
const KIT_OWN = ['hooks/review-receipt.mjs', 'hooks/stop-gate.mjs', 'lib/coverage.mjs', 'lib/judge.mjs', 'lib/store.mjs', 'scripts/run.mjs']
const IMPORT = /^\s*(?:import|export)\s[^'"]*?\sfrom\s+['"]([^'"]+)['"]|^\s*import\s+['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm
const lf = file => readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
const posix = path => path.split(sep).join('/')

function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => (entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)]))
}

// The module paths a file imports, as written.
const importsOf = file => [...lf(file).matchAll(IMPORT)].map(m => m[1] ?? m[2] ?? m[3])
const isBuiltin = spec => spec.startsWith('node:') || builtinModules.includes(spec)

// wrong implementation: the copies edited by hand, or left behind when the original changes
test('each kit copy equals its section-team original, line endings aside', () => {
  for (const path of COPIES) assert.equal(lf(join(KIT, path)), lf(join(REPO, path)), path)
})

// wrong implementation: a kit module importing ../../hooks/lib/… of the section-team checkout, which a kit installed alone does not have
test('no file under kit/ imports a path outside kit/, and every import there is a file of the kit or a Node built-in', () => {
  const modules = filesUnder(KIT).filter(file => file.endsWith('.mjs'))
  assert.ok(modules.length > COPIES.length)
  for (const file of modules) {
    for (const spec of importsOf(file)) {
      if (isBuiltin(spec)) continue
      assert.ok(spec.startsWith('.'), `${posix(relative(KIT, file))} imports the package ${spec}`)
      const target = resolve(dirname(file), spec)
      assert.ok(!posix(relative(KIT, target)).startsWith('..'), `${posix(relative(KIT, file))} imports ${spec}, outside kit/`)
      assert.ok(filesUnder(dirname(target)).includes(target), `${posix(relative(KIT, file))} imports ${spec}, which is not there`)
    }
  }
})

// wrong implementation: the copy list kept by hand, so a copy nothing imports stays, or an import of a module never copied goes unseen
test("the import closure of the kit's own modules and the packet script is exactly its own files and the copied modules", () => {
  const reached = new Set()
  const visit = file => {
    const path = posix(relative(KIT, file))
    if (reached.has(path)) return
    reached.add(path)
    for (const spec of importsOf(file).filter(s => !isBuiltin(s))) visit(resolve(dirname(file), spec))
  }
  for (const path of [...KIT_OWN, 'scripts/packet.mjs']) visit(join(KIT, path))
  assert.deepEqual([...reached].sort(), [...KIT_OWN, ...COPIES.filter(path => path.endsWith('.mjs'))].sort())
})

// wrong implementation: a PostToolUse Agent hook for the receipt, whose -p tool_response is only the async launch
test('the plugin manifest names the kit at 0.0.0, and its hooks are SubagentStop (the receipt) and Stop (the gate) only, as commands with timeout 10', () => {
  const manifests = filesUnder(KIT).filter(file => file.endsWith('.json') && !file.includes(`${sep}tests${sep}`))
  assert.deepEqual(manifests.map(file => posix(relative(KIT, file))).sort(), ['.claude-plugin/plugin.json', 'hooks/hooks.json'])
  for (const file of manifests) assert.doesNotThrow(() => JSON.parse(readFileSync(file, 'utf8')), file)
  const plugin = JSON.parse(readFileSync(join(KIT, '.claude-plugin', 'plugin.json'), 'utf8'))
  assert.deepEqual([plugin.name, plugin.version], ['kit', '0.0.0'])
  const { hooks } = JSON.parse(readFileSync(join(KIT, 'hooks', 'hooks.json'), 'utf8'))
  assert.deepEqual(Object.keys(hooks).sort(), ['Stop', 'SubagentStop'])
  const entry = event => hooks[event].flatMap(group => group.hooks)
  assert.deepEqual(entry('SubagentStop'), [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/review-receipt.mjs"', timeout: 10 }])
  assert.deepEqual(entry('Stop'), [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/stop-gate.mjs"', timeout: 10 }])
})

// wrong implementation: kit/tests left out of npm test, so an edit to a copied original (grade.mjs, packet.mjs, ...) does not fail the repository's own run
test("npm test runs the kit's tests too, so a copy that drifts from its original fails it", () => {
  const { scripts } = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'))
  assert.match(scripts.test, /(?:^|\s)kit\/tests\/\*\.test\.mjs(?:\s|$)/)
})
