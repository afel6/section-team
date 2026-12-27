import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import childProcess, { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { bindCard, makeCard, readMade, saveMade, shortId } from '../hooks/lib/card.mjs'
import { treeId, verifyRecord } from '../hooks/lib/digest.mjs'
import { recordHandback } from '../hooks/lib/handback-diff.mjs'
import { PACKET_AREA_PATHSPEC, buildPacket } from '../hooks/lib/packet.mjs'
import { baseOf } from '../scripts/card.mjs'
import { writeSession } from './session-layout.mjs'

// The reviewed field of a builder's hand-back record: for each checkout its reviewer calls cited, the packet the newest of them cited, and the paths a
// packet holds that differ between that packet's tree and the tree handed back. No such path means the reviewed code is the handed-back code.

delete process.env.CLAUDE_PROJECT_DIR
delete process.env.SECTION_TEAM_PLAN_FILE

const JOB = 'J-20261223T120000Z-facade'
const SESSION = 'sid-reviewed'
const AGENT = 'afacade000000001'
const BACKEND = 'section-team:backend'
const REVIEWER = 'section-team:reviewer'
const PLAN = `# Plan v0: ${JOB}

## Area slices and path leases
| Slice | Head | Lease | R |
|---|---|---|---|
| S2 API | backend | \`src/**\` | R2 |
`

const made = []
after(() => { for (const dir of made) rmSync(dir, { recursive: true, force: true }) })
const tempDir = () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ct-reviewed-')))
  made.push(dir)
  return dir
}
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=reviewed', '-c', 'user.email=reviewed@local', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const put = (dir, path, text = `${path}\n`) => {
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text)
}

// A repository with one commit, the head's card bound to it, and work not committed yet: { dir, home, logs }.
function working({ card: withCard = true } = {}) {
  const [dir, home, logs] = [tempDir(), tempDir(), tempDir()]
  git(dir, 'init', '-q')
  for (const path of ['src/a.mjs', 'src/b.mjs', 'src/gone.mjs', 'README.md']) put(dir, path)
  put(dir, `.team/plans/${JOB}.md`, PLAN)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'start')
  if (withCard) {
    const { baseTree, checkout } = baseOf(dir)
    const { card } = makeCard(PLAN, `${JOB}/S2`, { baseTree })
    saveMade(home, card, checkout)
    bindCard(home, event(dir, logs), readMade(home, shortId(card)))
  }
  put(dir, 'src/a.mjs', 'work\n')
  return { dir, home, logs }
}
const event = (dir, logs, agent_type = BACKEND) => ({ session_id: SESSION, transcript_path: join(logs, `${SESSION}.jsonl`), agent_id: AGENT, agent_type, cwd: dir, tool_name: 'SubagentHandback' })
// The packet a head cites: { packet (its manifest id), tree, line (the prompt line) }.
function packetOf(dir, slice = 'S2') {
  const { id, manifest, dir: folder } = buildPacket(dir, { job: JOB, slice })
  return { packet: id, tree: manifest.tree, line: `Packet: ${folder} ${manifest.tree} ${id}` }
}

const REPORT = `## REPORT · backend · 2026-12-23 12:00\nStatus: partial\nJob: api\nChanged: src/a.mjs\n`
let calls = 0
// The rows of one Agent call and its result, as the head's transcript holds them.
function agentCall(prompt, { type = REVIEWER, name = 'Agent', refused = false } = {}) {
  const id = `toolu_r${++calls}`
  return [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: { subagent_type: type, prompt } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: refused ? 'refused' : 'Overall: 9/10', ...(refused ? { is_error: true } : {}) }] } },
  ]
}
function recordOf({ dir, home, logs }, rows, agent_type = BACKEND) {
  writeSession(logs, SESSION, { [AGENT]: { type: agent_type, rows: [{ type: 'user', message: { role: 'user', content: 'job' } }, ...rows] } })
  const { record } = recordHandback(event(dir, logs, agent_type), { trigger: 'handback', report: REPORT, env: {}, home, gitBudgetMs: 60_000 })
  assert.ok(verifyRecord(record))
  return record
}
const reviewGap = record => record.gaps.includes('reviewed-diff-failed')
// One entry of reviewed: a packet of the record's own checkout, unless another is named.
const reviewOf = ({ packet, tree }, changed_after, checkout = null) => ({ checkout, packet, tree, changed_after })
const shown = path => path.split(sep).join('/')

// wrong implementation: the two tree ids compared alone (a note under .team/ or an agent instruction file, which no packet holds, then
// reads as code changed after the review), or a yes or no in place of the paths
test('changed_after is empty when what a packet holds is as it was reviewed, and names each path that is not, sorted', () => {
  const at = working()
  const cited = packetOf(at.dir)
  const rows = agentCall(`Grade it.\n${cited.line}\nThe spec is the job.`)
  for (const path of ['.team/notes/n.md', '.kit/run.json', 'CLAUDE.md', 'docs/AGENTS.md', '.claude/rules/x.md']) put(at.dir, path)
  const same = recordOf(at, rows)
  assert.notEqual(same.trees.end, cited.tree)
  assert.deepEqual(same.reviewed, [reviewOf(cited, [])])
  assert.equal(reviewGap(same), false)
  put(at.dir, 'src/b.mjs', 'after the review\n')
  put(at.dir, 'src/a new file.mjs')
  put(at.dir, 'src/\u00e9t\u00e9.mjs')
  unlinkSync(join(at.dir, 'src', 'gone.mjs'))
  assert.deepEqual(recordOf(at, rows).reviewed, [reviewOf(cited, ['src/a new file.mjs', 'src/b.mjs', 'src/gone.mjs', 'src/\u00e9t\u00e9.mjs'])])
})

// wrong implementation: the first reviewer call, any Agent call with a Packet line (a coder told where the packet is), or a call that was
// refused and so started no reviewer
test('the last reviewer call of a checkout with a readable Packet line counts, the kit\'s reviewer and the Task tool too', () => {
  const at = working()
  const first = packetOf(at.dir, 'S1')
  put(at.dir, 'src/b.mjs', 'the fixes\n')
  const last = packetOf(at.dir, 'S2')
  const reviewed = [reviewOf(last, [])]
  const both = [...agentCall(first.line), ...agentCall(`Again.\n${last.line}`)]
  assert.deepEqual(recordOf(at, both).reviewed, reviewed)
  assert.deepEqual(recordOf(at, [...agentCall(first.line), ...agentCall(last.line, { type: 'kit:reviewer', name: 'Task' })]).reviewed, reviewed)
  const passedOver = [
    agentCall('Packet: no folder and no ids'), agentCall(`${first.line}\n${first.line}`), agentCall('Grade it again.'),
    agentCall(first.line, { type: 'section-team:coder' }), agentCall(first.line, { refused: true }),
  ]
  assert.deepEqual(recordOf(at, [...both, ...passedOver.flat()]).reviewed, reviewed)
  assert.deepEqual(recordOf(at, agentCall(first.line)).reviewed, [reviewOf(first, ['src/b.mjs'])])
})

// wrong implementation: the last review alone, so the record hides that one repository of a job was never seen in its last form; the tree of another
// repository compared with this one's, which are the same here although nothing of this checkout was read; or a second checkout of this repository, whose
// trees it does hold, taken for another repository
test('each cited checkout has its newest review: another repository is named and not compared, another checkout of this one is named and compared', () => {
  const at = working()
  const other = tempDir()
  cpSync(at.dir, other, { recursive: true })
  const linked = join(tempDir(), 'linked')
  git(at.dir, 'worktree', 'add', '-q', '--detach', linked)
  put(linked, 'src/a.mjs', 'work\n')
  put(linked, 'src/b.mjs', 'in the linked one\n')
  const [own, foreign, second] = [packetOf(at.dir), packetOf(other), packetOf(linked)]
  assert.equal(foreign.tree, own.tree)
  const { reviewed, gaps } = recordOf(at, [packetOf(at.dir, 'S1'), foreign, second, own].flatMap(cited => agentCall(cited.line)))
  assert.deepEqual(reviewed, [reviewOf(foreign, null, shown(other)), reviewOf(second, ['src/b.mjs'], shown(linked)), reviewOf(own, [])], String(gaps))
})

// wrong implementation: a review with no packet left out, so the record shows an older one as the last word; or one that names a tree nobody built
test('a review whose build gave no packet has neither packet nor tree in the record', () => {
  const at = working()
  const none = `Packet: none ${join(at.dir, '.team', 'gaps', 'packet', `${'1'.repeat(64)}.json`)} jcs-sha256:${'1'.repeat(64)}`
  const record = recordOf(at, [...agentCall(packetOf(at.dir).line), ...agentCall(none)])
  assert.deepEqual([record.reviewed, reviewGap(record)], [[reviewOf({ packet: null, tree: null }, null)], false])
})

// wrong implementation: a check that reads the name of every part before it asks whether the part is a tool call, so an empty part throws and the record
// holds nothing but the error; or one that takes a part of another type for a call because it carries the reviewer's name
test('an empty part, or one that is no tool call, beside the reviewer call does not hide it', () => {
  const at = working()
  const cited = packetOf(at.dir)
  const [call, result] = agentCall(cited.line)
  const otherLine = `Packet: ${join(at.dir, 'packet')} git-tree:${'2'.repeat(40)} jcs-sha256:${'1'.repeat(64)}`
  const lookalike = { type: 'text', name: 'Agent', input: { subagent_type: REVIEWER, prompt: otherLine } }
  const { reviewed, gaps } = recordOf(at, [{ ...call, message: { content: [null, 5, ...call.message.content, lookalike] } }, result])
  assert.deepEqual(reviewed, [reviewOf(cited, [])], String(gaps))
})

// wrong implementation: an empty list where nothing was compared, which reads as nothing changed
test('with no reviewer call reviewed is null; with no end tree, or a tree git cannot compare, changed_after is null', () => {
  const at = working()
  const none = recordOf(at, [])
  assert.deepEqual([none.reviewed, reviewGap(none)], [null, false])
  assert.equal(recordOf(at, agentCall('Grade it.')).reviewed, null)

  const unknown = { packet: `jcs-sha256:${'1'.repeat(64)}`, tree: `git-tree:${'2'.repeat(40)}` } // a tree this repository does not hold
  const lost = recordOf(at, agentCall(`Packet: ${join(at.dir, 'packet')} ${unknown.tree} ${unknown.packet}`))
  assert.deepEqual([lost.reviewed, reviewGap(lost)], [[reviewOf(unknown, null)], true])
  assert.notEqual(lost.trees.end, null)

  const cardless = working({ card: false })
  const cited = packetOf(cardless.dir)
  const endless = recordOf(cardless, agentCall(cited.line))
  assert.deepEqual([endless.trees.end, endless.reviewed, reviewGap(endless)], [null, [reviewOf(cited, null)], false])
})

// wrong implementation: the field on every record, so a coder that called a reviewer, or a reviewer itself, reads as a reviewed head
test("a helper's, a reviewer's and an advisor's record has reviewed null", () => {
  const at = working()
  const rows = agentCall(packetOf(at.dir).line)
  for (const type of ['section-team:coder', REVIEWER, 'section-team:plan-advisor']) {
    const record = recordOf(at, rows, type)
    assert.deepEqual([Object.hasOwn(record, 'reviewed'), record.reviewed], [true, null], type)
  }
})

// wrong implementation: the two trees compared by git although their ids are equal, which costs every clean hand-back a git call
test('no git call compares the trees when the reviewed tree is the handed-back tree', t => {
  const at = working()
  const { line, tree } = packetOf(at.dir)
  assert.equal(treeId(at.dir, { exclude: [PACKET_AREA_PATHSPEC] }), tree)
  const original = childProcess.execFileSync // the named imports follow the stub
  let diffs = 0
  t.mock.method(childProcess, 'execFileSync', (...args) => {
    if (args[1].includes('diff-tree')) diffs++
    return original(...args)
  })
  syncBuiltinESMExports()
  const count = rows => {
    diffs = 0
    const { reviewed } = recordOf(at, rows)
    return [reviewed?.[0].changed_after ?? null, diffs]
  }
  try {
    const [, without] = count([])
    assert.equal(without, 1, 'the stub sees the record\'s own diff')
    // The first record is a file under .team/, so the tree is no longer the one reviewed; without the records it is.
    rmSync(join(at.dir, '.team', 'records'), { recursive: true })
    assert.deepEqual(count(agentCall(line)), [[], without])
    assert.deepEqual(count(agentCall(line)), [[], without + 1], 'the ids differ by the record itself')
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})
