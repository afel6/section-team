import { test } from 'node:test'
import assert from 'node:assert/strict'
import { globToRegExp } from '../hooks/lib/glob.mjs'

// Lease globs of the plan file v0 (hooks/lib/glob.mjs), with the kinds of lease cell in fixtures/plan-example.md.
const matches = (glob, path, platform = 'linux') => globToRegExp(glob, platform).test(path)

// wrong implementation: the lease cell split on every comma, so {orders,billing} becomes two broken globs
test('brace globs expand', () => {
  const glob = 'server/shop/{orders,billing,main}.py'
  assert.equal(matches(glob, 'server/shop/orders.py'), true)
  assert.equal(matches(glob, 'server/shop/billing.py'), true)
  assert.equal(matches(glob, 'server/shop/ordersx.py'), false)
  assert.equal(matches(glob, 'server/shop/{orders,billing,main}.py'), false)
  assert.equal(matches('server/shop/{search,assistant}/**', 'server/shop/assistant/run.py'), true)
})

// wrong implementation: * translated to .*, or ** to [^/]*
test('* stays in one segment, ** crosses', () => {
  const tests = 'server/tests/test_{orders,auth}*.py'
  assert.equal(matches(tests, 'server/tests/test_orders_seed.py'), true)
  assert.equal(matches(tests, 'server/tests/test_orders/x.py'), false) // the * would have to cross a /
  assert.equal(matches('src/ui/**', 'src/ui/a/b.tsx'), true)
  assert.equal(matches('src/ui/**', 'src/uix/a.tsx'), false)
  assert.equal(matches('**/x.ts', 'x.ts'), true)
  assert.equal(matches('**/x.ts', 'a/b/x.ts'), true)
  assert.equal(matches('a/**/b.ts', 'a/b.ts'), true)
  assert.equal(matches('a/**/b.ts', 'a/x/y/b.ts'), true)
  assert.equal(matches('src/?.ts', 'src/a.ts'), true)
  assert.equal(matches('src/?.ts', 'src/ab.ts'), false)
  assert.equal(matches('src/?.ts', 'src//.ts'), false)
})

// wrong implementation: an exact string match, or a folder that also matches a longer sibling name
test('trailing slash lease is a folder', () => {
  assert.equal(matches('server/migrations/versions/', 'server/migrations/versions/0001_x.py'), true)
  assert.equal(matches('server/migrations/versions/', 'server/migrations/versions/a/b.py'), true)
  assert.equal(matches('server/migrations/versions/', 'server/migrations/versionsx/0001_x.py'), false)
  assert.equal(matches('server/migrations/versions/', 'server/migrations/versions'), false)
})

// wrong implementation: a dot or a bracket passed into the expression as it is, or braces that do not pair read as a group
test('every other character is matched as itself', () => {
  assert.equal(matches('index.html', 'indexxhtml'), false)
  assert.equal(matches('src/[id].ts', 'src/[id].ts'), true)
  assert.equal(matches('src/[id].ts', 'src/i.ts'), false)
  assert.equal(matches('a(b)+c$.md', 'a(b)+c$.md'), true)
  assert.equal(matches('src/{a,b.ts', 'src/{a,b.ts'), true)
  assert.equal(matches('src/a}.ts', 'src/a}.ts'), true)
})

// wrong implementation: a case-sensitive compare on Windows, or letter case ignored elsewhere
test('win32 case', () => {
  assert.equal(matches('src/ui/**', 'Src/UI/x.tsx', 'win32'), true)
  assert.equal(matches('src/ui/**', 'Src/UI/x.tsx', 'linux'), false)
  assert.equal(globToRegExp('src/ui/**').flags, process.platform === 'win32' ? 'i' : '')
})

// wrong implementation: **/ read as "no folder at all" at the start of the lease and after a / alone, or after every { and , (src/ab)
test('**/ that starts a part of braces also matches no folder', () => {
  for (const path of ['a.ts', 'b.ts', 'x/y/b.ts']) assert.equal(matches('{a.ts,**/b.ts}', path), true, path)
  assert.equal(matches('{a.ts,**/b.ts}', 'x/a.ts'), false)
  assert.equal(matches('{**/b.ts,a.ts}', 'b.ts'), true)
  for (const path of ['src/api/x.ts', 'src/gen/x.ts', 'src/a/b/gen/x.ts']) assert.equal(matches('src/{api,**/gen}/x.ts', path), true, path)
  assert.equal(matches('{a.ts,{c.ts,**/b.ts}}', 'b.ts'), true)
  assert.equal(matches('src/a{**/b,c}', 'src/ab'), false) // the braces are in the middle of a name, so ** needs its folder
  assert.equal(matches('src/a{**/b,c}', 'src/a/b'), true)
})

// wrong implementation: ./ kept, so the lease matches nothing git lists; or every ./ taken out, also the end of a name (a./b)
test('a ./ that starts the lease or a part of its braces is dropped', () => {
  assert.equal(matches('./src/a.ts', 'src/a.ts'), true)
  assert.equal(matches('./src/ui/**', 'src/ui/a/b.ts'), true)
  assert.equal(matches('./**/b.ts', 'b.ts'), true)
  for (const path of ['a.ts', 'b.ts']) assert.equal(matches('{./a.ts,b.ts}', path), true, path)
  assert.equal(matches('{b.ts,./a.ts}', 'a.ts'), true)
  for (const path of ['a.ts', 'src/ui/b.ts']) assert.equal(matches('./', path), true, path)
  assert.equal(matches('a./b.ts', 'a./b.ts'), true)
  assert.equal(matches('a{./b,c}', 'ab'), false)
})

// wrong implementation: a \ in a lease always a plain character, or always a separator
test('on Windows a backslash separates folders; elsewhere it is a character of the name', () => {
  for (const glob of ['src\\ui\\**', 'src\\ui\\', '.\\src\\ui\\*\\b.ts']) assert.equal(matches(glob, 'src/ui/a/b.ts', 'win32'), true, glob)
  assert.equal(matches('src\\ui\\', 'src/ui', 'win32'), false)
  assert.equal(matches('src\\ui\\**', 'src/ui/a.ts', 'linux'), false)
  assert.equal(matches('src\\a.ts', 'src\\a.ts', 'linux'), true)
})

// wrong implementation: a folder named without its / matches no file in it, or matches a longer sibling name
test('a lease whose last part has no * or ? names a file or a folder with everything in it', () => {
  for (const path of ['src/ui', 'src/ui/a.ts', 'src/ui/a/b.ts']) assert.equal(matches('src/ui', path), true, path)
  for (const path of ['src/uix/a.ts', 'src/ui.ts', 'x/src/ui/a.ts']) assert.equal(matches('src/ui', path), false, path)
  assert.equal(matches('packages/*/src', 'packages/a/src/x/y.ts'), true)
  assert.equal(matches('src/*', 'src/a/b.ts'), false)
  assert.equal(matches('src/?', 'src/a/b.ts'), false)
})

// wrong implementation: the part after the last / judged alone, so {src/*,src/a} grows to every folder in src
test('with braces, a lease names folders only when it has no * or ? at all', () => {
  for (const path of ['src/a/x.ts', 'src/b/c/x.ts', 'src/a']) assert.equal(matches('src/{a,b}', path), true, path)
  assert.equal(matches('{src/*,src/a}', 'src/a/b.ts'), false)
  assert.equal(matches('{src/*,src/a}', 'src/a'), true)
  assert.equal(matches('src/{a*,b}', 'src/b/x.ts'), false)
  assert.equal(matches('src/*/{a', 'src/x/{a/b.ts'), true) // braces that do not pair are plain characters
})
