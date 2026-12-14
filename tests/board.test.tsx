import { test, expect } from 'claude-code/testing'
import { boardModel } from '../hooks/board-model.mjs'
import { UNREADABLE_LINE } from '../hooks/lib/names.mjs'
import { register } from '../hooks/register'
import { BAND, COMMAND, DRIVE, HOME, MINUTE, mountStrip, OTHER, PROJECT, PROMPT, SECTION, type Sketch, slashes, START, STATUS_DIR, T0, world } from './board-world'

const DATA = boardModel({
  agents: [
    { id: '1', type: 'section-team:frontend', status: 'running', description: 'login form' },
    { id: '2', type: 'section-team:backend', status: 'completed', description: 'api' },
    { id: '3', type: 'section-team:devops', status: 'failed', description: 'docker' },
  ],
  reports: { backend: { status: 'done', job: '/api/login + JWT', helpers: 'sonnet ×2' } },
  request: 'add login',
  lastSummary: '14:02',
})
const PROPS = { title: 'Team Board', isFocused: false, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 40 } }

for (const surface of ['terminal', 'desktop'] as const) {
  test(`board draws every section on ${surface}`, async ($, on) => {
    // The test's `$` has no `state` noun, so the stored board is answered beneath the plugin.
    on('state.get', { plugin: 'section-team', key: 'board' }, async () => ({ value: { value: DATA, version: 1 } }))
    const ui = await $.ui.mount({ plugin: 'section-team', surface, component: 'Pane', requestId: 'team-board', props: PROPS as never })
    expect((await ui.find({ key: 'supervisor' }))?.text).toContain('Task: add login')
    expect((await ui.find({ key: 'card-frontend' }))?.text).toContain('Running · login form')
    expect((await ui.find({ key: 'card-backend' }))?.text).toContain('Done · /api/login + JWT')
    expect((await ui.find({ key: 'card-devops' }))?.text).toContain('Problem')
    // Sections nobody woke fold into one line instead of a card each.
    expect(await ui.find({ key: 'card-mobile' })).toBeUndefined()
    expect(await ui.find({ key: 'card-ai-engineer' })).toBeUndefined()
    expect((await ui.find({ key: 'asleep' }))?.text).toBe('10 asleep')
  })
}

test('the legend wraps in a narrow pane, so no state is cut off', async ($, on) => {
  on('state.get', { plugin: 'section-team', key: 'board' }, async () => ({ value: { value: DATA, version: 1 } }))
  const ui = await $.ui.mount({ plugin: 'section-team', surface: 'desktop', component: 'Pane', requestId: 'team-board', props: { ...PROPS, bodyColumns: 30 } as never })
  const legend = await ui.find({ key: 'legend' })
  expect(legend?.props.flexWrap).toBe('wrap')
  for (const state of ['running', 'waiting', 'done', 'problem', 'asleep']) expect(legend?.text).toContain(`● ${state}`)
})

test('the poll turns agents, saved reports and the request into cards, and only /team opens the pane', async ($, on) => {
  const { clock, seen } = world(on)

  await $.session.start(START)
  expect(seen.opened).toEqual([])
  await $.prompt.submit({ ...PROMPT, text: '/team\nadd login\nmore detail' })
  await $.agent.spawn(OTHER)
  await $.agent.spawn(SECTION)
  expect(seen.opened).toEqual([])
  expect(await $.command.run({ ...COMMAND, command: 'team' })).toEqual({ text: 'Team Board opened.' })
  expect(seen.opened).toEqual(['team-board'])

  await clock.advance(1000)
  expect(seen.listed).toMatch(new RegExp(String.raw`^${DRIVE}[\\/]proj[\\/]\.team[\\/]reports[\\/]\d{4}-\d{2}-\d{2}$`))
  const ui = await $.ui.mount({ plugin: 'section-team', surface: 'terminal', component: 'Pane', requestId: 'team-board', props: PROPS as never })
  expect((await ui.find({ key: 'supervisor' }))?.text).toContain('Task: add login')
  expect((await ui.find({ key: 'supervisor' }))?.text).toContain('last summary 14:02')
  expect((await ui.find({ key: 'card-frontend' }))?.text).toContain('Running · login form')
  expect((await ui.find({ key: 'card-backend' }))?.text).toContain('Done · /api/login + JWT')
  // The report's "Helpers used" line gives way to the live helpers line, which is empty without spawns.
  expect((await ui.find({ key: 'card-backend' }))?.text).not.toContain('sonnet ×2')
})

// Intentionally replaces "a session that never uses the team never polls or runs git" (user decision 2026-10-12, spec §9.3).
test('session.start alone starts the poll but opens no pane: waiting for /team or a section spawn is intentionally removed', async ($, on) => {
  const { clock, seen } = world(on)

  await $.session.start(START)
  expect(seen.opened).toEqual([])
  expect(seen.agentList).toBe(0)
  expect(seen.runs).toEqual([])

  await clock.advance(1000)
  expect(seen.agentList).toBe(1)
  expect(seen.runs).toHaveLength(1)
  expect(seen.opened).toEqual([])
})

test('two session.start events leave one poll: exactly one agent.list per tick', async ($, on) => {
  const { clock, seen } = world(on)

  await $.session.start(START)
  await $.session.start(START)
  await clock.advance(1000)
  expect(seen.agentList).toBe(1)
  await clock.advance(1000)
  expect(seen.agentList).toBe(2)
})

const MODE_PATH = `${PROJECT}/.team/mode.json`

test('a tick still running when the next one is due makes that one skip, so ticks never overlap', async ($, on) => {
  const { clock, seen } = world(on)
  seen.disk[MODE_PATH] = '{"mode":"max"}'

  await $.session.start(START)
  await clock.advance(1000)
  expect(seen.agentList).toBe(1)
  // A slow disk: this tick's mode read answers only on release, three ticks later.
  let release = () => {}
  seen.holdModeRead = new Promise<void>(resolve => { release = resolve })
  await clock.advance(1000)
  expect(seen.agentList).toBe(2)
  await clock.advance(3000)
  expect(seen.agentList).toBe(2)

  release()
  await clock.settle()
  await clock.advance(1000)
  expect(seen.agentList).toBe(3)
})

test('the git root is looked up on the first refresh, not at session.start or /team, with a 5 s limit', async ($, on) => {
  const { clock, seen } = world(on)

  await $.session.start(START)
  expect(seen.runs).toEqual([])
  await $.command.run({ ...COMMAND, command: 'team' })
  expect(seen.runs).toEqual([])
  expect(seen.agentList).toBe(0)

  await clock.advance(1000)
  expect(seen.agentList).toBe(1)
  expect(seen.runs).toHaveLength(1)
  expect(seen.runs[0]!.argv.slice(0, 2)).toEqual(['git', 'rev-parse'])
  expect(seen.runs[0]!.timeoutMs).toBe(5000)

  await clock.advance(1000)
  expect(seen.agentList).toBe(2)
  expect(seen.runs).toHaveLength(1)
})

test('a section spawn and /team after session.start do not add a second poll', async ($, on) => {
  const { clock, seen } = world(on)

  await $.session.start(START)
  await $.agent.spawn(SECTION)
  await $.command.run({ ...COMMAND, command: 'team' })
  await $.agent.spawn(SECTION)
  await clock.advance(1000)
  expect(seen.agentList).toBe(1)
  expect(seen.runs).toHaveLength(1)
})

test('a denied or allowed section spawn after session.start opens nothing and adds no second poll', async ($, on) => {
  const { clock, seen } = world(on)

  await $.session.start(START)
  seen.denySpawn = true
  expect(await $.agent.spawn(SECTION)).toEqual({ deny: 'guard says no' })
  await clock.advance(3000)
  expect(seen.opened).toEqual([])
  expect(seen.agentList).toBe(3)

  seen.denySpawn = false
  await $.agent.spawn(SECTION)
  expect(seen.opened).toEqual([])
  await clock.advance(1000)
  expect(seen.agentList).toBe(4)
})

test('neither session.start nor section spawns open the pane, /team always does', async ($, on) => {
  const { seen } = world(on)

  await $.session.start(START)
  await $.agent.spawn(SECTION)
  await $.agent.spawn({ ...SECTION, subagentType: 'section-team:backend' })
  expect(seen.opened).toEqual([])
  await $.command.run({ ...COMMAND, command: 'team' })
  await $.command.run({ ...COMMAND, command: 'team' })
  expect(seen.opened).toEqual(['team-board', 'team-board'])
})

test('the strip sits above the prompt: idle before anyone wakes, then the sections that are awake', async ($, on) => {
  const { clock } = world(on)

  await $.session.start(START)
  expect((await (await mountStrip($ as never)).find({ key: 'strip' }))?.text).toContain('Team · idle')

  await clock.advance(1000)
  const text = (await (await mountStrip($ as never)).find({ key: 'strip' }))?.text
  expect(text).toContain('Team · ● frontend running · ● backend done · 11 asleep')
})

test('the strip button opens the board, and a survey on the band leaves the band to the engine', async ($, on) => {
  const { clock, seen } = world(on)
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })

  await $.session.start(START)
  await clock.advance(1000)
  const ui = await mountStrip($ as never)
  expect(seen.opened).toEqual([])
  await ui.press({ key: 'open-board' })
  expect(seen.opened).toEqual(['team-board'])

  const survey = await mountStrip($ as never, { ...BAND, hasSurvey: true })
  expect(await survey.find({ key: 'strip' })).toBeUndefined()
})

test('the board pane draws the sections that are awake and folds the rest into one asleep line', async ($, on) => {
  const { clock } = world(on)

  await $.session.start(START)
  await clock.advance(1000)
  const ui = await mountBoard($ as never)
  expect((await ui.find({ key: 'card-frontend' }))?.text).toContain('Running · login form')
  expect(await ui.find({ key: 'card-mobile' })).toBeUndefined()
  expect((await ui.find({ key: 'asleep' }))?.text).toMatch(/\d+ asleep/)
})

test('a second session.start leaves one poll, and a cleared session keeps polling', async ($, on) => {
  const { clock, seen } = world(on)

  await $.session.start(START)
  await $.command.run({ ...COMMAND, command: 'team' })
  await $.session.start(START)
  await $.command.run({ ...COMMAND, command: 'team' })
  await clock.advance(1000)
  expect(seen.agentList).toBe(1)

  // /clear ends the session and no session.start follows: the board must keep refreshing.
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  await clock.advance(1000)
  expect(seen.agentList).toBe(2)
})

test('a failed board write is retried on the next tick and logged once per message, to the debug log only', async ($, on) => {
  const { clock, seen } = world(on)
  let failures = 2
  on('state.set', { plugin: 'section-team', key: 'board' }, async (_$, e, next) => {
    if (failures > 0) {
      failures -= 1
      return { deny: 'disk full' }
    }
    return next(e)
  })

  await $.session.start(START)
  await $.command.run({ ...COMMAND, command: 'team' })
  await clock.advance(1000)
  await clock.advance(1000)
  expect(seen.agentList).toBe(2)
  expect(seen.logs).toHaveLength(1)
  expect(seen.logs[0]!.text).toContain('disk full')
  expect(seen.logs[0]!.to).toBe('debug')

  await clock.advance(1000)
  const ui = await $.ui.mount({ plugin: 'section-team', surface: 'terminal', component: 'Pane', requestId: 'team-board', props: PROPS as never })
  expect((await ui.find({ key: 'card-frontend' }))?.text).toContain('Running · login form')
  expect(seen.logs).toHaveLength(1)
})

const usage = (input: number, output: number, cacheRead: number, cacheCreate: number) =>
  ({ input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheCreate, model: 'claude-opus-5-5' })

// One model step through the plugin's hooks as the engine raises it; the chunks it yields and the result it returns.
async function step($: { turn: { step: (e: never) => AsyncGenerator<unknown, unknown> } }, seen: { stepUsage: unknown }, agentId: string | undefined, stepUsage: unknown) {
  seen.stepUsage = stepUsage
  const stream = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1, ...(agentId ? { agentId } : {}) } as never)
  const chunks: unknown[] = []
  for (;;) {
    const next = await stream.next()
    if (next.done) return { chunks, result: next.value }
    chunks.push(next.value)
  }
}

const TEAM: Sketch[] = [
  { id: 'S1', type: 'section-team:frontend', status: 'running', description: 'login form' },
  { id: 'H1', type: 'general-purpose', status: 'running', description: 'look up', parentId: 'S1' },
  { id: 'X1', type: 'general-purpose', status: 'running', description: 'supervisor helper' },
]
const answerSpawns = (e: { subagentType: string; parentAgentId?: string }) => {
  if (e.parentAgentId === 'S1') return { model: 'claude-haiku-5-5', agentId: 'H1' }
  return e.subagentType.startsWith('section-team:') ? { model: 'claude-opus-5-5', agentId: 'S1' } : { model: 'claude-haiku-5-5', agentId: 'X1' }
}

test('a section card shows its tokens and its helpers by model, the supervisor card the team total', async ($, on) => {
  const { clock, seen } = world(on)
  seen.agents = TEAM
  seen.spawnAnswer = answerSpawns

  await $.session.start(START)
  await $.agent.spawn(SECTION)
  await $.agent.spawn({ ...OTHER, parentAgentId: 'S1', model: 'haiku' } as never)
  await $.agent.spawn(OTHER)
  await step($ as never, seen, 'S1', usage(100, 50, 1000, 200))
  await step($ as never, seen, 'S1', usage(10, 40, 0, 0))
  await step($ as never, seen, 'H1', usage(2000, 500, 3000, 500))
  // Not the section's: the supervisor's own steps and its own helper's.
  await step($ as never, seen, undefined, usage(9000, 900, 0, 0))
  await step($ as never, seen, 'X1', usage(5000, 500, 0, 0))

  await clock.advance(1000)
  const ui = await $.ui.mount({ plugin: 'section-team', surface: 'terminal', component: 'Pane', requestId: 'team-board', props: PROPS as never })
  const frontend = (await ui.find({ key: 'card-frontend' }))?.text
  expect(frontend).toContain('Running · login form')
  expect(frontend).toContain('tokens 7.4k · out 590')
  expect(frontend).toContain('helpers 1 · haiku×1')
  expect((await ui.find({ key: 'supervisor' }))?.text).toContain('team tokens 7.4k · 1 helper')
  expect((await ui.find({ key: 'supervisor' }))?.text).not.toContain('1 helpers')
  const backend = (await ui.find({ key: 'card-backend' }))?.text
  expect(backend).not.toContain('tokens')
  expect(backend).not.toContain('helpers')
})

test('steps pass through untouched, a denied spawn is not counted, a step without usable counts adds nothing', async ($, on) => {
  const { clock, seen } = world(on)
  seen.agents = TEAM
  seen.spawnAnswer = answerSpawns

  await $.session.start(START)
  await $.agent.spawn(SECTION)
  seen.denySpawn = true
  expect(await $.agent.spawn({ ...OTHER, parentAgentId: 'S1' } as never)).toEqual({ deny: 'guard says no' })
  seen.denySpawn = false
  await $.agent.spawn({ ...OTHER, parentAgentId: 'S1' } as never)

  const good = usage(1, 2, 3, 4)
  const first = await step($ as never, seen, 'S1', good)
  expect(first.chunks).toEqual([{ kind: 'text', index: 0, text: 'ok' }])
  expect(first.result).toEqual({ turnId: 't1', index: 0, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: good })
  for (const bad of [null, { ...good, output_tokens: 'lots', input_tokens: undefined, cache_read_input_tokens: null, cache_creation_input_tokens: {} }, { cache_read_input_tokens: Number.NaN }]) {
    const again = await step($ as never, seen, 'S1', bad)
    expect(again.chunks).toEqual(first.chunks)
    expect(again.result).toEqual({ ...first.result as object, usage: bad })
  }

  await clock.advance(1000)
  const ui = await $.ui.mount({ plugin: 'section-team', surface: 'terminal', component: 'Pane', requestId: 'team-board', props: PROPS as never })
  const frontend = (await ui.find({ key: 'card-frontend' }))?.text
  expect(frontend).toContain('tokens 10 · out 2')
  expect(frontend).toContain('helpers 1 · haiku×1')
  expect(frontend).not.toContain('NaN')
})

const mountBoard = ($: { ui: { mount: (t: never) => Promise<{ find: (q: { key: string }) => Promise<{ text: string } | undefined>; unmount: () => Promise<void> }> } }) =>
  $.ui.mount({ plugin: 'section-team', surface: 'terminal', component: 'Pane', requestId: 'team-board', props: PROPS } as never)

// Counts something worth resetting: a request, a section, one helper, and steps of both.
async function work($: never, seen: never) {
  await ($ as { prompt: { submit: (e: never) => Promise<unknown> } }).prompt.submit({ text: 'add login' } as never)
  await ($ as { agent: { spawn: (e: never) => Promise<unknown> } }).agent.spawn(SECTION as never)
  await ($ as { agent: { spawn: (e: never) => Promise<unknown> } }).agent.spawn({ ...OTHER, parentAgentId: 'S1' } as never)
  await step($, seen, 'S1', usage(100, 50, 0, 0))
  await step($, seen, 'H1', usage(1, 2, 3, 4))
}

test('a /clear starts the counts again, keeps the poll alive, and the next steps are counted from zero', async ($, on) => {
  const { clock, seen } = world(on)
  seen.agents = TEAM
  seen.spawnAnswer = answerSpawns

  await $.session.start(START)
  await work($ as never, seen as never)
  await clock.advance(1000)
  let ui = await mountBoard($ as never)
  expect((await ui.find({ key: 'card-frontend' }))?.text).toContain('tokens 160 · out 52')
  expect((await ui.find({ key: 'card-frontend' }))?.text).toContain('helpers 1 · haiku×1')
  expect((await ui.find({ key: 'supervisor' }))?.text).toContain('Task: add login')

  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  const listed = seen.agentList
  await clock.advance(1000)
  expect(seen.agentList).toBe(listed + 1)
  await ui.unmount()
  ui = await mountBoard($ as never)
  const cleared = (await ui.find({ key: 'card-frontend' }))?.text
  expect(cleared).toContain('Running · login form')
  expect(cleared).not.toContain('tokens')
  expect(cleared).not.toContain('helpers')
  expect((await ui.find({ key: 'supervisor' }))?.text).not.toContain('team tokens')
  expect((await ui.find({ key: 'supervisor' }))?.text).toContain('Waiting for your next request')

  await step($ as never, seen, 'S1', usage(7, 3, 0, 0))
  await clock.advance(1000)
  expect(seen.agentList).toBe(listed + 2)
  await ui.unmount()
  ui = await mountBoard($ as never)
  expect((await ui.find({ key: 'card-frontend' }))?.text).toContain('tokens 10 · out 3')
  expect((await ui.find({ key: 'card-frontend' }))?.text).not.toContain('helpers')
})

test('a session that ends for any other reason keeps its counts, a new session.start resets them', async ($, on) => {
  const { clock, seen } = world(on)
  seen.agents = TEAM
  seen.spawnAnswer = answerSpawns

  await $.session.start(START)
  await work($ as never, seen as never)
  await $.session.end({ reason: 'other', sessionId: 's1', resume: { id: 's1' } })
  await clock.advance(1000)
  let ui = await mountBoard($ as never)
  expect((await ui.find({ key: 'card-frontend' }))?.text).toContain('tokens 160 · out 52')
  expect((await ui.find({ key: 'supervisor' }))?.text).toContain('Task: add login')

  await $.session.start(START)
  await clock.advance(1000)
  await ui.unmount()
  ui = await mountBoard($ as never)
  const restarted = (await ui.find({ key: 'card-frontend' }))?.text
  expect(restarted).not.toContain('tokens')
  expect(restarted).not.toContain('helpers')
})

const IDLE_TEAM: Sketch[] = [{ id: '2', type: 'section-team:backend', status: 'completed', description: 'api' }]
const TURN_DONE = { answer: 'ok', durationMs: 5, isAborted: false, reason: 'answer' } as const
const statusOf = (seen: { writes: { path: string; text: string }[] }, id: string) => seen.writes.filter(w => w.path === `${STATUS_DIR}/${id}.json`).map(w => JSON.parse(w.text))

test('a session writes its status file: working while its turn runs, needs-you once the turn completes', async ($, on) => {
  const { clock, seen } = world(on)
  seen.agents = IDLE_TEAM

  await $.session.start(START)
  await $.prompt.submit({ ...PROMPT, text: 'add login\nthe second line stays out of the file' })
  await $.turn.start({ text: 'add login', turnId: 't1' })
  await clock.advance(1000)
  expect(seen.writes).toHaveLength(1)
  expect(seen.writes[0]!.text).not.toContain('second line')
  expect(statusOf(seen, 's1')[0]).toEqual({
    sessionId: 's1', cwd: PROJECT, project: 'proj', request: 'add login', state: 'working',
    sections: [{ id: 'backend', state: 'done' }], helpers: 0, tokens: 0, startedAt: 1000, updatedAt: 1000, ended: false,
  })

  // A helper's turn is not the chat's turn: it neither starts nor ends it.
  await $.turn.start({ text: 'look up', turnId: 't2', agentId: 'H1' })
  await $.turn.complete({ ...TURN_DONE, turnId: 't2', agentId: 'H1' })
  await clock.advance(1000)
  expect(statusOf(seen, 's1')).toHaveLength(1)

  await $.turn.complete({ ...TURN_DONE, turnId: 't1' })
  await clock.advance(1000)
  expect(statusOf(seen, 's1')).toHaveLength(2)
  expect(statusOf(seen, 's1')[1].state).toBe('needs-you')
  expect(statusOf(seen, 's1')[1].startedAt).toBe(1000)
})

test('a busy section keeps the session working even with no turn running', async ($, on) => {
  const { clock, seen } = world(on)

  await $.session.start(START)
  await clock.advance(1000)
  expect(statusOf(seen, 's1')[0].state).toBe('working')
  expect(statusOf(seen, 's1')[0].sections).toEqual([{ id: 'frontend', state: 'running' }, { id: 'backend', state: 'done' }])
})

test('a working session is not rewritten while its status is unchanged, then a heartbeat after 60 s', async ($, on) => {
  const { clock, seen } = world(on)

  await $.session.start(START)
  await clock.advance(1000)
  expect(statusOf(seen, 's1')[0].state).toBe('working')
  expect(seen.writes).toHaveLength(1)
  await clock.advance(59000)
  expect(seen.writes).toHaveLength(1)
  await clock.advance(1000)
  expect(seen.writes).toHaveLength(2)
  expect(statusOf(seen, 's1')[1].updatedAt).toBe(61000)
  expect(statusOf(seen, 's1')[1].startedAt).toBe(1000)
})

test('a session waiting for you is written once and never heartbeats, so its updatedAt freezes and the dashboard can age it to idle', async ($, on) => {
  const { clock, seen } = world(on)
  seen.agents = IDLE_TEAM

  await $.session.start(START)
  await clock.advance(1000)
  expect(statusOf(seen, 's1')).toHaveLength(1)
  expect(statusOf(seen, 's1')[0].state).toBe('needs-you')
  await clock.advance(120000)
  expect(statusOf(seen, 's1')).toHaveLength(1)
  expect(statusOf(seen, 's1')[0].updatedAt).toBe(1000)
})

test('a /clear marks the old file ended, and the next write uses the new session id', async ($, on) => {
  const { clock, seen } = world(on)
  seen.agents = IDLE_TEAM

  await $.session.start(START)
  await $.prompt.submit({ ...PROMPT, text: 'add login' })
  await clock.advance(1000)
  expect(statusOf(seen, 's1')).toHaveLength(1)

  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  expect(statusOf(seen, 's1')).toHaveLength(2)
  expect(statusOf(seen, 's1')[1]).toMatchObject({ sessionId: 's1', ended: true, request: 'add login' })

  seen.sessionId = 's2'
  await clock.advance(1000)
  expect(statusOf(seen, 's1')).toHaveLength(2)
  expect(statusOf(seen, 's2')).toHaveLength(1)
  expect(statusOf(seen, 's2')[0]).toMatchObject({ sessionId: 's2', ended: false, request: '', startedAt: 2000 })
})

test('a tick that still answers the old session id after the session ended does not un-end its file', async ($, on) => {
  const { clock, seen } = world(on)
  seen.agents = IDLE_TEAM

  await $.session.start(START)
  await clock.advance(1000)
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  expect(statusOf(seen, 's1')).toHaveLength(2)

  // The id has not switched yet: ticks go on asking for 's1', through a whole heartbeat and beyond.
  await clock.advance(70000)
  expect(statusOf(seen, 's1')).toHaveLength(2)
  expect(statusOf(seen, 's1')[1].ended).toBe(true)
})

test('an ended session id is written again once the chat comes back to it', async ($, on) => {
  const { clock, seen } = world(on)
  seen.agents = IDLE_TEAM

  await $.session.start(START)
  await clock.advance(1000)
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  seen.sessionId = 's2'
  await clock.advance(1000)
  expect(statusOf(seen, 's2')).toHaveLength(1)

  seen.sessionId = 's1'
  await clock.advance(1000)
  expect(statusOf(seen, 's1')).toHaveLength(3)
  expect(statusOf(seen, 's1')[2].ended).toBe(false)
})

test('any other session end marks the file ended too', async ($, on) => {
  const { clock, seen } = world(on)

  await $.session.start(START)
  await clock.advance(1000)
  await $.session.end({ reason: 'other', sessionId: 's1', resume: { id: 's1' } })
  expect(statusOf(seen, 's1').at(-1)?.ended).toBe(true)
})

test('with no USERPROFILE or HOME nothing is written and nothing is logged', async ($, on) => {
  const { clock, seen } = world(on)
  seen.env = {}

  await $.session.start(START)
  await $.prompt.submit({ ...PROMPT, text: 'add login' })
  await clock.advance(3000)
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } })
  await clock.advance(1000)
  expect(seen.writes).toEqual([])
  expect(seen.logs).toEqual([])
  expect(seen.agentList).toBe(4)
})

test('HOME serves when USERPROFILE is unset or empty', async ($, on) => {
  const { clock, seen } = world(on)
  seen.env = { USERPROFILE: '', HOME: `${DRIVE}/Users/h` }

  await $.session.start(START)
  await clock.advance(1000)
  expect(seen.writes.map(w => w.path)).toEqual([`${DRIVE}/Users/h/.claude/section-team/sessions/s1.json`])
})

for (const [platform, os, home] of [['linux', undefined, 'h'], ['macos', undefined, 'h'], ['wsl', undefined, 'h'], ['windows', 'Windows_NT', 'u']] as const) {
  test(`with both USERPROFILE and HOME set, the status file goes under ${home === 'h' ? 'HOME' : 'USERPROFILE'} on ${platform}, as os.homedir() reads it`, async ($, on) => {
    const { clock, seen } = world(on)
    seen.env = { OS: os, USERPROFILE: `${DRIVE}/Users/u`, HOME: `${DRIVE}/Users/h` }
    await $.session.start(START)
    await clock.advance(1000)
    expect(seen.writes.map(w => w.path)).toEqual([`${DRIVE}/Users/${home}/.claude/section-team/sessions/s1.json`])
  })
}

test('a failed status write is retried on the next tick, logged once to the debug log, and never holds the board back', async ($, on) => {
  const { clock, seen } = world(on)
  seen.denyWrite = 'disk full'

  await $.session.start(START)
  await clock.advance(1000)
  await clock.advance(1000)
  expect(seen.writes).toEqual([])
  expect(seen.logs).toHaveLength(1)
  expect(seen.logs[0]!.text).toContain('disk full')
  expect(seen.logs[0]!.to).toBe('debug')
  const ui = await mountBoard($ as never)
  expect((await ui.find({ key: 'card-frontend' }))?.text).toContain('Running · login form')

  seen.denyWrite = undefined
  await clock.advance(1000)
  expect(statusOf(seen, 's1')).toHaveLength(1)
  expect(seen.logs).toHaveLength(1)
})

// A project set to off: the poll slows to every 10 s while no pane is open, and the status file /chats and the hooks read is still written.
const OFF = '{"mode":"off"}'

test('in an off project the poll runs every 10 s, and the status file is still written, its heartbeat included', async ($, on) => {
  const { clock, seen } = world(on)
  seen.disk[MODE_PATH] = OFF

  await $.session.start(START)
  await clock.advance(1000)
  expect(seen.agentList).toBe(1)
  expect(statusOf(seen, 's1')).toHaveLength(1)
  await clock.advance(9000)
  expect(seen.agentList).toBe(1)
  await clock.advance(1000)
  expect(seen.agentList).toBe(2)
  // A working chat's 60 s heartbeat lands on the slow tick due with it.
  await clock.advance(50000)
  expect(seen.agentList).toBe(7)
  expect(statusOf(seen, 's1').map(s => s.updatedAt)).toEqual([1000, 61000])
})

// The contract the hooks' board-load check reads: <home>/.claude/section-team/sessions/<$.session.id()>.json, in an off project too.
const SESSION_ID = '0f6c2b1e-8d3a-4c5e-9b7f-2a1d3e4f5a6b'
for (const [mode, text] of [['balanced', '{"mode":"balanced"}'], ['off', OFF]] as const) {
  test(`the status file stays <home>/.claude/section-team/sessions/<session id>.json when the project is ${mode}`, async ($, on) => {
    const { clock, seen } = world(on)
    seen.sessionId = SESSION_ID
    seen.disk[MODE_PATH] = text

    await $.session.start(START)
    await clock.advance(1000)
    expect(seen.writes.map(w => w.path)).toEqual([`${HOME}/.claude/section-team/sessions/${SESSION_ID}.json`])
    expect(statusOf(seen, SESSION_ID)[0].sessionId).toBe(SESSION_ID)
  })
}

const FAST_AGAIN: Record<string, ($: never) => Promise<unknown>> = {
  'the Team Board opens': $ => team($, ''),
  "the strip's Board button opens it": async $ => (await mountStrip($)).press({ key: 'open-board' }),
  'the Chats pane opens': $ => ($ as { command: { run: (e: never) => Promise<unknown> } }).command.run({ command: 'chats' } as never),
  'the project is set back to balanced': $ => team($, 'mode balanced'),
}

for (const [what, act] of Object.entries(FAST_AGAIN)) {
  test(`an off project polls every second again once ${what}`, async ($, on) => {
    const { clock, seen } = world(on)
    seen.disk[MODE_PATH] = OFF

    await $.session.start(START)
    await clock.advance(2000)
    expect(seen.agentList).toBe(1)
    await act($ as never)
    await clock.advance(2000)
    expect(seen.agentList).toBe(3)
  })
}

test('a new session in an off project polls on its first tick, then every 10 s', async ($, on) => {
  const { clock, seen } = world(on)
  seen.disk[MODE_PATH] = OFF

  await $.session.start(START)
  await clock.advance(2000)
  expect(seen.agentList).toBe(1)
  seen.sessionId = 's2'
  await $.session.start(START)
  await clock.advance(1000)
  expect(seen.agentList).toBe(2)
  expect(statusOf(seen, 's2')).toHaveLength(1)
  await clock.advance(9000)
  expect(seen.agentList).toBe(2)
})

// The /chats dashboard: the status folder is answered beneath the plugin by world(), from seen.chats.
const chat = (sessionId: string, change: object = {}) =>
  JSON.stringify({ sessionId, cwd: `${DRIVE}/x/${sessionId}`, project: sessionId, request: `job ${sessionId}`, state: 'needs-you', sections: [], helpers: 0, tokens: 0, startedAt: T0 - 5 * MINUTE, updatedAt: T0 - MINUTE, ended: false, ...change })

type Drawn = { find: (q: { key: string }) => Promise<{ text: string; props: Record<string, unknown>; children: unknown[] } | undefined>; unmount: () => Promise<void> }
const mountChats = ($: { ui: { mount: (t: never) => Promise<Drawn> } }) =>
  $.ui.mount({ plugin: 'section-team', surface: 'terminal', component: 'Pane', requestId: 'team-chats', props: { ...PROPS, title: 'Chats' } } as never)
const chatKeys = async (ui: Drawn) => ((await ui.find({ key: 'chats' }))?.children as { props: { key?: string } }[]).map(c => c.props.key)

test('/chats opens the Chats pane, and the poll reads the status folder only from then on', async ($, on) => {
  const { clock, seen } = world(on, T0)
  seen.chats.files = { 'a.json': chat('a') }

  await $.session.start(START)
  expect(seen.registered).toEqual(['team', 'chats'])
  await clock.advance(3000)
  expect(seen.chats.lists).toBe(0)
  expect(seen.opened).toEqual([])

  expect(await $.command.run({ ...COMMAND, command: 'chats' })).toEqual({ text: 'Chats opened.' })
  expect(seen.opened).toEqual(['team-chats'])
  const listed = seen.chats.lists
  expect(listed).toBeGreaterThan(0)
  await clock.advance(2000)
  expect(seen.chats.lists).toBeGreaterThan(listed)
})

// The test engine cannot raise ui.close (its `$` has no ui.close, and a hook of the test may not call it), so this one drives the
// registered hooks themselves with a stub `$`: the real register(), the real poll, only the engine around them is stubbed.
type Registered = { event: string; matcher: unknown; hook: (...args: unknown[]) => Promise<unknown> }
// The engine's timer, which the test files' type-check has no lib for.
declare const setTimeout: (run: () => void, ms: number) => unknown
const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0))

// The kit's `$` cannot make a hook body throw, so the registered hooks and their .catch handlers are driven directly: a hook that throws
// is followed by its handler, which lets the event through once. (What the engine does with a throwing hook is the engine's own.)
test('each of the watching hooks that throws is followed by a .catch handler that passes the event through once', async () => {
  const hooks: { event: string; hook: (...args: any[]) => Promise<unknown>; handler?: (...args: any[]) => Promise<unknown> }[] = []
  register(((event: string, matcher: unknown, hook?: (...args: any[]) => Promise<unknown>) => {
    const entry = { event, hook: (hook ?? matcher) as (...args: any[]) => Promise<unknown>, handler: undefined as undefined | ((...args: any[]) => Promise<unknown>) }
    hooks.push(entry)
    return { catch: (handler: (...args: any[]) => Promise<unknown>) => { entry.handler = handler } }
  }) as never, {})
  const watching = hooks.filter(h => h.handler)
  expect(watching.map(h => h.event)).toEqual(['ui.close', 'ui.close', 'agent.spawn', 'prompt.submit', 'ui.render', 'ui.render', 'ui.render'])
  for (const { event, hook, handler } of watching) {
    const boom = new Error('boom')
    const event_ = { text: null, subagentType: 'x' }
    const throwingNext = async () => { throw boom }
    // The hook body throws: through a next that fails, or on an event with no text.
    await expect(hook({ ui: {}, clock: {}, env: { get: async () => undefined } }, event_, throwingNext)).rejects.toBeDefined()
    const calls: unknown[] = []
    const result = await handler!({}, event_, async (e: unknown) => { calls.push(e); return { passed: true } })
    expect(calls, event).toEqual([event_])
    expect(result, event).toEqual({ passed: true })
  }
})

test('session.start passes the event on even when a command fails to register', async () => {
  const hooks: { event: string; hook: (...args: any[]) => Promise<unknown> }[] = []
  register(((event: string, matcher: unknown, hook?: (...args: any[]) => Promise<unknown>) => {
    hooks.push({ event, hook: (hook ?? matcher) as (...args: any[]) => Promise<unknown> })
    return { catch: () => undefined }
  }) as never, {})
  const start = hooks.find(h => h.event === 'session.start')!
  const logs: string[] = []
  const $ = { command: { register: async () => { throw new Error('no commands') } }, ui: { log: (line: string) => logs.push(line) } }
  const sent = { sessionId: 's' }
  expect(await start.hook($, sent, async (e: unknown) => ({ passed: e }))).toEqual({ passed: sent })
  expect(logs.some(line => line.includes('session start failed: no commands'))).toBe(true)
})

test('closing the Chats pane stops the poll reading the status folder, and /chats starts it again', async () => {
  const registered: Registered[] = []
  register(((event: string, matcher: unknown, hook?: Registered['hook']) => {
    registered.push(hook ? { event, matcher, hook } : { event, matcher: undefined, hook: matcher as Registered['hook'] })
    // A registration, whose .catch the hooks attach; the stub keeps no handler.
    return { catch: () => {} }
  }) as never, {})
  const hookFor = (event: string, matcher: unknown) => registered.find(r => r.event === event && JSON.stringify(r.matcher) === JSON.stringify(matcher))?.hook
  let tick = () => {}
  const reads = { lists: 0 }
  const $ = {
    clock: { every: (_ms: number, run: () => void) => { tick = run; return {} }, now: async () => T0 },
    env: { get: async (name: string) => ({ OS: 'Windows_NT', USERPROFILE: HOME } as Record<string, string>)[name] },
    fs: { list: async () => { reads.lists += 1; return [] }, read: async () => '' },
    ui: { open: async () => ({ isPlaced: true }), log: () => {} },
  }
  const chatsRun = hookFor('command.run', { command: 'chats' })
  const onClose = hookFor('ui.close', { id: 'team-chats' })
  expect(chatsRun).toBeDefined()
  expect(onClose).toBeDefined()
  // Each pane has its own close hook: closing the Team Board leaves the status folder alone (it only slows an off project's poll).
  expect(registered.filter(r => r.event === 'ui.close').map(r => r.matcher)).toEqual([{ id: 'team-board' }, { id: 'team-chats' }])

  await chatsRun!($, { command: 'chats' })
  const opened = reads.lists
  expect(opened).toBeGreaterThan(0)
  tick()
  await flush()
  expect(reads.lists).toBeGreaterThan(opened)

  const event = { id: 'team-chats', origin: { kind: 'person' } }
  const passed: unknown[] = []
  expect(await onClose!($, event, async (e: unknown) => { passed.push(e); return 'next-result' })).toBe('next-result')
  expect(passed).toEqual([event])
  const closed = reads.lists
  tick()
  await flush()
  tick()
  await flush()
  expect(reads.lists).toBe(closed)

  await chatsRun!($, { command: 'chats' })
  expect(reads.lists).toBeGreaterThan(closed)
  const reopened = reads.lists
  tick()
  await flush()
  expect(reads.lists).toBeGreaterThan(reopened)
})

test('closing the Team Board in an off project slows the poll to every 10 s again, and /team brings the 1 s poll back', async () => {
  const registered: Registered[] = []
  register(((event: string, matcher: unknown, hook?: Registered['hook']) => {
    registered.push(hook ? { event, matcher, hook } : { event, matcher: undefined, hook: matcher as Registered['hook'] })
    // A registration, whose .catch the hooks attach; the stub keeps no handler.
    return { catch: () => {} }
  }) as never, {})
  const hookFor = (event: string, matcher: unknown) => registered.find(r => r.event === event && JSON.stringify(r.matcher) === JSON.stringify(matcher))?.hook
  let tick = () => {}
  let now = T0
  const polls = { n: 0 }
  const disk: Record<string, string> = {}
  // Enough engine for /team mode to save the file and for each poll to list the agents; the rest of a poll fails and is logged.
  const $ = {
    clock: { every: (_ms: number, run: () => void) => { tick = run; return {} }, now: async () => now },
    env: { get: async () => undefined },
    agent: { list: async () => { polls.n += 1; return [] } },
    session: { cwd: async () => PROJECT, root: async () => PROJECT },
    process: { run: async () => ({ exitCode: 128, stdout: '', stderr: '' }) },
    fs: {
      stat: async () => { throw new Error('ENOENT') },
      exists: async (path: string) => path in disk,
      read: async (path: string) => disk[path],
      write: async (path: string, text: string) => { disk[path] = text },
      list: async () => [],
    },
    ui: { open: async () => ({ isPlaced: true }), log: () => {} },
  }
  const second = async () => { now += 1000; tick(); await flush() }
  const teamRun = hookFor('command.run', { command: 'team' })
  const onClose = hookFor('ui.close', { id: 'team-board' })

  await teamRun!($, { command: 'team', args: 'mode off' })
  expect(disk[`${PROJECT}/.team/mode.json`]).toBe(OFF)
  await teamRun!($, { command: 'team' })
  await second()
  await second()
  expect(polls.n).toBe(2)

  const event = { id: 'team-board', origin: { kind: 'person' } }
  expect(await onClose!($, event, async () => 'next-result')).toBe('next-result')
  for (let i = 0; i < 9; i++) await second()
  expect(polls.n).toBe(2)
  await second()
  expect(polls.n).toBe(3)

  await teamRun!($, { command: 'team' })
  await second()
  expect(polls.n).toBe(4)
})

test('the Chats pane draws one card per good file, needs-you first, and skips a file cut off mid-write', async ($, on) => {
  const { clock, seen } = world(on, T0)
  seen.chats.files = {
    'w.json': chat('w', { project: 'claude-team', request: '', state: 'working', updatedAt: T0 - 1000, startedAt: T0 - 31 * MINUTE, tokens: 640_000, helpers: 4, sections: [{ id: 'backend', state: 'running' }, { id: 'testing', state: 'done' }] }),
    'cut.json': '{"sessionId":',
    'n.json': chat('n', { project: 'shop-app', request: 'approve the 3-section plan?', startedAt: T0 - 12 * MINUTE, tokens: 210_000 }),
    'notes.txt': 'not a status file',
  }

  await $.session.start(START)
  await $.command.run({ ...COMMAND, command: 'chats' })
  const ui = await mountChats($ as never)
  expect(await chatKeys(ui)).toEqual(['chat-n', 'chat-w'])
  const waiting = await ui.find({ key: 'chat-n' })
  for (const line of ['shop-app', 'needs you', 'approve the 3-section plan?', 'no sections awake', '0 helpers', '12 min · 210k tokens']) expect(waiting?.text).toContain(line)
  expect(waiting?.props.borderColor).toBe('warning')
  const working = await ui.find({ key: 'chat-w' })
  for (const line of ['claude-team', 'working', 'No request yet', 'backend running', 'testing done', '4 helpers', '31 min · 640k tokens']) expect(working?.text).toContain(line)
  expect(working?.props.borderColor).toBe('suggestion')

  // The next tick draws what changed: that chat ended, so its card goes.
  seen.chats.files['n.json'] = chat('n', { ended: true })
  await clock.advance(1000)
  await ui.unmount()
  expect(await chatKeys(await mountChats($ as never))).toEqual(['chat-w'])
})

test('ended chats and chats over 24 hours old are left out, a stale file is not read, and a working chat silent for 31 minutes shows idle', async ($, on) => {
  const { seen } = world(on, T0)
  seen.chats.files = {
    'live.json': chat('live', { state: 'working', updatedAt: T0 - 1000 }),
    'crashed.json': chat('crashed', { state: 'working', updatedAt: T0 - 31 * MINUTE }),
    'ended.json': chat('ended', { ended: true }),
    'old.json': chat('old', { updatedAt: T0 - 25 * 60 * MINUTE }),
    'stale.json': chat('stale'),
  }
  seen.chats.mtimes = { 'stale.json': T0 - 25 * 60 * MINUTE }

  await $.session.start(START)
  await $.command.run({ ...COMMAND, command: 'chats' })
  const ui = await mountChats($ as never)
  expect(await chatKeys(ui)).toEqual(['chat-live', 'chat-crashed'])
  expect((await ui.find({ key: 'chat-crashed' }))?.text).toContain('idle')
  expect((await ui.find({ key: 'chat-crashed' }))?.props.borderColor).toBe('inactive')
  expect((await ui.find({ key: 'chat-live' }))?.text).toContain('working')
  expect(seen.chats.reads).not.toContain('stale.json')
})

test('two chats in one project each keep a card', async ($, on) => {
  const { seen } = world(on, T0)
  seen.chats.files = { 'a.json': chat('a', { project: 'shop-app' }), 'b.json': chat('b', { project: 'shop-app', updatedAt: T0 }) }

  await $.session.start(START)
  await $.command.run({ ...COMMAND, command: 'chats' })
  expect(await chatKeys(await mountChats($ as never))).toEqual(['chat-b', 'chat-a'])
})

test('with no chats, or no status folder yet, the pane says there are none and nothing is logged', async ($, on) => {
  const { seen } = world(on, T0)
  seen.chats.deny = 'no such folder'

  await $.session.start(START)
  await $.command.run({ ...COMMAND, command: 'chats' })
  const ui = await mountChats($ as never)
  expect((await ui.find({ key: 'no-chats' }))?.text).toBe('No open chats.')
  expect(seen.logs).toEqual([])
})

test('with no USERPROFILE or HOME the Chats pane says so in one line and reads nothing', async ($, on) => {
  const { seen } = world(on, T0)
  seen.env = {}
  seen.chats.files = { 'a.json': chat('a') }

  await $.session.start(START)
  await $.command.run({ ...COMMAND, command: 'chats' })
  const ui = await mountChats($ as never)
  expect((await ui.find({ key: 'no-home' }))?.text).toBe('Chats need USERPROFILE or HOME to be set.')
  expect(await ui.find({ key: 'chats' })).toBeUndefined()
  expect(seen.chats.lists).toBe(0)
  expect(seen.logs).toEqual([])
})

test('a message from another session does not replace the task line, and a first one leaves the waiting line', async ($, on) => {
  const { clock } = world(on)
  const frame = `<cross-session-message from="bridge:s1" from-name="peer">${'a'.repeat(50)}</cross-session-message>`
  await $.session.start(START)
  await $.prompt.submit({ ...PROMPT, text: frame })
  await clock.advance(1000)
  let ui = await mountBoard($ as never)
  expect((await ui.find({ key: 'supervisor' }))?.text).toContain('Waiting for your next request')
  await ui.unmount()

  await $.prompt.submit({ ...PROMPT, text: 'add login' })
  await $.prompt.submit({ ...PROMPT, text: `\n  ${frame}` })
  await clock.advance(1000)
  ui = await mountBoard($ as never)
  const line = (await ui.find({ key: 'supervisor' }))?.text
  expect(line).toContain('Task: add login')
  expect(line).not.toContain('cross-session')
  await ui.unmount()

  // A message of the user's own that only quotes a frame further down is still their request.
  await $.prompt.submit({ ...PROMPT, text: `fix this:\n${frame}` })
  await clock.advance(1000)
  ui = await mountBoard($ as never)
  expect((await ui.find({ key: 'supervisor' }))?.text).toContain('Task: fix this:')
})

// Builder names: /team name saves them per user in the home names file, and the poll puts them on the builder cards.
const NAMES_PATH = `${HOME}/.claude/section-team/names.json`
const team = ($: { command: { run: (e: never) => Promise<unknown> } }, args: string) => $.command.run({ command: 'team', args } as never)
const teamText = async ($: never, args: string) => ((await team($, args)) as { text: string }).text
const cardText = async ($: never, id: string) => {
  const ui = await mountBoard($)
  const text = (await ui.find({ key: `card-${id}` }))?.text
  await ui.unmount()
  return text
}

test('/team name renames a builder in the home names file, the card shows it, and the section alone gives the default back', async ($, on) => {
  const { clock, seen } = world(on)

  await $.session.start(START)
  await $.agent.spawn(SECTION)
  expect(await team($ as never, 'name frontend Nova')).toEqual({ text: 'Iris is now Nova (frontend).' })
  expect(seen.disk[NAMES_PATH]).toBe('{"v":1,"names":{"frontend":"Nova"}}')
  await clock.advance(1000)
  expect(await cardText($ as never, 'frontend')).toContain('● Nova · frontend')
  const desk = await mountOn($ as never, 'desktop')
  const [picture] = await desk.findAll({ type: 'Svg' })
  if (!picture) throw new Error('no office picture')
  await desk.unmount()
  expect(picture.props.source).toContain('>Nova</text>')
  expect(picture.props.alt).toContain('Nova (frontend)')

  expect(await team($ as never, 'name frontend')).toEqual({ text: 'Nova is back to Iris (frontend).' })
  expect(seen.disk[NAMES_PATH]).toBe('{"v":1,"names":{}}')
  const list = (await teamText($ as never, 'name')).split('\n')
  expect(list).toHaveLength(10)
  expect(list[0]).toBe('frontend Iris')
  expect(seen.opened).toEqual([])
})

test('builder card headers read name · id, advisor headers keep the id alone', async ($, on) => {
  const { clock, seen } = world(on)
  seen.agents = [{ id: '1', type: 'section-team:frontend', status: 'running', description: 'login form' }, { id: '4', type: 'section-team:ai-engineer', status: 'running', description: 'model pick' }]

  await $.session.start(START)
  await clock.advance(1000)
  expect(await cardText($ as never, 'frontend')).toContain('● Iris · frontend')
  const advisor = await cardText($ as never, 'ai-engineer')
  expect(advisor).toContain('● ai-engineer')
  expect(advisor).not.toContain('· ai-engineer')
})

test('with no USERPROFILE or HOME, /team name says names need a home and saves nothing', async ($, on) => {
  const { seen } = world(on)
  seen.env = {}

  await $.session.start(START)
  await $.agent.spawn(SECTION)
  expect(await team($ as never, 'name frontend Nova')).toEqual({ text: 'Names need USERPROFILE or HOME to be set.' })
  expect(seen.writes.filter(w => w.path.endsWith('/names.json'))).toEqual([])
})

test('a names file that is not valid shows the default names and logs once, and a good file shows on the next tick', async ($, on) => {
  const { clock, seen } = world(on)
  seen.disk[NAMES_PATH] = '{"v":1,"names":{"frontend":"No'

  await $.session.start(START)
  await $.agent.spawn(SECTION)
  await clock.advance(1000)
  expect(await cardText($ as never, 'frontend')).toContain('● Iris · frontend')
  expect(seen.logs).toHaveLength(1)
  expect(seen.logs[0]!.text).toContain('names.json is not valid')
  expect(seen.logs[0]!.to).toBe('debug')
  await clock.advance(1000)
  expect(seen.logs).toHaveLength(1)

  seen.disk[NAMES_PATH] = '{"v":1,"names":{"frontend":"Nova"}}'
  await clock.advance(1000)
  expect(await cardText($ as never, 'frontend')).toContain('● Nova · frontend')
  expect(seen.logs).toHaveLength(1)
})

test('a names file that cannot be read shows the default names, /team name says so, it logs once, and the board keeps refreshing', async ($, on) => {
  const { clock, seen } = world(on)
  seen.disk[NAMES_PATH] = '{"v":1,"names":{"frontend":"Nova"}}'
  seen.denyNamesRead = 'EISDIR: illegal operation on a directory'

  await $.session.start(START)
  await $.agent.spawn(SECTION)
  await clock.advance(1000)
  expect(await cardText($ as never, 'frontend')).toContain('● Iris · frontend')
  const list = (await teamText($ as never, 'name')).split('\n')
  expect(list[0]).toBe(UNREADABLE_LINE)
  expect(list.slice(1)).toHaveLength(10)
  expect(list[1]).toBe('frontend Iris')

  seen.agents = [{ id: '1', type: 'section-team:frontend', status: 'completed', description: 'login form' }]
  await clock.advance(2000)
  const later = await cardText($ as never, 'frontend')
  expect(later).toContain('● Iris · frontend')
  expect(later).toContain('Done')
  expect(seen.logs).toHaveLength(1)
  expect(seen.logs[0]!.text).toContain('EISDIR')
  expect(seen.logs[0]!.text).toBe('Team Board: names read failed: EISDIR')
  expect(seen.logs[0]!.to).toBe('debug')
})

test('after a names read that failed, a rename or a reset saves nothing and says so, so it cannot wipe the other names', async ($, on) => {
  const { seen } = world(on)
  const torn = '{"v":1,"names":{"backend":"Nova","frontend":"No'
  seen.disk[NAMES_PATH] = torn
  const notSaved = 'Name not saved: names.json could not be read.'

  await $.session.start(START)
  expect(await teamText($ as never, 'name frontend Nova')).toBe(notSaved)
  expect(await teamText($ as never, 'name frontend')).toBe(notSaved)
  expect(seen.disk[NAMES_PATH]).toBe(torn)
  const large = '{"v":1,"names":{"backend":"Nova"}}'.padEnd(8193)
  seen.disk[NAMES_PATH] = large
  expect(await teamText($ as never, 'name frontend Nova')).toBe(notSaved)
  expect(seen.disk[NAMES_PATH]).toBe(large)
  seen.denyNamesRead = 'EISDIR: illegal operation on a directory'
  expect(await teamText($ as never, 'name frontend Nova')).toBe(notSaved)
  expect(seen.writes.filter(w => w.path.endsWith('/names.json'))).toEqual([])
})

test('a names file with bad entries keeps its good names, and a rename saves them with the new one', async ($, on) => {
  const { seen } = world(on)
  seen.disk[NAMES_PATH] = '{"v":1,"names":{"backend":"Nova","chef":"X"}}'

  await $.session.start(START)
  expect(await teamText($ as never, 'name frontend Kit')).toBe('Iris is now Kit (frontend).')
  expect(seen.disk[NAMES_PATH]).toBe('{"v":1,"names":{"frontend":"Kit","backend":"Nova"}}')
})

// Another chat saves names.json while this one renames: the disk world() reads from swaps the file right after this chat's first
// read of it, as a save landing between that read and the write would. (A test may not hook fs.read a second time.)
const RACES = [
  ['a rename it saved is kept', '{"v":1,"names":{"backend":"Kit"}}', 'Iris is now Nova (frontend).', '{"v":1,"names":{"frontend":"Nova","backend":"Kit"}}'],
  ['a name it just took is refused', '{"v":1,"names":{"backend":"Nova"}}', 'Nova is taken by backend; pick another name.', undefined],
  ['a file it left unreadable is not overwritten', '{"v":1,"names":{"backend":"No', 'Name not saved: names.json could not be read.', undefined],
] as const

for (const [what, other, line, saved] of RACES) {
  test(`names.json is read again just before a rename is saved: ${what}`, async ($, on) => {
    const { seen } = world(on)
    const disk: Record<string, string> = { [NAMES_PATH]: '{"v":1,"names":{}}' }
    let reads = 0
    seen.disk = new Proxy(disk, {
      get: (target, key: string) => {
        const text = target[key]
        if (key === NAMES_PATH && ++reads === 1) target[NAMES_PATH] = other
        return text
      },
    })

    await $.session.start(START)
    expect(await teamText($ as never, 'name frontend Nova')).toBe(line)
    expect(reads).toBeGreaterThan(0)
    expect(disk[NAMES_PATH]).toBe(saved ?? other)
  })
}

test('a names file that cannot be written says the name was not saved, and nothing is saved', async ($, on) => {
  const { seen } = world(on)

  await $.session.start(START)
  seen.denyWrite = "EPERM: operation not permitted, open 'C:\\Users\\u\\.claude\\section-team\\names.json'"
  const text = await teamText($ as never, 'name frontend Nova')
  // The code alone: the engine's message carries its own prefix and the absolute path.
  expect(text).toBe('Name not saved: EPERM.')
  expect(text).not.toMatch(/[\\/]|Users|names\.json|\$\.fs/)
  expect(NAMES_PATH in seen.disk).toBe(false)
})

test('a board stored by an earlier version, with no names on its cards, draws headers without undefined', async ($, on) => {
  const old = { ...DATA, cards: DATA.cards.map(({ name: _name, ...card }) => card) }
  on('state.get', { plugin: 'section-team', key: 'board' }, async () => ({ value: { value: old, version: 1 } }))
  const ui = await mountBoard($ as never)
  const header = (await ui.find({ key: 'card-frontend' }))?.text
  expect(header).toContain('● frontend')
  expect(header).not.toContain('undefined')
})

test('a lasting names problem logs once even while another failure keeps happening', async ($, on) => {
  const { clock, seen } = world(on)
  seen.disk[NAMES_PATH] = '{"v":1,"names":{"frontend":"No'
  seen.denyWrite = 'disk full'

  await $.session.start(START)
  await clock.advance(3000)
  expect(seen.agentList).toBe(3)
  expect(seen.logs).toHaveLength(2)
  expect(seen.logs.filter(l => l.text.includes('names.json is not valid'))).toHaveLength(1)
  expect(seen.logs.filter(l => l.text.includes('disk full'))).toHaveLength(1)
  expect(seen.logs.every(l => l.to === 'debug')).toBe(true)
})

// The office picture: drawn from the poll's office data on every surface but the terminal, in place of the asleep line.
type Mounted = { find: (q: { key: string }) => Promise<{ text: string } | undefined>; findAll: (q: { type: string }) => Promise<{ props: Record<string, unknown> }[]>; unmount: () => Promise<void> }
const mountOn = ($: { ui: { mount: (t: never) => Promise<Mounted> } }, surface: string, props: object = PROPS) =>
  $.ui.mount({ plugin: 'section-team', surface, component: 'Pane', requestId: 'team-board', props } as never)
// The one office picture's source, as the pane on that surface draws it.
const officeSource = async ($: never, surface = 'desktop') => {
  const ui = await mountOn($, surface)
  const svgs = await ui.findAll({ type: 'Svg' })
  await ui.unmount()
  expect(svgs).toHaveLength(1)
  expect(typeof svgs[0]!.props.source).toBe('string')
  return svgs[0]!.props.source as string
}
const FRONTEND: Sketch = { id: '1', type: 'section-team:frontend', status: 'running', description: 'login form' }

test('on desktop the board draws the office picture, with its alt text, in place of the asleep line', async ($, on) => {
  const { clock } = world(on)

  await $.session.start(START)
  await $.agent.spawn(SECTION)
  await clock.advance(1000)
  const ui = await mountOn($ as never, 'desktop')
  const svgs = await ui.findAll({ type: 'Svg' })
  expect(svgs).toHaveLength(1)
  expect(svgs[0]!.props.alt).toMatch(/^The office:/)
  expect(svgs[0]!.props.alt).toContain('Iris (frontend) running')
  // Sized to the pane, since an Svg with no size is drawn only about 300 px wide on desktop: 100 columns at 8.4 px, at the room's
  // shape, as the 40 rows leave room for it under the supervisor and over the cards and legend.
  expect([svgs[0]!.props.width, svgs[0]!.props.height]).toEqual([840, 521])
  // Interactive so a press squishes a creature and a click flings it (no script: CSS :active and SMIL alone).
  expect(svgs.map(s => s.props.isInteractive)).toEqual([true])
  expect(await ui.find({ key: 'asleep' })).toBeUndefined()
  expect((await ui.find({ key: 'card-frontend' }))?.text).toContain('● Iris · frontend')
})

// 0.6.2: the office fits the pane's width and its height. A desktop cell is 8.4 by 20 px (1ch by 1lh of the pane's text): the frame
// is the pane's width, and its height the room's 1000 x 620 shape cut down to what the rest of the board leaves. The test world's
// rest, in the desktop's px: the supervisor box (3 lines, its double border and padding: 90), its two awake sections' cards under
// their heading (20 + 10 + 66), the legend (20, or 40 under 52 columns), a 10 px gap after each part and 20 spare: 256 px.
const officeAt = async ($: never, props: object) => {
  const ui = await mountOn($, 'desktop', props)
  const svgs = await ui.findAll({ type: 'Svg' })
  await ui.unmount()
  expect(svgs).toHaveLength(1)
  return [svgs[0]!.props.width, svgs[0]!.props.height]
}
const sized = (columns: number, bodyRows: number) => ({ ...PROPS, bodyColumns: columns, scroll: { offset: 0, bodyRows } })
test('the office fits the pane\'s width and height: narrow, half and full windows, tall and short panes', async ($, on) => {
  const { clock } = world(on)

  await $.session.start(START)
  await clock.advance(1000)
  // Narrow (36 columns, the legend on 2 rows), half window, tall: as wide as the pane, at the room's shape.
  expect(await officeAt($ as never, sized(36, 40))).toEqual([302, 187])
  expect(await officeAt($ as never, sized(88, 40))).toEqual([739, 458])
  expect(await officeAt($ as never, sized(60, 90))).toEqual([504, 312])
  // Full window and a short pane: as tall as what is left (40 rows: 800 - 256 = 544 px; 24 rows: 480 - 256 = 224 px); the desktop
  // centres the room in the pane-wide frame.
  expect(await officeAt($ as never, sized(214, 40))).toEqual([1797, 544])
  expect(await officeAt($ as never, sized(150, 24))).toEqual([1260, 224])
  // Too short to read the creatures (nothing left): it stays 149 px tall, 240 px wide, and the pane scrolls.
  expect(await officeAt($ as never, sized(150, 10))).toEqual([1260, 149])
  // A pane that says nothing of its height: the width alone.
  expect(await officeAt($ as never, { ...PROPS, bodyColumns: 100, scroll: undefined })).toEqual([840, 521])
})

test('the office re-fits when the pane is resized', async ($, on) => {
  const { clock } = world(on)

  await $.session.start(START)
  await clock.advance(1000)
  const ui = await mountOn($ as never, 'desktop', sized(100, 50))
  const size = async () => (await ui.findAll({ type: 'Svg' })).map(s => [s.props.width, s.props.height])
  const resize = (props: object) => (ui as unknown as { redraw: (p: object) => Promise<void> }).redraw(props)
  expect(await size()).toEqual([[840, 521]])
  // Wider: the free height binds. Narrower: the width binds again. Shorter alone: the height follows.
  await resize(sized(214, 40))
  expect(await size()).toEqual([[1797, 544]])
  await resize(sized(36, 40))
  expect(await size()).toEqual([[302, 187]])
  await resize(sized(100, 30))
  expect(await size()).toEqual([[840, 344]])
  await ui.unmount()
})

test('on the terminal the board draws no office picture and keeps the asleep line', async ($, on) => {
  const { clock } = world(on)

  await $.session.start(START)
  await clock.advance(1000)
  const ui = await mountOn($ as never, 'terminal')
  expect(await ui.findAll({ type: 'Svg' })).toHaveLength(0)
  expect((await ui.find({ key: 'asleep' }))?.text).toMatch(/\d+ asleep/)
})

test('the office source stays the same across ticks where only token counts change', async ($, on) => {
  const { clock, seen } = world(on)
  seen.agents = TEAM
  seen.spawnAnswer = answerSpawns

  await $.session.start(START)
  await $.agent.spawn(SECTION)
  await step($ as never, seen, 'S1', usage(100, 50, 0, 0))
  await clock.advance(1000)
  const first = await officeSource($ as never)
  expect(await cardText($ as never, 'frontend')).toContain('tokens 150 · out 50')

  await step($ as never, seen, 'S1', usage(10, 40, 0, 0))
  await clock.advance(1000)
  expect(await cardText($ as never, 'frontend')).toContain('tokens 200 · out 90')
  expect(await officeSource($ as never)).toBe(first)
})

test('a builder that wakes walks to its desk, the walk carries on across a rebuild, and ends', async ($, on) => {
  const { clock, seen } = world(on)
  seen.agents = []

  await $.session.start(START)
  await clock.advance(1000)
  seen.agents = [FRONTEND]
  await clock.advance(1000)
  expect(await officeSource($ as never)).toMatch(/\.wk0\{animation:wk0 2\.2s ease-in-out -0s both\}/)

  seen.agents = [{ ...FRONTEND, status: 'waiting' }]
  await clock.advance(1000)
  expect(await officeSource($ as never)).toContain('.wk0{animation:wk0 2.2s ease-in-out -1s both}')

  await clock.advance(2500)
  expect(await officeSource($ as never)).not.toContain('.wk0{')

  // A surface that mounts the pane later gets the picture with the walk over, not one from before.
  await clock.advance(1000)
  expect(await officeSource($ as never, 'mobile')).not.toContain('.wk0{')
})

test('a new session.start starts the office fresh, so its first poll draws no walk', async ($, on) => {
  const { clock, seen } = world(on)
  seen.agents = []

  await $.session.start(START)
  await clock.advance(1000)
  seen.agents = [FRONTEND]
  await $.session.start(START)
  await clock.advance(1000)
  expect(await officeSource($ as never)).not.toContain('.wk0{')
})

// The office look: /team office saves it per user beside names.json, and the poll paints the office with it.
const LOOK_PATH = `${HOME}/.claude/section-team/office.json`

test('/team office yellow saves the look and the next tick paints the office yellow', async ($, on) => {
  const { clock, seen } = world(on)

  await $.session.start(START)
  await clock.advance(1000)
  expect(await officeSource($ as never)).not.toContain('#FFE9A3')
  expect(await teamText($ as never, 'office')).toBe('The office is night and calm. /team office yellow|night or calm|lively changes it.')
  expect(await teamText($ as never, 'office yellow')).toBe('The office is yellow now.')
  expect(seen.disk[LOOK_PATH]).toBe('{"v":1,"look":"yellow","motion":"calm"}')
  await clock.advance(1000)
  expect(await officeSource($ as never)).toContain('#FFE9A3')
  expect(await teamText($ as never, 'office yellow')).toBe('The office is already yellow.')
  expect(await teamText($ as never, 'office pink')).toBe('No office look or motion called pink. Looks: night, yellow. Motion: calm, lively.')
  expect(await teamText($ as never, 'office night')).toBe('The office is night now.')
  expect(seen.opened).toEqual([])
})

test('a broken office file draws night and logs once, and /team office yellow mends it', async ($, on) => {
  const { clock, seen } = world(on)
  seen.disk[LOOK_PATH] = '{"v":1,"look":'

  await $.session.start(START)
  for (let i = 0; i < 3; i++) await clock.advance(1000)
  expect(await officeSource($ as never)).not.toContain('#FFE9A3')
  const logged = seen.logs.filter(l => l.text.includes('office.json is not valid'))
  expect(logged.map(l => l.to)).toEqual(['debug'])

  expect(await teamText($ as never, 'office yellow')).toBe('The office is yellow now.')
  expect(seen.disk[LOOK_PATH]).toBe('{"v":1,"look":"yellow","motion":"calm"}')
  await clock.advance(1000)
  expect(await officeSource($ as never)).toContain('#FFE9A3')
})

// The office motion: calm (the default, and what a 0.6.0 file holding only the look reads as) has no wander and no easter eggs;
// /team office lively saves it beside the look and the next tick redraws the office with both.
test('/team office lively saves the motion beside the look, and the next tick adds the wander and the easter eggs', async ($, on) => {
  const { clock, seen } = world(on)
  seen.disk[LOOK_PATH] = '{"v":1,"look":"yellow"}'

  await $.session.start(START)
  await clock.advance(1000)
  const calm = await officeSource($ as never)
  expect(calm).toContain('#FFE9A3')
  expect(calm).not.toContain('@keyframes rm')
  expect(calm).not.toContain('clk.click')
  expect(await teamText($ as never, 'office')).toBe('The office is yellow and calm. /team office yellow|night or calm|lively changes it.')
  expect(await teamText($ as never, 'office LIVELY')).toBe('The office is lively now.')
  expect(seen.disk[LOOK_PATH]).toBe('{"v":1,"look":"yellow","motion":"lively"}')
  await clock.advance(1000)
  const lively = await officeSource($ as never)
  expect(lively).toContain('#FFE9A3')
  expect(lively).toContain('@keyframes rm')
  expect(lively).toContain('begin="clk.click')
  expect(await teamText($ as never, 'office lively')).toBe('The office is already lively.')
  expect(await teamText($ as never, 'office calm')).toBe('The office is calm now.')
  expect(seen.disk[LOOK_PATH]).toBe('{"v":1,"look":"yellow","motion":"calm"}')
  await clock.advance(1000)
  expect(await officeSource($ as never)).not.toContain('@keyframes rm')
  expect(seen.opened).toEqual([])
})

test('with no USERPROFILE or HOME, /team office yellow says so and saves nothing', async ($, on) => {
  const { seen } = world(on)
  seen.env = {}

  await $.session.start(START)
  expect(await teamText($ as never, 'office yellow')).toBe('The office look needs USERPROFILE or HOME to be set.')
  expect(seen.writes.filter(w => w.path.endsWith('/office.json'))).toEqual([])
})

// Another chat changes office.json while this one runs /team office: the disk swaps the file at this command's first read of it,
// as a save landing between that read and the write would, and the word is applied to the file as it is then.
const LOOK_RACES = [
  ['a look it saved is kept beside this motion', 'office lively', '{"v":1,"look":"yellow","motion":"calm"}', 'The office is lively now.', '{"v":1,"look":"yellow","motion":"lively"}'],
  ['a motion it saved is kept beside this look', 'office yellow', '{"v":1,"look":"night","motion":"lively"}', 'The office is yellow now.', '{"v":1,"look":"yellow","motion":"lively"}'],
  ['the same change made there writes nothing more', 'office lively', '{"v":1,"look":"night","motion":"lively"}', 'The office is already lively.', '{"v":1,"look":"night","motion":"lively"}'],
] as const

for (const [what, args, other, line, saved] of LOOK_RACES) {
  test(`office.json is read again just before /team office saves: ${what}`, async ($, on) => {
    const { seen } = world(on)
    const disk: Record<string, string> = { [LOOK_PATH]: '{"v":1,"look":"night","motion":"calm"}' }
    let armed = false
    let reads = 0
    seen.disk = new Proxy(disk, {
      get: (target, key: string) => {
        const text = target[key]
        if (armed && key === LOOK_PATH && ++reads === 1) target[LOOK_PATH] = other
        return text
      },
    })

    await $.session.start(START)
    armed = true
    expect(await teamText($ as never, args)).toBe(line)
    expect(reads).toBe(2)
    expect(disk[LOOK_PATH]).toBe(saved)
  })
}

test('a refused office save gives the code alone', async ($, on) => {
  const { seen } = world(on)

  await $.session.start(START)
  seen.denyWrite = "EPERM: operation not permitted, open 'C:\\Users\\u\\.claude\\section-team\\office.json'"
  const text = await teamText($ as never, 'office yellow')
  expect(text).toBe('Office setting not saved: EPERM.')
  expect(text).not.toMatch(/[\/]|Users|office\.json/)
  expect(LOOK_PATH in seen.disk).toBe(false)
})
