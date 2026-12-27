import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs, {
  appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { delimiter, join, resolve } from 'node:path'
import { makeCard, saveMade, shortId } from '../hooks/lib/card.mjs'
import { canonicalJson, rawDigest, recordDigest, treeId, verifyRecord } from '../hooks/lib/digest.mjs'
import { EXCLUDE, PATHSPECS, buildPacket, emptyTree, handback, parseTreeDiff, treeDiffArgs } from '../hooks/lib/packet.mjs'
import { JOB, ROOT, cli, commitAll, newRepo, onlyGap, packetFiles, withTemp, write } from './packet-repo.mjs'

// What a packet holds and records; packet-failed.test.mjs has the builds that give none.

const PACKET = join(ROOT, 'hooks', 'lib', 'packet.mjs')
// ls-tree -r -z of a tree, as the packet lists files.
const lsTree = (git, tree) => git('ls-tree', '-r', '-z', tree.replace(/^git-tree:/, '')).split('\0').filter(Boolean)
  .map(line => {
    const [meta, path] = line.split('\t')
    const [mode, , blob] = meta.split(' ')
    return { path, mode, blob }
  })

test('P7-1 with a CRLF checkout and core.autocrlf=true, the packet tree is the tree HEAD records', () => withTemp(root => {
  const { dir, git } = newRepo(root, true, { ignoreTeam: false })
  write(dir, 'text.txt', 'one\ntwo\n')
  commitAll(git)
  writeFileSync(join(dir, 'text.txt'), 'one\r\ntwo\r\n')
  const { manifest } = buildPacket(dir, { job: JOB })
  assert.equal(manifest.tree, `git-tree:${git('rev-parse', 'HEAD^{tree}')}`)
}))

test('P7-2 LF and CRLF checkouts of one commit give the same packet tree', () => withTemp(root => {
  const { dir, git } = newRepo(root, true)
  write(dir, 'text.txt', 'one\ntwo\n')
  commitAll(git)
  const fromLf = buildPacket(dir, { job: JOB }).manifest.tree
  writeFileSync(join(dir, 'text.txt'), 'one\r\ntwo\r\n')
  const fromCrlf = buildPacket(dir, { job: JOB }).manifest.tree
  assert.equal(fromCrlf, fromLf)
}))

test('P7-3 with core.autocrlf=true, every packet file hashes (hash-object --no-filters) to its ls-tree blob', () => withTemp(root => {
  const { dir, git } = newRepo(root, true)
  write(dir, 'readme.md', Array.from({ length: 96 }, (_, i) => `line ${i}`).join('\n') + '\n')
  write(dir, 'sub/b.txt', 'x\ny\n')
  commitAll(git)
  const { manifest, dir: packetDir, labels } = buildPacket(dir, { job: JOB })
  assert.deepEqual(manifest.files, lsTree(git, manifest.tree))
  assert.deepEqual(packetFiles(packetDir), ['readme.md', 'sub/b.txt'])
  for (const file of manifest.files) assert.equal(git('hash-object', '--no-filters', join(packetDir, file.path)), file.blob, file.path)
  assert.deepEqual(labels, [])
}))

test('P7-4 a file marked export-ignore is listed in the manifest and labelled packet_file_missing', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, '.gitattributes', 'secret.txt export-ignore\n')
  write(dir, 'secret.txt', 's\n')
  write(dir, 'keep.txt', 'k\n')
  commitAll(git)
  const { manifest, dir: packetDir, labels } = buildPacket(dir, { job: JOB })
  assert.ok(manifest.files.some(file => file.path === 'secret.txt'))
  assert.equal(existsSync(join(packetDir, 'secret.txt')), false)
  assert.deepEqual(labels, [{ label: 'packet_file_missing', path: 'secret.txt' }])
}))

// git archive expands export-subst placeholders only for a commit or tag; given a tree, as the packet gives it, it writes the blob.
test('P7-5 a file marked export-subst keeps its placeholder bytes and gets no label', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, '.gitattributes', 'version.txt export-subst\n')
  write(dir, 'version.txt', 'commit $Format:%H$\n')
  commitAll(git)
  const { dir: packetDir, labels } = buildPacket(dir, { job: JOB })
  assert.equal(readFileSync(join(packetDir, 'version.txt'), 'utf8'), 'commit $Format:%H$\n')
  assert.deepEqual(labels, [])
}))

test('P7-6 eol=crlf in the tree\'s .gitattributes gives the label packet_bytes_mismatch for that file', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, '.gitattributes', 'crlf.txt eol=crlf\n')
  write(dir, 'crlf.txt', 'a\nb\n')
  write(dir, 'plain.txt', 'p\n')
  commitAll(git)
  const { dir: packetDir, labels } = buildPacket(dir, { job: JOB })
  assert.deepEqual(readFileSync(join(packetDir, 'crlf.txt')), Buffer.from('a\r\nb\r\n'))
  assert.deepEqual(labels, [{ label: 'packet_bytes_mismatch', path: 'crlf.txt' }])
}))

// wrong implementation: core.autocrlf pinned alone, so a text attribute with no eol takes core.eol: CRLF on Windows, and wherever the repository says so
test('with `* text=auto` and no eol the packet holds the LF bytes of the tree, whatever core.autocrlf and core.eol are; an explicit eol=crlf is still labelled', () => withTemp(root => {
  for (const [name, autocrlf, eol] of [['autocrlf', true, null], ['no-autocrlf', false, null], ['eol-crlf', false, 'crlf']]) {
    const { dir, git } = newRepo(root, autocrlf, { name })
    if (eol !== null) git('config', 'core.eol', eol)
    write(dir, '.gitattributes', '* text=auto\nwin.txt eol=crlf\n')
    write(dir, 'a.txt', 'one\ntwo\n')
    write(dir, 'sub/b.mjs', 'export const b = 1\n')
    write(dir, 'win.txt', 'w\n')
    commitAll(git)
    const { dir: packetDir, labels } = buildPacket(dir, { job: JOB })
    assert.deepEqual(labels, [{ label: 'packet_bytes_mismatch', path: 'win.txt' }], name)
    for (const path of ['.gitattributes', 'a.txt', 'sub/b.mjs']) assert.equal(readFileSync(join(packetDir, path)).includes('\r'), false, `${name}: ${path}`)
    assert.equal(readFileSync(join(packetDir, 'win.txt'), 'utf8'), 'w\r\n', name)
  }
}))

test('P7-7 CLAUDE.md, CLAUDE.local.md, AGENTS.md, .claude/, .team/ and .kit/ stay out at any depth and in any letter case', () => withTemp(root => {
  const { dir } = newRepo(root, false, { ignoreTeam: false })
  const excluded = ['CLAUDE.md', 'docs/Claude.md', 'AGENTS.md', 'sub/agents.MD', 'CLAUDE.local.md', 'deep/er/claude.LOCAL.md',
    '.claude/x', 'sub/.claude/x', '.Claude/y', '.team/x', 'sub/.TEAM/y', '.kit/reviews.jsonl', 'sub/.KIT/y']
  const kept = ['claude/x', 'docs/keep.md', 'keep.txt', 'notCLAUDE.md', 'team/x', 'kit/x', '.kitchen/x']
  for (const path of [...excluded, ...kept]) write(dir, path, `${path}\n`)
  const { manifest, dir: packetDir } = buildPacket(dir, { job: JOB })
  assert.deepEqual(packetFiles(packetDir), [...kept].sort())
  assert.deepEqual(manifest.files.map(file => file.path).sort(), [...kept].sort())
  assert.deepEqual(manifest.exclude, ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', '.claude', '.team', '.kit'])
  assert.deepEqual(EXCLUDE, manifest.exclude)
}))

// wrong implementation: a gitlink on either side listed as a file, a deletion's status lost (the kit reads it as "not in the tree"), or the
// diff drifting from the pathspecs a packet is cut by
test('parseTreeDiff reads git diff-tree -z output into path, mode, blob and status, leaving gitlinks out', () => {
  const stdout = [':000000 100644 0000000 aaaaaaa A', 'a b.txt', ':100644 000000 bbbbbbb 0000000 D', 'gone.txt', ':160000 160000 ccccccc ddddddd M', 'sub',
    ':000000 160000 0000000 ddddddd A', 'sub2', ':100755 100755 eeeeeee fffffff M', 'run.sh', ''].join('\0')
  assert.deepEqual(parseTreeDiff(stdout), [
    { path: 'a b.txt', mode: '100644', blob: 'aaaaaaa', status: 'A' },
    { path: 'gone.txt', mode: '000000', blob: '0000000', status: 'D' },
    { path: 'run.sh', mode: '100755', blob: 'fffffff', status: 'M' },
  ])
  assert.deepEqual(parseTreeDiff(''), [])
  assert.deepEqual(treeDiffArgs('t1', 't2').slice(-PATHSPECS.length - 3), ['t1', 't2', '--', ...PATHSPECS])
})

// wrong implementation: the packet area hashed with the rest, so each packet's tree holds the copies of the packets built before it, and a
// build in a checkout that does not ignore .team/ gets slower with every packet until git runs past its time
test('the packet tree leaves out .team/tmp: a second packet of an unchanged checkout has the same tree though git does not ignore .team/', () => withTemp(root => {
  const { dir, git } = newRepo(root, false, { ignoreTeam: false })
  write(dir, 'a.txt', 'a\n')
  commitAll(git)
  const first = buildPacket(dir, { job: JOB, slice: 'S1' })
  const second = buildPacket(dir, { job: JOB, slice: 'S2' })
  assert.ok(existsSync(join(first.dir, 'a.txt')) && existsSync(join(second.dir, 'a.txt')))
  assert.equal(second.manifest.tree, first.manifest.tree)
  assert.equal(first.manifest.tree, `git-tree:${git('rev-parse', 'HEAD^{tree}')}`)
  write(dir, 'b.txt', 'b\n')
  assert.notEqual(buildPacket(dir, { job: JOB, slice: 'S3' }).manifest.tree, first.manifest.tree, 'a file outside the area still moves it')
}))

test('a tree whose only file is excluded gives an empty file list, an empty packet and no label', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, 'CLAUDE.md', 'instructions\n')
  commitAll(git)
  const { manifest, dir: packetDir, labels } = buildPacket(dir, { job: JOB })
  assert.deepEqual(manifest.files, [])
  assert.deepEqual(packetFiles(packetDir), [])
  assert.deepEqual(labels, [])
}))

test('P7-8 an untracked file that is not ignored is in the packet; an ignored one is not', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, '.gitignore', 'ignored.txt\n')
  write(dir, 'tracked.txt', 't\n')
  commitAll(git)
  write(dir, 'untracked.txt', 'u\n')
  write(dir, 'ignored.txt', 'i\n')
  const { dir: packetDir } = buildPacket(dir, { job: JOB })
  assert.deepEqual(packetFiles(packetDir), ['.gitignore', 'tracked.txt', 'untracked.txt'])
}))

// wrong implementation: core.safecrlf left as the repository sets it, so git add refuses a file whose line ends it would change; or the file left out
test('with core.autocrlf and core.safecrlf both true, a new file with LF line ends is in the packet', () => withTemp(root => {
  const { dir, git } = newRepo(root, true)
  write(dir, 'old.txt', 'o\r\n')
  commitAll(git)
  git('config', 'core.safecrlf', 'true')
  write(dir, 'new.txt', 'one\ntwo\n')
  const { dir: packetDir, labels } = buildPacket(dir, { job: JOB })
  assert.deepEqual(packetFiles(packetDir), ['new.txt', 'old.txt'])
  assert.equal(readFileSync(join(packetDir, 'new.txt'), 'utf8'), 'one\ntwo\n')
  assert.deepEqual(labels, [])
}))

// wrong implementation: nul left out at the top alone, or as written; or every reserved-looking name with it, so a file the reviewer never sees is in no packet
test('a file named nul, at any depth and in any letter case, does not stop a build on Windows and is left out; no other name is', t => {
  if (process.platform !== 'win32') return t.skip('only Windows has a device named nul')
  withTemp(root => {
    const { dir, git } = newRepo(root, false)
    write(dir, 'a.txt', 'a\n')
    commitAll(git)
    for (const name of ['nul-notes.txt', 'src/annul', 'src/nullable.mjs']) write(dir, name, `${name}\n`)
    mkdirSync(join(dir, 'src', 'deep'))
    const named = ['nul', 'src/deep/NUL'].map(path => `\\\\?\\${join(dir, path)}`) // the one way to name such a file
    try {
      for (const file of named) writeFileSync(file, 'an error line\n')
      const { dir: packetDir } = buildPacket(dir, { job: JOB })
      assert.deepEqual(packetFiles(packetDir), ['a.txt', 'nul-notes.txt', 'src/annul', 'src/nullable.mjs'])
    } finally {
      for (const file of named) rmSync(file, { force: true })
    }
  })
})

test('P7-9 the index bytes, HEAD and every ref are unchanged by a packet build', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  commitAll(git)
  write(dir, 'a.txt', 'changed\n')
  write(dir, 'new.txt', 'n\n')
  const before = { index: readFileSync(join(dir, '.git', 'index')), head: readFileSync(join(dir, '.git', 'HEAD')), refs: git('for-each-ref'), status: git('status', '--porcelain') }
  buildPacket(dir, { job: JOB })
  assert.deepEqual(readFileSync(join(dir, '.git', 'index')), before.index)
  assert.deepEqual(readFileSync(join(dir, '.git', 'HEAD')), before.head)
  assert.equal(git('for-each-ref'), before.refs)
  assert.equal(git('status', '--porcelain'), before.status)
}))

// Keys in reverse order at every depth.
const reverseKeys = value => Array.isArray(value) ? value.map(reverseKeys)
  : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, v]) => [key, reverseKeys(v)])) : value
// A clock that gives these readings in turn.
const readings = (...values) => {
  let i = 0
  return () => values[i++]
}

test('P7-10 one tree built twice with different build_ms gives one manifest id, and key order does not change it', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  write(dir, 'b/c.txt', 'c\n')
  commitAll(git)
  const first = buildPacket(dir, { job: JOB, clock: readings(0, 5) })
  const second = buildPacket(dir, { job: JOB, clock: readings(1000, 1009) })
  assert.equal(first.build_ms, 5)
  assert.equal(second.build_ms, 9)
  assert.equal(second.manifest.tree, first.manifest.tree)
  assert.equal(second.id, first.id)
  assert.equal(first.id, recordDigest(first.manifest))
  assert.equal(recordDigest(reverseKeys(first.manifest)), first.id)
  assert.equal(first.packet, `${first.manifest.tree} ${first.id}`)
  assert.equal(JSON.stringify(first.manifest).includes('build_ms'), false)
  const stored = JSON.parse(readFileSync(join(dir, '.team', 'tmp', JOB, 'S1', 'manifest.json'), 'utf8'))
  assert.ok(verifyRecord(stored))
  assert.equal(stored.id, first.id)
}))

// wrong implementation: the build's time and labels only printed, or written after the checks, so a check that never ends leaves a packet nobody can
// tell the missing files of; or put into the manifest, whose id then changes with every build
test('build.json beside the manifest holds build_ms and the labels under its own id, and is there when the checks run', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, '.gitattributes', 'secret.txt export-ignore\n')
  write(dir, 'secret.txt', 's\n')
  commitAll(git)
  const file = join(dir, '.team', 'tmp', JOB, 'S1', 'build.json')
  const check = { cmd: process.execPath, args: ['-e', "JSON.parse(process.getBuiltinModule('node:fs').readFileSync('../build.json', 'utf8'))"] }
  const labels = [{ label: 'packet_file_missing', path: 'secret.txt' }]
  const built = buildPacket(dir, { job: JOB, checks: [check], clock: readings(0, 5, 0, 0) })
  assert.equal(built.receipts[0].exit, 0, 'the check read it')
  const text = readFileSync(file, 'utf8')
  const record = JSON.parse(text)
  assert.ok(verifyRecord(record))
  assert.equal(text, `${canonicalJson(record)}\n`)
  const { id, ...body } = record
  assert.deepEqual(body, { v: 1, kind: 'packet-build', packet: built.id, tree: built.manifest.tree, build_ms: 5, labels })
  const again = buildPacket(dir, { job: JOB, checks: [check], clock: readings(0, 9, 0, 0) })
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).build_ms, 9)
  assert.equal(again.id, built.id, 'one tree, one manifest id')
}))

test('P7-11 a failing check gives a receipt with its exit code and the raw sha256 of its exact stdout then stderr bytes', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  commitAll(git)
  const script = "process.stdout.write('out \\r\\n  '); process.stderr.write(' err\\n'); process.exit(3)"
  const check = { cmd: process.execPath, args: ['-e', script] }
  const { manifest, id, dir: packetDir, receipts } = buildPacket(dir, { job: JOB, slice: 'S2', checks: [check] })
  const expected = Buffer.from('out \r\n   err\n')
  assert.equal(receipts.length, 1)
  const [receipt] = receipts
  assert.equal(receipt.exit, 3)
  assert.equal(receipt.signal, null)
  assert.equal(receipt.out, rawDigest(expected))
  assert.equal(receipt.out_path, `.team/tmp/${JOB}/S2/checks/1.out`)
  assert.deepEqual(readFileSync(join(dir, receipt.out_path)), expected)
  assert.deepEqual({ check: receipt.check, cmd: receipt.cmd, tree: receipt.tree, packet: receipt.packet }, { check: 1, cmd: [process.execPath, '-e', script], tree: manifest.tree, packet: id })
  assert.ok(Number.isInteger(receipt.ms) && receipt.ms >= 0)
  const stored = JSON.parse(readFileSync(join(dir, '.team', 'tmp', JOB, 'S2', 'checks', '1.json'), 'utf8'))
  assert.ok(verifyRecord(stored))
  assert.deepEqual(stored, receipt)
  assert.equal(packetDir, join(dir, '.team', 'tmp', JOB, 'S2', 'packet'))
  assert.deepEqual(Object.keys(manifest).sort(), ['base_tree', 'card', 'checks', 'exclude', 'files', 'git', 'job', 'kind', 'size', 'slice', 'tree', 'v'])
  assert.deepEqual({ v: manifest.v, kind: manifest.kind, job: manifest.job, slice: manifest.slice, base_tree: manifest.base_tree, card: manifest.card, checks: manifest.checks },
    { v: 1, kind: 'packet', job: JOB, slice: 'S2', base_tree: null, card: null, checks: [check] })
  assert.deepEqual(manifest.git, { version: git('--version').replace(/^git version /, ''), autocrlf: 'false' })
  assert.deepEqual(manifest.size, { changed_lines: null, tokens_est: 0, warn: false })
}))

test('P7-12 a check runs inside the packet folder, so reading an excluded file fails', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, 'CLAUDE.md', 'instructions\n')
  write(dir, 'keep.txt', 'k\n')
  commitAll(git)
  const script = "process.getBuiltinModule('node:fs').readFileSync('keep.txt'); process.getBuiltinModule('node:fs').readFileSync('CLAUDE.md')"
  const { receipts } = buildPacket(dir, { job: JOB, checks: [{ cmd: process.execPath, args: ['-e', script] }] })
  assert.equal(receipts[0].exit, 1)
  assert.match(readFileSync(join(dir, receipts[0].out_path), 'utf8'), /ENOENT/)
}))

test('a check with more than 256 MiB of output gets a receipt over all its bytes, and checks/ keeps only the .out and the receipt', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  commitAll(git)
  const size = 256 * 1024 * 1024 + 1
  const script = `process.stdout.write(Buffer.alloc(${size}, 97)); process.stderr.write('e')`
  const [receipt] = buildPacket(dir, { job: JOB, checks: [{ cmd: process.execPath, args: ['-e', script] }] }).receipts
  assert.deepEqual([receipt.exit, receipt.signal], [0, null])
  const out = join(dir, receipt.out_path)
  assert.equal(statSync(out).size, size + 1)
  assert.equal(receipt.out, rawDigest(readFileSync(out)))
  assert.deepEqual(readdirSync(join(dir, '.team', 'tmp', JOB, 'S1', 'checks')).sort(), ['1.json', '1.out'])
}))

test('P7-13 a changed tree at hand-back gives packet_tree_mismatch with no throw, and the CLI exits 0', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  commitAll(git)
  const built = cli(['build', dir, '--job', JOB])
  assert.equal(built.status, 0, built.stderr)
  const { packet, manifest: manifestFile } = JSON.parse(built.stdout)
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
  assert.equal(packet, `${manifest.tree} ${manifest.id}`)
  assert.deepEqual(handback(dir, manifest), { label: 'ok', tree_now: manifest.tree })
  write(dir, 'new.txt', 'n\n')
  const changed = handback(dir, manifest)
  assert.equal(changed.label, 'packet_tree_mismatch')
  assert.equal(changed.tree_now, treeId(dir))
  assert.notEqual(changed.tree_now, manifest.tree)
  const fromCli = cli(['handback', dir, manifestFile])
  assert.equal(fromCli.status, 0)
  assert.equal(fromCli.stderr, '')
  assert.deepEqual(JSON.parse(fromCli.stdout), changed)
}))

test('P7-14 the size warning starts at 1,500 changed lines and at 60,000 estimated tokens (packet bytes / 4)', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, 'base.txt', 'b\n')
  commitAll(git)
  const baseTree = `git-tree:${git('rev-parse', 'HEAD^{tree}')}`
  write(dir, 'lines.txt', 'x\n'.repeat(1499))
  assert.deepEqual(buildPacket(dir, { job: JOB, baseTree }).manifest.size, { changed_lines: 1499, tokens_est: 750, warn: false })
  write(dir, 'lines.txt', 'x\n'.repeat(1500))
  const at = buildPacket(dir, { job: JOB, baseTree }).manifest
  assert.deepEqual(at.size, { changed_lines: 1500, tokens_est: 750, warn: true })
  assert.equal(at.base_tree, baseTree)
  const { dir: big } = newRepo(root, false, { name: 'big' })
  write(big, 'big.txt', 'a'.repeat(239_999))
  assert.deepEqual(buildPacket(big, { job: JOB }).manifest.size, { changed_lines: null, tokens_est: 59_999, warn: false })
  write(big, 'big.txt', 'a'.repeat(240_000))
  assert.deepEqual(buildPacket(big, { job: JOB }).manifest.size, { changed_lines: null, tokens_est: 60_000, warn: true })
}))

// wrong implementation: 0 changed lines written where nothing was compared, or a build that fails on a base tree from another clone
test('changed_lines is null, not 0, with no base tree; a base tree the repository does not have gives null and the label base_tree_missing', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  commitAll(git)
  const size = options => buildPacket(dir, { job: JOB, ...options }).manifest.size
  assert.equal(size({}).changed_lines, null)
  assert.equal(size({ baseTree: `git-tree:${git('rev-parse', 'HEAD^{tree}')}` }).changed_lines, 0, 'compared, and nothing changed')
  const missing = `git-tree:${'0'.repeat(39)}1`
  const { manifest, labels } = buildPacket(dir, { job: JOB, baseTree: missing })
  assert.deepEqual([manifest.base_tree, manifest.size.changed_lines, manifest.size.warn], [missing, null, false])
  assert.deepEqual(labels, [{ label: 'base_tree_missing', path: null }])
}))

// wrong implementation: the diff taken over the whole tree, so the team's notes, agent files and a nested repository's commit count as the slice's lines
test('changed_lines counts only the paths a packet holds', () => withTemp(root => {
  const { dir, git } = newRepo(root, false, { ignoreTeam: false })
  write(dir, 'a.txt', 'a\n')
  write(dir, 'CLAUDE.md', 'one\n')
  commitAll(git)
  const baseTree = `git-tree:${git('rev-parse', 'HEAD^{tree}')}`
  write(dir, 'CLAUDE.md', 'one\ntwo\n')
  write(dir, '.team/notes/plan.md', 'x\ny\n')
  write(dir, 'sub/.claude/settings.json', '{}\n')
  const inner = newRepo(dir, false, { name: 'inner' })
  write(inner.dir, 'i.txt', 'i\n')
  commitAll(inner.git)
  write(dir, 'a.txt', 'a\nb\n')
  const { manifest } = buildPacket(dir, { job: JOB, baseTree })
  assert.ok(git('ls-tree', manifest.tree.replace('git-tree:', ''), 'inner').startsWith('160000 commit'), 'the nested repository is in the tree')
  assert.equal(manifest.size.changed_lines, 1)
}))

// wrong implementation: Number('-') for a binary file's numstat count, which makes changed_lines NaN (or throws when the manifest is written)
test('a binary file in the base-to-tree diff counts 0 changed lines: changed_lines stays a number, with no throw', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, 'base.txt', 'b\n')
  write(dir, 'old.bin', Buffer.from([0, 1, 2, 3]))
  commitAll(git)
  const baseTree = `git-tree:${git('rev-parse', 'HEAD^{tree}')}`
  write(dir, 'new.bin', Buffer.from([0, 255, 0, 254, 0]))
  write(dir, 'old.bin', Buffer.from([0, 9, 9, 9, 9, 9]))
  git('add', '-A')
  assert.match(git('diff', '--cached', '--numstat'), /^-\t-\t/m) // git itself calls them binary
  write(dir, 'lines.txt', 'x\ny\nz\n')
  const { manifest } = buildPacket(dir, { job: JOB, baseTree })
  assert.equal(Number.isInteger(manifest.size.changed_lines), true, String(manifest.size.changed_lines))
  assert.equal(manifest.size.changed_lines, 3) // the three text lines; the binary files add none
  const only = newRepo(root, false, { name: 'only' })
  write(only.dir, 'a.txt', 'a\n')
  commitAll(only.git)
  const base = `git-tree:${only.git('rev-parse', 'HEAD^{tree}')}`
  write(only.dir, 'img.bin', Buffer.from([0, 1, 0, 1]))
  assert.deepEqual(buildPacket(only.dir, { job: JOB, baseTree: base }).manifest.size, { changed_lines: 0, tokens_est: 1, warn: false })
}))

// wrong implementation: a timeout thrown as an error (runCheck throws on result.error), so no receipt is written
test('a check that times out gives a receipt with no exit code and the signal that stopped it, and buildPacket does not throw', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  commitAll(git)
  const slow = { cmd: process.execPath, args: ['-e', 'setTimeout(() => {}, 120000)'] }
  const quick = { cmd: process.execPath, args: ['-e', 'process.exit(0)'] }
  const timeoutMs = 5000 // room for the quick check to start on a busy machine
  const { receipts } = buildPacket(dir, { job: JOB, checks: [slow, quick], timeoutMs })
  assert.equal(receipts.length, 2)
  const [timedOut, after] = receipts
  assert.equal(timedOut.exit, null)
  assert.equal(typeof timedOut.signal, 'string', String(timedOut.signal))
  assert.notEqual(timedOut.signal, '')
  assert.ok(timedOut.ms >= timeoutMs * 0.9, String(timedOut.ms))
  const stored = JSON.parse(readFileSync(join(dir, '.team', 'tmp', JOB, 'S1', 'checks', '1.json'), 'utf8'))
  assert.ok(verifyRecord(stored))
  assert.deepEqual(stored, timedOut)
  assert.deepEqual([after.exit, after.signal], [0, null]) // the later check still ran
}))

// Runs fn with one variable of this process's environment set, then puts it back as it was.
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
// This machine's PATH and, on Windows, the same with System32 first, where the tar of Windows is.
const SYSTEM_FIRST = process.platform === 'win32' ? [`${join(process.env.SystemRoot, 'System32')}${delimiter}${process.env.PATH}`] : []
const PATHS = [process.env.PATH, ...SYSTEM_FIRST]

// wrong implementation: on Windows, whichever tar PATH has first; the tar of Windows garbles a name that is not ASCII
test('P7-15 paths with a space, non-ASCII text and a leading - keep their names and bytes, whichever tar is first on PATH', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  const names = ['-lead.txt', 'dir with space/-dash name.txt', 'sp ace/é ü.txt', 'ünï/日本語.md']
  for (const name of names) write(dir, name, `${name}\n`)
  commitAll(git)
  for (const path of PATHS) {
    const { manifest, dir: packetDir, labels } = withEnv('PATH', path, () => buildPacket(dir, { job: JOB }))
    assert.deepEqual(manifest.files.map(file => file.path).sort(), [...names].sort())
    assert.deepEqual(packetFiles(packetDir), [...names].sort())
    for (const name of names) assert.equal(readFileSync(join(packetDir, name), 'utf8'), `${name}\n`)
    assert.deepEqual(labels, [])
  }
}))

// git --exec-path answers GIT_EXEC_PATH when it is set; git's own commands (rev-parse, add, archive) need nothing from that folder.
// wrong implementation: Git's own tar.exe started without a look whether that Git ships one
test('a Git that ships no tar leaves the packet to the tar on PATH', () => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  const { dir: packetDir, labels } = withEnv('GIT_EXEC_PATH', join(root, 'a', 'b', 'c'), () => buildPacket(dir, { job: JOB }))
  assert.deepEqual([packetFiles(packetDir), labels], [['a.txt'], []])
}))

// wrong implementation: a base picked for the user (HEAD's parent), so an ordinary build changes; the build refused; the line on stdout, where it breaks the
// JSON; or the line whenever no base is given, or with a base that was
test('a build with no base says in one line that there is nothing to review when the checkout is as HEAD has it, and stays a success', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  const built = (...args) => {
    const { status, stdout, stderr } = cli(['build', dir, '--job', JOB, ...args])
    assert.equal(status, 0, stderr)
    return { stderr, base: JSON.parse(readFileSync(JSON.parse(stdout).manifest, 'utf8')).base_tree }
  }
  assert.deepEqual(built(), { stderr: '', base: null }, 'no commit yet')
  commitAll(git)
  const before = `git-tree:${git('rev-parse', 'HEAD^{tree}')}`
  write(dir, 'a.txt', 'b\n')
  assert.deepEqual(built(), { stderr: '', base: null }, 'work that is not committed')
  commitAll(git)
  const { stderr, base } = built()
  assert.match(stderr, /^packet: [^\n]*nothing to review[^\n]*--base-tree git-tree:<hex> and no --card[^\n]*\n$/, 'a card goes with no --base-tree')
  assert.equal(base, null)
  assert.deepEqual(built('--base-tree', before), { stderr: '', base: before }, 'with the base the line asks for')
}))

// Makes each [target, name, type] a symlink in dir, or skips the test and gives false where a process may make none. tar unpacks a packet in the order of
// the names, and on Windows a link made before its target is no folder link, so a link's name here sorts after its target's.
const madeLinks = (t, dir, links) => {
  try {
    for (const [target, name, type] of links) symlinkSync(target, join(dir, name), type)
    return true
  } catch (err) {
    if (err.code !== 'EPERM') throw err
    t.skip('this machine does not let a process make symlinks')
    return false
  }
}

// Whether Node can read the link at file. On Windows the tar of Git writes a link in another form when its target is not there, and Node with libuv below
// 1.52 gives EINVAL for that form.
const canRead = file => {
  try {
    readlinkSync(file)
    return true
  } catch (err) {
    if (err.code !== 'EINVAL') throw err
    return false
  }
}

test('a file, a directory and a dangling symlink are checked by their target text and get no label where Node can read them', t => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, 'target.txt', 't\n')
  write(dir, 'sub/in.txt', 'i\n')
  if (!madeLinks(t, dir, [['target.txt', 'z-file', 'file'], ['sub', 'z-folder', 'dir'], ['nowhere', 'z-dangling', 'file']])) return
  const { manifest, labels, dir: packetDir } = buildPacket(dir, { job: JOB })
  assert.deepEqual(manifest.files.filter(file => file.mode === '120000').map(file => file.path).sort(), ['z-dangling', 'z-file', 'z-folder'])
  assert.deepEqual(labels, canRead(join(packetDir, 'z-dangling')) ? [] : [{ label: 'packet_bytes_mismatch', path: 'z-dangling' }])
  assert.deepEqual(packetFiles(packetDir), ['sub/in.txt', 'target.txt', 'z-dangling', 'z-file', 'z-folder'])
}))

// Node's arguments for a script in which fs.readlinkSync fails with code for each link whose name starts with z-odd.
const oddLinks = code => ['--import', `data:text/javascript,${encodeURIComponent([
  "import fs from 'node:fs'",
  "import { syncBuiltinESMExports } from 'node:module'",
  'const read = fs.readlinkSync',
  'fs.readlinkSync = (path, options) => {',
  `  if (/z-odd-[a-z]+$/.test(String(path))) throw Object.assign(new Error('x'), { code: '${code}', syscall: 'readlink' })`,
  '  return read(path, options)',
  '}',
  'syncBuiltinESMExports()',
].join('\n'))}`]

// wrong implementation: the build ended by one link that Node cannot read; that link read as a file, so what lies behind it counts in the size and a folder
// behind it ends the build; no label for it; or every error on a link taken for this one, so a disk that fails gives a packet
test('a link that Node cannot read gets a label and is not followed, and any other error on a link ends the build', t => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  write(root, 'outside/hidden-name.txt', 'h'.repeat(4000))
  const outside = join(root, 'outside')
  const odd = [[join(outside, 'hidden-name.txt'), 'z-odd-file', 'file'], [outside, 'z-odd-folder', 'dir'], ['nowhere', 'z-odd-none', 'file']]
  if (!madeLinks(t, dir, [['a.txt', 'z-good', 'file'], ...odd])) return
  const { status, stdout, stderr } = cli(['build', dir, '--job', JOB], { node: oddLinks('EINVAL') })
  assert.deepEqual([status, stderr], [0, ''])
  const { dir: packetDir, manifest, labels } = JSON.parse(stdout)
  assert.deepEqual(labels, odd.map(([, path]) => ({ label: 'packet_bytes_mismatch', path })))
  assert.equal(JSON.parse(readFileSync(manifest, 'utf8')).size.tokens_est, 1, 'the bytes of a.txt and the target text of z-good, divided by 4')
  assert.deepEqual(packetFiles(packetDir), ['a.txt', 'z-good', ...odd.map(([, path]) => path)])
  const failed = cli(['build', dir, '--job', JOB], { node: oddLinks('EIO') })
  assert.deepEqual([failed.status, failed.stdout, onlyGap(dir).code], [1, '', 'EIO'])
  assert.equal(existsSync(join(packetDir, '..')), false, 'a build that fails removes what it wrote')
}))

// wrong implementation: the target as Windows gives it held against the blob, so a target with a slash gets a label; each backslash taken for a slash, so a
// target that git stored with a backslash gets one; or no target checked on Windows, so one that tar changed gets none
test('a link is checked against the target git stored, however Windows writes it: only a changed or unreadable one gets a label', t => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  if (!madeLinks(t, root, [['repo', 'may-link', 'dir']])) return
  write(dir, 'sub/deep/in.txt', 'i\n')
  const targets = {
    'z-file': 'sub/deep/in.txt', 'z-folder': 'sub/deep', 'z-folder-slash': 'sub/deep/', 'z-dot': './sub/deep/in.txt', 'z-up': 'sub/deep/../deep/in.txt',
    'z-dangling': 'no/where.txt', 'z-backslash': 'sub\\deep\\in.txt', 'z-absolute': `${root.replaceAll('\\', '/')}/repo`, 'z-changed': '/etc/hosts',
  }
  git('config', 'core.symlinks', 'false') // a link is a file with its target as text, so git stores each target just as it stands here
  for (const [name, target] of Object.entries(targets)) {
    write(dir, name, target)
    git('update-index', '--add', '--cacheinfo', `120000,${git('hash-object', '-w', '--no-filters', name)},${name}`)
  }
  const { labels, manifest, dir: packetDir } = buildPacket(dir, { job: JOB })
  assert.deepEqual(manifest.files.filter(file => file.mode === '120000').map(file => file.path).sort(), Object.keys(targets).sort())
  // The tar of Git for Windows makes /etc/hosts a path in Git's own folder; any other tar keeps it.
  const isChanged = name => name === 'z-changed' && resolve(packetDir, readlinkSync(join(packetDir, name))) !== resolve(packetDir, targets[name])
  const labelled = Object.keys(targets).sort().filter(name => !canRead(join(packetDir, name)) || isChanged(name))
  assert.deepEqual(labels, labelled.map(path => ({ label: 'packet_bytes_mismatch', path })))
}))

// wrong implementation: the packet listed through its links, so two links to a folder above them double the list at each step until the build is killed, and
// the names of a folder outside the checkout come out as labels
test('links to the top folder and to a folder outside stay one entry each: the build ends and names no path behind a link', t => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  write(root, 'outside/hidden-name.txt', 'h\n')
  const links = ['z-out', 'z-top-1', 'z-top-2']
  if (!madeLinks(t, dir, [[join(root, 'outside'), 'z-out', 'dir'], ['.', 'z-top-1', 'dir'], ['.', 'z-top-2', 'dir']])) return
  const { status, signal, stdout, stderr } = cli(['build', dir, '--job', JOB]) // its time limit only catches a hang
  assert.deepEqual([status, signal, stderr], [0, null, ''])
  const { dir: packetDir, labels } = JSON.parse(stdout)
  assert.deepEqual(labels.map(({ path }) => path).filter(path => !links.includes(path)), [], 'a label names a link, never a path behind it')
  assert.ok(labels.length <= links.length, JSON.stringify(labels))
  const recorded = ['manifest.json', 'build.json'].map(name => readFileSync(join(packetDir, '..', name), 'utf8'))
  for (const text of [stdout, ...recorded]) assert.equal(text.includes('hidden-name'), false)
  assert.deepEqual(packetFiles(packetDir), ['a.txt', ...links])
}))

// wrong implementation: the slice's folder removed through the link, so files outside the packets' folder go; or the link seen only after the packets that
// are over were emptied
test('a job folder that is a link is refused, and nothing is removed: not behind it, and not in another packet', () => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  const other = buildPacket(dir, { job: 'J-20261221T120000Z-ffffff' })
  write(other.dir, '../cleared', '')
  write(root, 'outside/S1/keep.txt', 'k\n')
  const link = join(dir, '.team', 'tmp', JOB)
  symlinkSync(join(root, 'outside'), link, 'junction')
  assert.throws(() => buildPacket(dir, { job: JOB }), err => err.code === 'bad_input' && err.message.includes(`.team/tmp/${JOB} is a link`))
  assert.deepEqual(packetFiles(join(root, 'outside')), ['S1/keep.txt'])
  assert.deepEqual(packetFiles(other.dir), ['a.txt'])
  unlinkSync(link)
  assert.deepEqual(packetFiles(buildPacket(dir, { job: JOB }).dir), ['a.txt'], 'without the link the job builds')
}))

const PLAN = `# Plan v0: ${JOB}

## Area slices and path leases
| Slice | Head | Lease | R |
|---|---|---|---|
| S1 UI | frontend | \`src/ui/**\` | R1 |
| S2 API | backend | \`src/api/**\` | R4 |

## Numbered requirements
| R | Requirement | Source | Tag | Risk |
|---|---|---|---|---|
| R1 | List every order | U1 | local | low |
| R4 | One order write gate gives 413 | U3 | seam | high |
`
const madeFile = (home, ref) => join(home, '.claude', 'section-team', 'cards', 'made', `${ref}.json`)
// The packet command with home as the user's home folder, where the cards are.
const cliAt = (home, ...args) => cli(args, { cwd: home, env: { ...process.env, HOME: home, USERPROFILE: home } })

// wrong implementation: the card's id copied from its file name or its short form, its qualified slice passed on as it is, or a base taken from
// somewhere else when the card records none
test('build --card takes job, slice and base tree from the made card, and the manifest names the card by its full id', () => withTemp(root => {
  const home = join(root, 'home')
  mkdirSync(home)
  const { dir, git } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  commitAll(git)
  const baseTree = `git-tree:${git('rev-parse', 'HEAD^{tree}')}`
  write(dir, 'a.txt', 'a\nb\n')
  for (const [base, changed] of [[baseTree, 1], [null, null]]) {
    const { card } = makeCard(PLAN, `${JOB}/S2`, { baseTree: base })
    saveMade(home, card, dir)
    const result = cliAt(home, 'build', dir, '--card', shortId(card))
    assert.equal(result.status, 0, result.stderr)
    const manifest = JSON.parse(readFileSync(JSON.parse(result.stdout).manifest, 'utf8'))
    assert.deepEqual([manifest.job, manifest.slice, manifest.base_tree, manifest.card, manifest.size.changed_lines], [JOB, 'S2', base, card.id, changed])
    assert.ok(verifyRecord(manifest))
  }
}))

// wrong implementation: the card's base tree given to every build, so a second repository is held against a tree it does not have, and in a linked worktree
// the unsaved work of the card's checkout counts as lines this slice removed
test('build --card takes the base tree only in the card\'s own checkout: a second repository and a linked worktree have no base', () => withTemp(root => {
  const home = join(root, 'home')
  mkdirSync(home)
  const { dir, git } = newRepo(root, false)
  write(dir, 'sub/a.txt', 'a\n')
  commitAll(git)
  const worktree = join(root, 'worktree')
  git('worktree', 'add', '-q', worktree)
  const second = newRepo(root, false, { name: 'second' })
  write(second.dir, 'b.txt', 'b\n')
  commitAll(second.git)
  write(dir, 'sub/a.txt', 'a\nunsaved\n')
  const { card } = makeCard(PLAN, `${JOB}/S2`, { baseTree: treeId(dir) })
  const built = at => {
    const result = cliAt(home, 'build', at, '--card', shortId(card))
    assert.equal(result.status, 0, result.stderr)
    const { labels, manifest: file } = JSON.parse(result.stdout)
    const { card: id, slice, base_tree, size } = JSON.parse(readFileSync(file, 'utf8'))
    return [id, slice, base_tree, size.changed_lines, labels]
  }
  const [withBase, without] = [[card.id, 'S2', card.base_tree, 0, []], [card.id, 'S2', null, null, []]]
  saveMade(home, card, dir)
  for (const own of [dir, join(dir, 'sub')]) assert.deepEqual(built(own), withBase, own)
  for (const other of [second.dir, worktree]) assert.deepEqual(built(other), without, other)
  for (const checkout of [join(root, 'gone'), null]) {
    saveMade(home, card, checkout)
    assert.deepEqual(built(dir), without, `a card made for ${checkout}`)
  }
}))

// wrong implementation: a card file trusted by its name, so an edited one gives another slice's packet; or --job silently winning over the card's
test('build --card refuses a card that is missing or does not match its id, and --card beside --job, --slice or --base-tree: one line, a GAP record, exit 1', () => withTemp(root => {
  const home = join(root, 'home')
  mkdirSync(home)
  const { dir, git } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  commitAll(git)
  const { card } = makeCard(PLAN, `${JOB}/S2`)
  const ref = shortId(card)
  const file = saveMade(home, card)
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  const refused = (code, line, args, what = args.join(' ')) => {
    const result = cliAt(home, 'build', dir, ...args)
    assert.deepEqual([result.status, result.stdout, result.stderr], [1, '', `packet: ${line}\n`], what)
    assert.equal(onlyGap(dir).code, code, what)
    rmSync(join(dir, '.team'), { recursive: true, force: true })
  }
  const beside = '--card gives the job, slice and base tree, so it goes with none of --job, --slice and --base-tree'
  refused('bad_input', beside, ['--card', ref, '--job', JOB])
  refused('bad_input', beside, ['--card', ref, '--slice', 'S2'])
  refused('bad_input', beside, ['--card', ref, '--base-tree', `git-tree:${'0'.repeat(40)}`])
  for (const bad of ['C-123', '../made/x', card.id, '']) refused('bad_input', 'the card must be a C-<12 hex> id', ['--card', bad])
  refused('no_card', 'there is no card C-000000000000', ['--card', 'C-000000000000'])
  const { id, checkout, ...body } = saved
  const other = { ...body, kind: 'plan' }
  const sealed = record => ({ ...record, id: recordDigest(record) })
  const shortOf = record => `C-${record.id.slice('jcs-sha256:'.length, 'jcs-sha256:'.length + 12)}`
  const unreadable = {
    'an edited card': [ref, JSON.stringify({ ...saved, slice: `${JOB}/S1` })],
    'another card under this name': [ref, JSON.stringify({ ...sealed({ ...body, slice: `${JOB}/S1` }), checkout })],
    'a record that is no card': [shortOf(sealed(other)), JSON.stringify(sealed(other))],
    'a card with a slice that is no id': [shortOf(sealed({ ...body, slice: 'S2' })), JSON.stringify(sealed({ ...body, slice: 'S2' }))],
    'no JSON': [ref, 'not json'],
    'no record': [ref, 'null'],
  }
  for (const [what, [name, text]] of Object.entries(unreadable)) {
    writeFileSync(madeFile(home, name), text)
    refused('card_unreadable', `card ${name} cannot be read or does not match its id`, ['--card', name], what)
  }
  writeFileSync(file, JSON.stringify(saved))
  assert.equal(cliAt(home, 'build', dir, '--card', ref).status, 0, 'the card as it was made is taken')
  assert.equal(cliAt(home, 'handback', dir, join(dir, '.team', 'tmp', JOB, 'S2', 'manifest.json'), '--card', ref).status, 1, 'handback takes no card')
}))

// wrong implementation: the kit's start tree over a base the caller named, or a run file that cannot be used failing the build
test('build with no --card and no --base-tree takes start_tree of .kit/run.json as the base, and no base when that file holds no valid one', () => withTemp(root => {
  const { dir, git } = newRepo(root, false)
  write(dir, 'a.txt', 'a\n')
  commitAll(git)
  write(join(dir, '.git'), 'info/exclude', '.kit/\n.team/\n')
  const older = `git-tree:${git('rev-parse', 'HEAD^{tree}')}`
  write(dir, 'a.txt', 'a\nb\n')
  commitAll(git)
  const startTree = `git-tree:${git('rev-parse', 'HEAD^{tree}')}`
  write(dir, 'a.txt', 'a\nb\nc\nd\n')
  const run = { v: 1, kind: 'run', session_id: 'sid-1', start_tree: startTree, checks: [], at: '2026-01-01T00:00:00.000Z' }
  const sealed = fields => JSON.stringify({ ...fields, id: recordDigest(fields) })
  const sizeOf = (cwd, ...args) => {
    const result = cli(['build', ...args], { cwd })
    assert.equal(result.status, 0, result.stderr)
    const { base_tree, size } = JSON.parse(readFileSync(JSON.parse(result.stdout).manifest, 'utf8'))
    return [base_tree, size.changed_lines]
  }
  assert.deepEqual(sizeOf(dir), [null, null], 'no run.json, no base')
  write(dir, '.kit/run.json', sealed(run))
  assert.deepEqual(sizeOf(dir), [startTree, 2])
  mkdirSync(join(dir, 'sub'))
  assert.deepEqual(sizeOf(join(dir, 'sub')), [startTree, 2], 'from a subfolder')
  assert.deepEqual(sizeOf(dir, '--base-tree', older), [older, 3], 'the caller names the base')
  const unusable = { 'an edited run': JSON.stringify({ ...JSON.parse(sealed(run)), start_tree: older }), 'another kind': sealed({ ...run, kind: 'state' }), 'no tree id': sealed({ ...run, start_tree: 'HEAD' }), 'no JSON': 'not json', 'no record': 'null' }
  for (const [what, text] of Object.entries(unusable)) {
    write(dir, '.kit/run.json', text)
    assert.deepEqual(sizeOf(dir), [null, null], what)
  }
  assert.equal(existsSync(join(dir, '.team', 'gaps')), false, 'a run file it cannot use is no error of the build')
}))

const EMPTY_REPO_TREES = { sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904', sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321' }

// wrong implementation: SHA-1 for every repository, so in a SHA-256 one git has no such tree and no packet can be listed
test('the empty tree\'s id is worked out in the hash of the tree it is compared with, and a packet of a SHA-256 repository builds', () => withTemp(root => {
  for (const [hash, id] of Object.entries(EMPTY_REPO_TREES)) assert.equal(emptyTree(id), id, hash)
  const dir = join(root, 'sha256')
  execFileSync('git', ['init', '-q', '--object-format=sha256', dir], { stdio: ['ignore', 'pipe', 'pipe'] })
  appendFileSync(join(dir, '.git', 'info', 'exclude'), '\n.team/\n')
  write(dir, 'src/a.mjs', 'export const a = 1\n')
  const { manifest, dir: packetDir, labels } = buildPacket(dir, { job: JOB })
  assert.match(manifest.tree, /^git-tree:[0-9a-f]{64}$/)
  assert.deepEqual([manifest.files.map(file => file.path), packetFiles(packetDir), labels], [['src/a.mjs'], ['src/a.mjs'], []])
}))

// wrong implementation: the home folder's own .git taken for the checkout of everything below it, so a build copies the whole home folder; the home folder
// itself, or a repository of its own below it, told to be outside git; or a home folder that a project's settings chose
test('below a home folder that is a repository a build is outside git; in the home itself and in a repository there it is not', () => withTemp(root => {
  const { dir: home } = newRepo(root, false, { name: 'home' })
  write(home, 'notes/a.txt', 'a\n')
  const { dir: project } = newRepo(home, false, { name: 'project' })
  write(project, 'src/a.txt', 'a\n')
  const build = dir => cli(['build', dir], { cwd: root, env: { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_PROJECT_DIR: root } })
  const below = build(join(home, 'notes'))
  assert.equal(below.status, 1)
  assert.equal(below.stderr, 'packet: the folder is not inside a git checkout; outside git, start the reviewer without a Packet line\n')
  assert.equal(onlyGap(join(home, 'notes')).code, 'not_a_repo')
  assert.equal(existsSync(join(home, '.team')), false)
  const inProject = build(join(project, 'src'))
  assert.deepEqual([inProject.status, packetFiles(JSON.parse(inProject.stdout).dir)], [0, ['src/a.txt']])
  rmSync(project, { recursive: true }) // git cannot add a repository with no commit
  for (const settings of [join(home, 'notes'), home]) {
    write(settings, '.claude/settings.json', JSON.stringify({ env: { [process.platform === 'win32' ? 'UserProfile' : 'HOME']: home } }))
    assert.equal(build(join(home, 'notes')).status, 0, settings)
    rmSync(join(settings, '.claude'), { recursive: true })
  }
  assert.equal(build(home).status, 0, 'the home folder itself')
}))

const POINTER = 'version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 1\n'
// A repository whose *.big files git stores as LFS pointers and smudge writes out in a checkout; read by git's own sh.
function lfsRepo(root, name, smudge) {
  const { dir, git } = newRepo(root, false, { name })
  git('config', 'filter.big.clean', `cat >/dev/null; printf '${POINTER.replaceAll('\n', '\\n')}'`)
  git('config', 'filter.big.smudge', smudge)
  git('config', 'filter.big.required', 'true')
  write(dir, '.gitattributes', '*.big filter=big\n')
  write(dir, 'data.big', 'the content\n')
  write(dir, 'plain.txt', 'p\n')
  return dir
}

// wrong implementation: git archive run with GIT_LFS_SKIP_SMUDGE=1 at once, so the reviewer gets a pointer in place of a file that is there; or a pointer
// left in place of a file with no word, so the kit counts the file as seen
test('an LFS file is in the packet with its content; when git cannot get that, its pointer is, labelled packet_file_missing', () => withTemp(root => {
  const withContent = lfsRepo(root, 'content', 'cat >/dev/null; echo the content')
  const whole = buildPacket(withContent, { job: JOB })
  assert.equal(readFileSync(join(whole.dir, 'data.big'), 'utf8'), 'the content\n')
  assert.deepEqual(whole.labels, [{ label: 'packet_bytes_mismatch', path: 'data.big' }])
  const lost = lfsRepo(root, 'lost', 'if [ "$GIT_LFS_SKIP_SMUDGE" = 1 ]; then cat; else exit 1; fi')
  const { dir, labels } = buildPacket(lost, { job: JOB })
  assert.deepEqual([packetFiles(dir), readFileSync(join(dir, 'data.big'), 'utf8')], [['.gitattributes', 'data.big', 'plain.txt'], POINTER])
  assert.deepEqual(labels, [{ label: 'packet_file_missing', path: 'data.big' }])
}))

// wrong implementation: the exit code alone, so nobody can tell what to put right
test('the message of a git command that failed has git\'s own reason', () => withTemp(root => {
  const dir = lfsRepo(root, 'broken', 'exit 1')
  assert.throws(() => buildPacket(dir, { job: JOB }), err => {
    assert.equal(err.code, 'git_failed')
    assert.match(err.message, /^git archive failed with exit 128: (?:error|fatal): [^\n]*filter[^\n]*$/)
    return true
  })
}))

// wrong implementation: each packet file read whole to be hashed, which Node refuses above 2 GiB
test('the files of a packet are hashed a chunk at a time, so one of any size does not stop the build', t => withTemp(root => {
  const { dir } = newRepo(root, false)
  write(dir, 'large.bin', Buffer.alloc(3 * 1024 * 1024 + 1, 7))
  const original = fs.readFileSync // the named import follows the stub
  t.mock.method(fs, 'readFileSync', (path, ...rest) => {
    if (String(path).includes(`${JOB}`)) throw Object.assign(new RangeError('too large'), { code: 'ERR_FS_FILE_TOO_LARGE' })
    return original(path, ...rest)
  })
  syncBuiltinESMExports()
  try {
    const { labels, manifest } = buildPacket(dir, { job: JOB })
    assert.deepEqual([labels, manifest.size.tokens_est], [[], Math.floor((3 * 1024 * 1024 + 1) / 4)])
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
}))

// wrong implementation: .team/tmp/ left to the exclude file that session start writes, so in a checkout no session started in git lists the packets as new
// files; the file written only by the build that makes the folder, which a section's own scratch folder has made before; one that is there replaced; or one
// written through a link, where it hides somebody's own folder from git; or the .gitignore alone, which ripgrep and Claude Code's Grep obey in every folder
// below it, so a reviewer that searches its packet finds nothing
test('a build gives .team/tmp a .gitignore that hides all of it, and an .ignore for searches, unless it has them or is behind a link', () => withTemp(root => {
  const { dir, git } = newRepo(root, false, { ignoreTeam: false })
  write(dir, 'a.txt', 'a\n')
  commitAll(git)
  write(dir, '.team/tmp/backend/notes.txt', 'n\n')
  const file = join(dir, '.team', 'tmp', '.gitignore')
  buildPacket(dir, { job: JOB })
  assert.equal(readFileSync(file, 'utf8'), '*\n')
  assert.equal(readFileSync(join(dir, '.team', 'tmp', '.ignore'), 'utf8'), '!*\n')
  assert.equal(git('status', '--porcelain'), '')
  writeFileSync(file, '# mine\n')
  buildPacket(dir, { job: JOB })
  assert.equal(readFileSync(file, 'utf8'), '# mine\n')
  const { dir: linked } = newRepo(root, false, { name: 'linked' })
  write(linked, '.team/keep.txt', 'k\n')
  mkdirSync(join(root, 'elsewhere'))
  symlinkSync(join(root, 'elsewhere'), join(linked, '.team', 'tmp'), 'junction')
  buildPacket(linked, { job: JOB })
  assert.deepEqual(readdirSync(join(root, 'elsewhere')), [JOB])
  const { dir: linkedTeam } = newRepo(root, false, { name: 'linked-team' })
  write(linkedTeam, 'a.txt', 'a\n')
  mkdirSync(join(root, 'shared'))
  symlinkSync(join(root, 'shared'), join(linkedTeam, '.team'), 'junction')
  buildPacket(linkedTeam, { job: JOB })
  assert.deepEqual(readdirSync(join(root, 'shared', 'tmp')), [JOB], 'a .team that is a link')
}))

test('packet.mjs imports only node: modules and ./digest.mjs, nothing from other hook code or bench/', () => {
  const src = readFileSync(PACKET, 'utf8')
  const specifiers = [...src.matchAll(/^\s*(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]|^\s*import\s*['"]([^'"]+)['"]/gm)].map(m => m[1] ?? m[2])
  assert.ok(specifiers.length > 0)
  for (const specifier of specifiers) assert.ok(specifier.startsWith('node:') || specifier === './digest.mjs', specifier)
  assert.doesNotMatch(src, /\bimport\s*\(|\brequire\s*\(|createRequire|bench\//)
})
