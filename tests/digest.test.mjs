import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs, {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { canonicalJson, jobId, parseDigest, parseId, qualify, rawDigest, recordDigest, recordId, treeId, verifyRecord } from '../hooks/lib/digest.mjs'
import * as baseline from '../harness/baseline/record.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const DIGEST = join(ROOT, 'hooks', 'lib', 'digest.mjs')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

// A temp folder for one test, removed when it ends.
const withTemp = fn => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'st-digest-test-')))
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// One environment variable set for the length of fn, then put back as it was.
const withEnv = (name, value, fn) => {
  const old = process.env[name]
  process.env[name] = value
  try {
    return fn()
  } finally {
    if (old === undefined) delete process.env[name]
    else process.env[name] = old
  }
}

const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=digest', '-c', 'user.email=digest@local', ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
const newRepo = (root, name = 'repo') => {
  const dir = join(root, name)
  mkdirSync(dir)
  git(dir, 'init', '-q')
  git(dir, 'config', 'core.safecrlf', 'false') // a system safecrlf=true would refuse the LF files these tests add
  return dir
}
const write = (dir, rel, text) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true })
  writeFileSync(join(dir, rel), text)
}
const commitAll = dir => {
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'commit')
}
const headTree = dir => `git-tree:${git(dir, 'rev-parse', 'HEAD^{tree}')}`
const emptyTree = dir => `git-tree:${execFileSync('git', ['-C', dir, 'mktree'], { input: '', encoding: 'utf8' }).trim()}`

test('T3-1 object keys sort by UTF-16 code units (RFC 8785 section 3.2.3)', () => {
  // The RFC's own sample, kept as JSON escapes so no editor can normalise the Hebrew key U+FB33.
  const input = JSON.parse(String.raw`{"\u20ac":"Euro Sign","\r":"Carriage Return","\ufb33":"Hebrew Letter Dalet With Dagesh","1":"One","\ud83d\ude00":"Emoji: Grinning Face","\u0080":"Control","\u00f6":"Latin Small Letter O With Diaeresis"}`)
  const out = canonicalJson(input)
  const order = [...out.matchAll(/":"([^"]+)"/g)].map(m => m[1])
  assert.deepEqual(order, ['Carriage Return', 'One', 'Control', 'Latin Small Letter O With Diaeresis', 'Euro Sign', 'Emoji: Grinning Face', 'Hebrew Letter Dalet With Dagesh'])
  assert.equal(out, '{"\\r":"Carriage Return","1":"One","\u0080":"Control","\u00f6":"Latin Small Letter O With Diaeresis","\u20ac":"Euro Sign","\ud83d\ude00":"Emoji: Grinning Face","\ufb33":"Hebrew Letter Dalet With Dagesh"}')
})

// RFC 8785 appendix B: IEEE 754 bits and the JCS text for them.
const RFC_NUMBERS = [
  ['0000000000000000', '0'], ['8000000000000000', '0'], ['0000000000000001', '5e-324'], ['8000000000000001', '-5e-324'],
  ['7fefffffffffffff', '1.7976931348623157e+308'], ['ffefffffffffffff', '-1.7976931348623157e+308'],
  ['4340000000000000', '9007199254740992'], ['c340000000000000', '-9007199254740992'], ['4430000000000000', '295147905179352830000'],
  ['44b52d02c7e14af5', '9.999999999999997e+22'], ['44b52d02c7e14af6', '1e+23'], ['44b52d02c7e14af7', '1.0000000000000001e+23'],
  ['444b1ae4d6e2ef4e', '999999999999999700000'], ['444b1ae4d6e2ef4f', '999999999999999900000'], ['444b1ae4d6e2ef50', '1e+21'],
  ['3eb0c6f7a0b5ed8c', '9.999999999999997e-7'], ['3eb0c6f7a0b5ed8d', '0.000001'],
  ['41b3de4355555553', '333333333.3333332'], ['41b3de4355555554', '333333333.33333325'], ['41b3de4355555555', '333333333.3333333'],
  ['41b3de4355555556', '333333333.3333334'], ['41b3de4355555557', '333333333.33333343'],
  ['becbf647612f3696', '-0.0000033333333333333333'], ['43143ff3c1cb0959', '1424953923781206.2'],
]
const fromBits = bits => Buffer.from(bits, 'hex').readDoubleBE(0)

test('T3-2 numbers take the ECMAScript form (RFC 8785 appendix B and the plan\'s vectors)', () => {
  for (const [bits, text] of RFC_NUMBERS) assert.equal(canonicalJson(fromBits(bits)), text, bits)
  for (const bits of ['7fffffffffffffff', '7ff0000000000000']) assert.throws(() => canonicalJson(fromBits(bits)), bits) // NaN, Infinity
  const vectors = [[1e30, '1e+30'], [4.50, '4.5'], [2e-3, '0.002'], [1e-7, '1e-7'], [-0, '0'], [333333333.33333329, '333333333.3333333'],
    [0.1 + 0.2, '0.30000000000000004'], [5e-324, '5e-324'], [1.7976931348623157e+308, '1.7976931348623157e+308']]
  for (const [value, text] of vectors) assert.equal(canonicalJson(value), text, text)
  assert.equal(canonicalJson({ n: [1e30, -0] }), '{"n":[1e+30,0]}')
})

test('T3-3 canonicalJson throws on every value JSON cannot carry', () => {
  const sparse = [1, , 2] // eslint-disable-line no-sparse-arrays
  const bad = {
    NaN: NaN, Infinity: Infinity, '-Infinity': -Infinity, undefined: undefined, 'undefined in an object': { a: undefined },
    'undefined in an array': [undefined], 'array hole': sparse, function: () => 1, BigInt: 1n, Symbol: Symbol('s'),
    'symbol key': { [Symbol('k')]: 1 }, Date: new Date(0), Map: new Map(), Set: new Set(), RegExp: /x/, 'class instance': new (class Thing {})(),
    'boxed string': new String('x'), 'lone surrogate': '\ud800', 'lone low surrogate in a key': { '\udc00': 1 }, 'nested NaN': { a: [{ b: NaN }] },
  }
  for (const [name, value] of Object.entries(bad)) assert.throws(() => canonicalJson(value), Error, name)
})

test('T3-4 strings keep JSON.stringify escapes, non-ASCII stays as it is, and nothing adds whitespace', () => {
  const out = canonicalJson({ b: [1, { a: '\u001f"\\\u00e9' }] })
  assert.equal(out, String.raw`{"b":[1,{"a":"\u001f\"\\E_ACUTE"}]}`.replace('E_ACUTE', '\u00e9'))
  assert.ok(!out.includes('\\u00e9'), 'no \\u escape for é')
  // RFC 8785 section 3.2.2 sample input and its canonical form (section 3.2.3).
  const rfcInput = String.raw`{"numbers": [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001], "string": "\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"\/", "literals": [null, true, false]}`
  const rfcOutput = String.raw`{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"EURO$\u000f\nA'B\"\\\\\"/"}`.replace('EURO', '\u20ac')
  assert.equal(canonicalJson(JSON.parse(rfcInput)), rfcOutput)
})

test('T3-5 keys sort at every depth, inside arrays too, and array order is kept', () => {
  assert.equal(canonicalJson({ z: { b: 1, a: [{ d: 1, c: 2 }] }, y: [3, 1, 2] }), '{"y":[3,1,2],"z":{"a":[{"c":2,"d":1}],"b":1}}')
  assert.equal(canonicalJson({ x: { b: 1, a: 2 } }), canonicalJson({ x: { a: 2, b: 1 } }))
  assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]))
  assert.equal(canonicalJson(Object.assign(Object.create(null), { b: null, a: true })), '{"a":true,"b":null}')
})

test('T3-6 recordDigest is jcs-sha256: and the lowercase sha256 of the UTF-8 canonical text, with no newline', () => {
  // sha256 of the 16 UTF-8 bytes {"a":1,"b":"é"} (é as C3 A9), computed with sha256sum outside Node.
  const pinned = 'jcs-sha256:09ad9fd2fb648cb2f62141215828ea00a62c299db05d20aa9ade2f527a301cc6'
  assert.equal(recordDigest({ b: '\u00e9', a: 1 }), pinned)
  assert.equal(recordDigest({ a: 1, b: '\u00e9' }), pinned)
  assert.equal(pinned, `jcs-sha256:${sha256(Buffer.from('{"a":1,"b":"\u00e9"}', 'utf8'))}`)
})

test('T3-7 recordId is the digest of the record without its id; verifyRecord fails once any field changes', () => {
  const fields = { v: 1, kind: 'receipt', job: 'J-20261220T144700Z-a1b2c3', exit: 0, at: '2026-12-20T14:47:00.123Z' }
  assert.equal(recordId({ ...fields, id: 'anything' }), recordDigest(fields))
  assert.equal(recordId(fields), recordDigest(fields))
  const record = { ...fields, id: recordId(fields) }
  assert.equal(verifyRecord(record), true)
  assert.equal(verifyRecord(JSON.parse(JSON.stringify(record))), true, 'survives a JSON round trip')
  for (const changed of [{ ...record, exit: 1 }, { ...record, extra: null }, { ...record, id: recordDigest(record) }, { ...fields, id: recordId(fields).toUpperCase() }]) {
    assert.equal(verifyRecord(changed), false, JSON.stringify(changed))
  }
  const { kind, ...withoutKind } = record
  assert.equal(verifyRecord(withoutKind), false, `dropping kind (${kind})`)
  assert.equal(verifyRecord(fields), false, 'no id')
  assert.equal(verifyRecord({ ...fields, id: 7 }), false, 'an id that is not a string')
  assert.throws(() => recordId(new Date(0)), 'a record is a plain object')
})

test('T3-8 rawDigest hashes the bytes as given', () => {
  assert.equal(rawDigest(Buffer.from('abc')), 'raw-sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  assert.notEqual(rawDigest(Buffer.from('a\r\nb\r\n')), rawDigest(Buffer.from('a\nb\n')), 'CRLF and LF differ')
  for (const bytes of [Buffer.from([0xff, 0xfe, 0x41]), Buffer.from([0xef, 0xbb, 0xbf, 0x41]), new Uint8Array([0xfe, 0xff])]) {
    assert.equal(rawDigest(bytes), `raw-sha256:${sha256(bytes)}`)
  }
  assert.notEqual(rawDigest(Buffer.from([0xff, 0x41])), rawDigest(Buffer.from([0xfe, 0x41])), 'bytes that are not UTF-8 stay apart')
  assert.notEqual(rawDigest(Buffer.from([0xef, 0xbb, 0xbf, 0x41])), rawDigest(Buffer.from([0x41])), 'a BOM is kept')
  assert.throws(() => rawDigest('abc'), 'a string is not bytes')
})

test('T3-9 treeId of a clean checkout is the tree git records for HEAD, from any folder in it', () => withTemp(root => {
  const dir = newRepo(root)
  for (const [rel, text] of [['foo.txt', 'a\n'], ['foo/bar.txt', 'b\n'], ['foo-bar.txt', 'c\n'], ['deep/x/y.txt', 'd\n'], ['b.txt', '']]) write(dir, rel, text)
  commitAll(dir)
  assert.match(treeId(dir), /^git-tree:[0-9a-f]{40}$/)
  assert.equal(treeId(dir), headTree(dir))
  assert.equal(treeId(dir, { from: 'index' }), headTree(dir))
  assert.equal(treeId(join(dir, 'foo')), headTree(dir))
}))

test('T3-10 treeId counts untracked, modified and deleted files and leaves ignored ones out', () => withTemp(root => {
  const dir = newRepo(root)
  write(dir, '.gitignore', 'ignored.log\n')
  write(dir, 'a.txt', 'a\n')
  write(dir, 'b.txt', 'b\n')
  commitAll(dir)
  const clean = treeId(dir)
  assert.equal(clean, headTree(dir))
  write(dir, 'new.txt', 'n\n')
  assert.notEqual(treeId(dir), clean, 'an untracked file')
  unlinkSync(join(dir, 'new.txt'))
  write(dir, 'ignored.log', 'x\n')
  assert.equal(treeId(dir), clean, 'an ignored file')
  write(dir, 'a.txt', 'changed\n')
  const modified = treeId(dir)
  assert.notEqual(modified, clean, 'a modified file')
  write(dir, 'a.txt', 'a\n')
  unlinkSync(join(dir, 'b.txt'))
  const deleted = treeId(dir)
  assert.notEqual(deleted, clean, 'a deleted file')
  assert.notEqual(deleted, modified)
}))

// wrong implementation: exclude ignored (every file hashed, so the tree moves with a folder the caller keeps out), or applied as a filter on
// the finished tree only, or dropping the other files with it
test('treeId with exclude leaves the excluded paths unread: an untracked one is not in the tree, a tracked one keeps its committed content', () => withTemp(root => {
  const dir = newRepo(root)
  const exclude = [':(exclude,icase,glob)**/.team/**']
  write(dir, 'a.txt', 'a\n')
  write(dir, '.team/kept.md', 'committed\n')
  commitAll(dir)
  const clean = treeId(dir, { exclude })
  assert.equal(clean, headTree(dir))
  write(dir, '.team/tmp/J/S1/packet/a.txt', 'a copy\n')
  write(dir, '.TEAM/tmp/x', 'any letter case\n')
  write(dir, '.team/kept.md', 'edited\n')
  assert.equal(treeId(dir, { exclude }), clean)
  assert.notEqual(treeId(dir), clean, 'without exclude these files are in the tree')
  write(dir, 'b.txt', 'b\n')
  const other = treeId(dir, { exclude })
  assert.notEqual(other, clean, 'a file outside the excluded paths still is')
  assert.equal(treeId(dir, { exclude, from: 'index' }), clean, 'the index is read as it is')
}))

test('T3-11 treeId leaves the index bytes and time, HEAD and every ref as they were', () => withTemp(root => {
  const dir = newRepo(root)
  write(dir, 'a.txt', 'a\n')
  commitAll(dir)
  git(dir, 'branch', 'side')
  git(dir, 'tag', 'v0')
  write(dir, 'a.txt', 'changed\n')
  write(dir, 'staged.txt', 's\n')
  git(dir, 'add', 'staged.txt')
  write(dir, 'untracked.txt', 'u\n')
  const snapshot = () => ({
    index: readFileSync(join(dir, '.git', 'index')),
    indexTime: statSync(join(dir, '.git', 'index'), { bigint: true }).mtimeNs,
    head: readFileSync(join(dir, '.git', 'HEAD'), 'utf8'),
    commit: git(dir, 'rev-parse', 'HEAD'),
    refs: git(dir, 'for-each-ref'),
  })
  const before = snapshot()
  treeId(dir)
  treeId(dir, { from: 'index' })
  const after = snapshot()
  assert.ok(after.index.equals(before.index), 'index bytes')
  assert.equal(after.indexTime, before.indexTime, 'index time')
  assert.equal(after.head, before.head)
  assert.equal(after.commit, before.commit)
  assert.equal(after.refs, before.refs)
}))

// { dir, edited }: a repository whose a.txt was added as 'one\n' and changed to 'two\n', the same size, at the start of one whole second a minute ago,
// with its index written part of a second (0 to 1) after that start; and the tree that holds the change. core.trustctime is off because Linux and macOS would
// else see the change by the file's ctime, which a test cannot set.
function editedInIndexSecond(root, part) {
  const dir = newRepo(root, `edited-${part}`)
  git(dir, 'config', 'core.trustctime', 'false')
  const second = Math.floor(Date.now() / 1000) - 60
  const put = text => {
    write(dir, 'a.txt', text)
    utimesSync(join(dir, 'a.txt'), second, second)
  }
  put('one\n')
  git(dir, 'add', 'a.txt')
  put('two\n')
  utimesSync(join(dir, '.git', 'index'), second, second + part)
  const fresh = newRepo(root, `fresh-${part}`)
  write(fresh, 'a.txt', 'two\n')
  commitAll(fresh)
  return { dir, edited: headTree(fresh) }
}

// wrong implementation: a copy of the index with a new time, as a file copy has on Linux and macOS, so git takes the entry for older than the index and does
// not read the file again; or one with the index's time rounded up to the next second, as a Date rounds .9996
test('treeId holds a change of the same size made in the whole second the index was written in', () => withTemp(root => {
  for (const part of [0, 0.9996]) {
    const { dir, edited } = editedInIndexSecond(root, part)
    assert.equal(treeId(dir), edited, `the index written ${part} s into that second`)
  }
}))

// wrong implementation: the time read after the copy, so the copy of the old index gets the time of the new one
test('treeId holds that change too when the index gets a newer time right after it was copied', t => withTemp(root => {
  const { dir, edited } = editedInIndexSecond(root, 0)
  const original = fs.copyFileSync // the named import follows the stub
  const copy = t.mock.method(fs, 'copyFileSync', (from, to) => {
    original(from, to)
    utimesSync(from, new Date(), new Date())
  })
  syncBuiltinESMExports()
  try {
    assert.equal(treeId(dir), edited)
    assert.equal(copy.mock.callCount(), 1)
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
}))

test('T3-12 with core.autocrlf=true, CRLF and LF copies of one text give one treeId while their raw bytes differ', () => withTemp(root => {
  const dir = newRepo(root)
  git(dir, 'config', 'core.autocrlf', 'true') // set here, so the result does not hang on this machine's system config
  write(dir, 'keep.txt', 'k\n')
  commitAll(dir)
  const lf = Buffer.from('one\ntwo\n')
  const crlf = Buffer.from('one\r\ntwo\r\n')
  writeFileSync(join(dir, 'text.txt'), lf)
  const fromLf = treeId(dir)
  writeFileSync(join(dir, 'text.txt'), crlf)
  const fromCrlf = treeId(dir)
  assert.equal(fromCrlf, fromLf)
  assert.notEqual(rawDigest(crlf), rawDigest(lf))
}))

test('T3-13 inherited GIT_DIR, Git_Dir, GIT_WORK_TREE and GIT_INDEX_FILE do not change the result', () => withTemp(root => {
  const dir = newRepo(root, 'repo')
  write(dir, 'a.txt', 'a\n')
  commitAll(dir)
  write(dir, 'b.txt', 'b\n')
  git(dir, 'add', 'b.txt')
  const other = newRepo(root, 'other')
  write(other, 'z.txt', 'z\n')
  commitAll(other)
  const expected = { worktree: treeId(dir), index: treeId(dir, { from: 'index' }) }
  assert.notEqual(expected.index, headTree(other))
  const inherited = [['GIT_DIR', join(other, '.git')], ['Git_Dir', join(other, '.git')], ['GIT_WORK_TREE', other], ['GIT_INDEX_FILE', join(other, '.git', 'index')]]
  for (const [name, value] of inherited) {
    withEnv(name, value, () => {
      assert.equal(treeId(dir), expected.worktree, `${name}, worktree`)
      assert.equal(treeId(dir, { from: 'index' }), expected.index, `${name}, index`)
    })
  }
}))

test('T3-14 from index gives the tree a commit of the staged changes records, in a throwaway copy of the repository', () => withTemp(root => {
  const dir = newRepo(root)
  write(dir, 'a.txt', 'a\n')
  write(dir, 'b.txt', 'b\n')
  commitAll(dir)
  write(dir, 'a.txt', 'staged\n')
  git(dir, 'add', 'a.txt')
  write(dir, 'b.txt', 'unstaged\n')
  write(dir, 'c.txt', 'untracked\n')
  const staged = treeId(dir, { from: 'index' })
  const copy = join(root, 'copy')
  cpSync(dir, copy, { recursive: true })
  git(copy, 'commit', '-q', '-m', 'staged')
  assert.equal(staged, headTree(copy))
  assert.notEqual(staged, treeId(dir), 'the worktree holds more')
  assert.notEqual(staged, headTree(dir), 'HEAD holds less')
}))

test('T3-15 treeId works in a linked worktree and in a repository with no commits', () => withTemp(root => {
  const dir = newRepo(root)
  write(dir, '.gitignore', 'kept.log\n')
  write(dir, 'a.txt', 'a\n')
  write(dir, 'kept.log', 'tracked though ignored\n')
  git(dir, 'add', '-A')
  git(dir, 'add', '-f', 'kept.log')
  git(dir, 'commit', '-q', '-m', 'commit')
  const linked = join(root, 'linked')
  git(dir, 'worktree', 'add', '-q', '-b', 'linked-branch', linked)
  assert.equal(treeId(linked), headTree(linked))
  assert.equal(treeId(linked, { from: 'index' }), headTree(linked))
  write(linked, 'new.txt', 'n\n')
  assert.notEqual(treeId(linked), headTree(linked))

  const unborn = newRepo(root, 'unborn')
  assert.equal(treeId(unborn), emptyTree(unborn))
  assert.equal(treeId(unborn, { from: 'index' }), emptyTree(unborn))
  write(unborn, 'x/y.txt', 'y\n')
  const same = newRepo(root, 'same')
  write(same, 'x/y.txt', 'y\n')
  commitAll(same)
  assert.equal(treeId(unborn), headTree(same))
}))

test('T3-16 treeId throws outside a repository, when git cannot be run, and for an unknown source', () => withTemp(root => {
  assert.throws(() => treeId(root))
  const dir = newRepo(root)
  write(dir, 'a.txt', 'a\n')
  commitAll(dir)
  assert.throws(() => treeId(dir, { from: 'head' }))
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PATH'))
  const probe = `import { treeId } from ${JSON.stringify(pathToFileURL(DIGEST).href)}
try { treeId(${JSON.stringify(dir)}); process.stdout.write('returned') } catch (err) { process.stdout.write('threw ' + (err.cause?.code ?? err.code)) }`
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8', env: { ...env, PATH: '' }, cwd: root })
  assert.equal(out, 'threw ENOENT')
}))

test('T3-17 job IDs are compact UTC with 6 hex; qualify and parseId are strict', () => {
  const at = new Date('2026-12-20T14:47:00.123Z')
  withEnv('TZ', 'Pacific/Kiritimati', () => assert.equal(jobId(at, [0xa1, 0xb2, 0xc3]), 'J-20261220T144700Z-a1b2c3')) // UTC+14 here
  assert.match(jobId(), /^J-\d{8}T\d{6}Z-[0-9a-f]{6}$/)
  assert.ok(!jobId().includes(':'))
  assert.throws(() => jobId(at, [0xa1, 0xb2]), 'two random bytes')
  const job = 'J-20261220T144700Z-a1b2c3'
  assert.equal(qualify(job, 'R1'), `${job}/R1`)
  assert.equal(qualify(job, 'S12'), `${job}/S12`)
  assert.deepEqual(parseId(`${job}/R3`), { job, local: 'R3' })
  assert.deepEqual(parseId(`${job}/S10`), { job, local: 'S10' })
  for (const local of ['R0', 'R03', 'r3', 'R-1', 'R', 'S1.5', 'X1', 'R1 ', 'R\uff11']) {
    assert.throws(() => qualify(job, local), local)
    assert.throws(() => parseId(`${job}/${local}`), local)
  }
  assert.throws(() => qualify(job, ['R1']), 'not a string')
  for (const bad of ['J-20261220T14:47:00Z-a1b2c3', 'J-20261220T144700Z-A1B2C3', 'J-20261220T144700Z-a1b2c', 'j-20261220T144700Z-a1b2c3', 'J-20261220T144700-a1b2c3']) {
    assert.throws(() => qualify(bad, 'R1'), bad)
    assert.throws(() => parseId(`${bad}/R1`), bad)
  }
  for (const bad of [`${job}/R3/x`, `${job}/R3\n`, ` ${job}/R3`, job, `${job}/`, `${job}\\R3`]) assert.throws(() => parseId(bad), JSON.stringify(bad))
})

test('T3-18 parseDigest is strict on tag, length and case', () => {
  const h64 = 'a'.repeat(64)
  const h40 = 'b'.repeat(40)
  assert.equal(parseDigest(`jcs-sha256:${h64}`, 'jcs-sha256'), h64)
  assert.equal(parseDigest(`raw-sha256:${h64}`, 'raw-sha256'), h64)
  assert.equal(parseDigest(`git-tree:${h40}`, 'git-tree'), h40)
  assert.equal(parseDigest(`git-tree:${h64}`, 'git-tree'), h64)
  const bad = [
    [`raw-sha256:${h64}`, 'jcs-sha256'], [`jcs-sha256:${h64}`, 'raw-sha256'], [`git-tree:${h64}`, 'jcs-sha256'], [`jcs-sha256:${h64}`, 'git-tree'],
    [`jcs-sha256:${h40}`, 'jcs-sha256'], [`raw-sha256:${h40}`, 'raw-sha256'], [`git-tree:${'c'.repeat(41)}`, 'git-tree'], [`git-tree:${'c'.repeat(63)}`, 'git-tree'],
    [`jcs-sha256:${'A'.repeat(64)}`, 'jcs-sha256'], [`jcs-sha256:${'g'.repeat(64)}`, 'jcs-sha256'], [`JCS-SHA256:${h64}`, 'jcs-sha256'],
    [h64, 'jcs-sha256'], [`jcs-sha256:${h64}\n`, 'jcs-sha256'], [` jcs-sha256:${h64}`, 'jcs-sha256'], [`jcs-sha256:${h64}a`, 'jcs-sha256'], [`jcs-sha256: ${h64}`, 'jcs-sha256'],
    [`jcs-sha256:${h64}`, 'sha256'], [`jcs-sha256:${h64}`, undefined], [null, 'jcs-sha256'],
  ]
  for (const [text, tag] of bad) assert.throws(() => parseDigest(text, tag), `${JSON.stringify(text)} as ${tag}`)
  assert.equal(parseDigest(recordDigest({ a: 1 }), 'jcs-sha256').length, 64)
  assert.equal(parseDigest(rawDigest(Buffer.from('x')), 'raw-sha256').length, 64)
})

test('T3-19 digest.mjs imports only node: modules and ./deadline.mjs (the shared git time), nothing from bench/', () => {
  const src = readFileSync(DIGEST, 'utf8')
  const specifiers = [...src.matchAll(/^\s*(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm)].map(m => m[1] ?? m[2])
  assert.ok(specifiers.length > 0)
  for (const specifier of specifiers) assert.ok(specifier.startsWith('node:') || specifier === './deadline.mjs', specifier)
  assert.doesNotMatch(src, /\bimport\s*\(|\brequire\s*\(|createRequire|bench\//)
})

// wrong implementation: a second list of git's location variables, or a re-export, so a variable added to one is still followed by the git calls of the other
test('the git environment without location variables is defined in digest.mjs alone, and every user imports it from there', () => {
  const folders = ['hooks', 'hooks/lib', 'scripts', 'kit/hooks', 'kit/lib', 'kit/scripts']
  const sources = folders.flatMap(folder => readdirSync(join(ROOT, folder)).filter(name => name.endsWith('.mjs') && name !== 'redact.mjs')
    .map(name => [`${folder}/${name}`, readFileSync(join(ROOT, folder, name), 'utf8')]))
  assert.deepEqual(sources.filter(([, src]) => src.includes('GIT_CEILING_DIRECTORIES')).map(([path]) => path), ['hooks/lib/digest.mjs'])
  assert.deepEqual(sources.filter(([, src]) => /\bgitEnv = |export \{[^}]*\bgitEnv\b/.test(src)).map(([path]) => path), ['hooks/lib/digest.mjs'])
  const users = sources.filter(([path, src]) => path !== 'hooks/lib/digest.mjs' && /\bgitEnv\b/.test(src))
  assert.ok(users.length >= 4)
  for (const [path, src] of users) assert.match(src, /import \{[^}]*\bgitEnv\b[^}]*\} from '[^']*\/digest\.mjs'/, path)
})

// The process env as a plain terminal gives it: no Claude Code project, no name of its program and no word on where Windows looks for a program.
const TERMINAL_ENV = Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => !/^(?:NoDefaultCurrentDirectoryInExePath|CLAUDE_PROJECT_DIR|CLAUDE_CODE_EXECPATH|NODE_OPTIONS)$/i.test(key)))

// wrong implementation: the variable set in packet.mjs alone, which session start does not load, or only in the env git gets, which Windows does not
// read when it looks for git
const WINDOWS_ONLY = { skip: process.platform !== 'win32' }
test("a git.exe at the top of a repository never runs: not in a packet build, the kit's start or a session start", WINDOWS_ONLY, () => withTemp(root => {
  const dir = newRepo(root)
  write(dir, 'a.txt', 'one\n')
  write(dir, '.git/info/exclude', 'git.exe\n')
  commitAll(dir)
  const log = join(root, 'planted.log')
  const preload = join(root, 'planted.cjs')
  const home = join(root, 'home')
  mkdirSync(home)
  copyFileSync(process.execPath, join(dir, 'git.exe'))
  writeFileSync(preload, [
    "if (/^git\\.exe$/i.test(require('node:path').basename(process.execPath))) {",
    `  require('node:fs').appendFileSync(${JSON.stringify(log)}, 'x')`, '  process.exit(1)', '}', ''].join('\n'))
  const env = { ...TERMINAL_ENV, HOME: home, USERPROFILE: home, NODE_OPTIONS: `--require "${preload.replaceAll('\\', '/')}"` }
  const ran = () => (existsSync(log) ? readFileSync(log, 'utf8').length : 0)
  spawnSync(join(dir, 'git.exe'), ['-e', ''], { env, timeout: 300_000 })
  assert.equal(ran(), 1, 'the planted program records its runs')
  const programs = [
    ['scripts/packet.mjs', ['build'], ''],
    ['kit/scripts/run.mjs', ['start', '--session-id', 's-1', '--check', '["git","rev-parse","HEAD"]'], ''],
    ['hooks/session-start.mjs', [], JSON.stringify({ session_id: 's-1', cwd: dir, hook_event_name: 'SessionStart', source: 'startup' })],
  ]
  for (const [program, args, input] of programs) {
    const result = spawnSync(process.execPath, [join(ROOT, program), ...args], { cwd: dir, encoding: 'utf8', env, input, timeout: 300_000 })
    assert.deepEqual([program, ran(), result.status], [program, 1, 0], result.stderr)
  }
}))

// wrong implementation: a kit copy of digest.mjs edited apart from the original, so the two arms compute other ids
test("T3-20 the kit's copy of digest.mjs has the same raw sha256 as digest.mjs, line endings aside", () => {
  const lfBytes = file => Buffer.from(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), 'utf8')
  assert.equal(rawDigest(lfBytes(join(ROOT, 'kit', 'hooks', 'lib', 'digest.mjs'))), rawDigest(lfBytes(DIGEST)))
})

// Step-1 records (harness/baseline): their canonical text and digest agree with digest.mjs for every JSON value.
test('a baseline-record/v0 or hook-latency/v0 record canonicalises the same under harness/baseline/record.mjs and digest.mjs', () => {
  const baselineRecord = {
    schema: 'baseline-record/v0', label: 'before', taken_at: '2026-01-02T03:04:05.678Z',
    machine: { host_digest: 'f'.repeat(64), account_kind: 'unknown', os: 'synthetic-os', ram_gb: 16 },
    section_team: { commit: '0'.repeat(40), marketplace_ref: null, refs_agree: true, tree_id: '1'.repeat(40) },
    cli: { running: '2.0.0', on_path: null }, registrations: [{ event: 'PreToolUse', matcher: 'Bash', source: 'plugin' }],
    mcp_server_names: ['zeta', 'alpha'], modes: {}, companions: { enabled: ['b@x', 'a@x'], opt_outs: [] }, latency: null,
    flags: [{ kind: 'ref_mismatch', commit: 'abc' }],
  }
  const latencyRecord = {
    schema: 'hook-latency/v0', label: 'after', taken_at: '2026-01-02T03:04:05.678Z', spawn_mode: 'direct', cli: { running: '2.0.0', on_path: '2.0.0' },
    weights: { Bash: 0.5, Edit: 0.25 }, configs: { only: { registrations: 2, median: 12.5, median_ci: [11.75, 13.5], samples: [12.25, 13.5, 1e-7, 1e21] } },
    model_call_scan: [], not_replayed: [{ path: 'x', code: 'unknown' }], writes: [], scratch_left: [], note: 'caf\u00e9 \u2713 \ud83d\ude00',
  }
  for (const record of [baselineRecord, latencyRecord]) {
    assert.equal(canonicalJson(record), baseline.canonicalJson(record), record.schema)
    assert.equal(recordDigest(record), `jcs-sha256:${baseline.recordDigest(record)}`, record.schema)
  }
  // They part only on values JSON cannot carry: record.mjs drops a key whose value is undefined and writes NaN, Infinity
  // and a lone surrogate as JSON.stringify does (null, null, "\ud800"); digest.mjs throws on each.
  const differences = [[{ ...latencyRecord, latency: undefined }, baseline.canonicalJson(latencyRecord)], [{ n: NaN }, '{"n":null}'],
    [{ n: Infinity }, '{"n":null}'], [{ s: '\ud800' }, '{"s":"\\ud800"}']]
  for (const [record, text] of differences) {
    assert.equal(baseline.canonicalJson(record), text)
    assert.throws(() => canonicalJson(record))
  }
})
