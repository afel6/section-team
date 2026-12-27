import { test } from 'node:test'
import assert from 'node:assert/strict'
import { recordDigest } from '../../hooks/lib/digest.mjs'
import { BACKEND, OPUS, REVIEWER, answer, compactBoundary, iteration, jsonl } from './fixtures.mjs'
import { RATES, jsonLines, runUsage } from './usage.mjs'

// Expected costs are worked out by hand: tokens x USD per million tokens is micro-USD.
const HAIKU = 'claude-haiku-5-5'
const SONNET = 'claude-sonnet-5-6'
const FABLE = 'claude-fable-5-2'
const MILLION = 1_000_000
const main = (...rows) => ({ key: 'main', text: jsonl(rows) })
const agent = (type, ...rows) => ({ key: type, text: jsonl(rows) })
const fieldsOf = (...files) => runUsage(files).fields
const zero = { in: 0, out: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 }

// wrong implementation: a boolean, or the main transcript only
test('T11-10 compactions counts the boundary rows of every file', () => {
  assert.equal(fieldsOf(main(compactBoundary()), agent(BACKEND, compactBoundary())).compactions, 2)
  assert.equal(fieldsOf(main({ type: 'system', subtype: 'init' })).compactions, 0)
})

// wrong implementation: the rows added up (60), or the first row kept (10)
test('T11-12 one message id twice in a file counts once, by the row with the most output', () => {
  const fields = fieldsOf(main(answer('m1', { out: 10 }), answer('m1', { out: 50 })))
  assert.deepEqual([fields.tokens.out, fields.usage_rows, fields.cost_micro_usd], [50, { seen: 2, kept: 1, no_id: 0 }, 1000])
})

// wrong implementation: ids joined over all files, so an agent's answer vanishes
test('T11-13 one message id in two files counts in each', () => {
  const fields = fieldsOf(main(answer('m1', { out: 50 })), agent(BACKEND, answer('m1', { out: 50 })))
  assert.equal(fields.tokens.out, 100)
  assert.deepEqual(fields.cost_by_role, { main: 1000, [BACKEND]: 1000 })
})

// wrong implementation: keyed under undefined, so three rows collapse into one
test('T11-14 a row with no id is its own row', () => {
  const fields = fieldsOf(main(...[null, null, null, '', ''].map(id => answer(id, { out: 10 }))))
  assert.deepEqual([fields.usage_rows, fields.tokens.out], [{ seen: 5, kept: 5, no_id: 5 }, 50])
})

// wrong implementation: any usage in the file added up, so the agent's work counts twice
test('T11-15 the usage an Agent result reports is never added; the agent\'s own transcript counts', () => {
  const result = { type: 'user', toolUseResult: { usage: { input_tokens: 0, output_tokens: 999 }, totalTokens: 999 }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'done' }], usage: { output_tokens: 999 } } }
  const fields = fieldsOf(main(answer('m1', { out: 1 }), result), agent(BACKEND, answer('m2', { out: 70 })))
  assert.deepEqual([fields.tokens.out, fields.cost_source, fields.dedupe], [71, 'transcript', 'message.id/file/max-output'])
})

// wrong implementation: the largest value of each field (in 100), or the earlier of two rows that tie
test('T11-16 the whole row with the most output is kept, the later one on a tie', () => {
  const [a, b] = [answer('m1', { out: 50, in: 1 }), answer('m1', { out: 10, in: 100 })]
  assert.equal(fieldsOf(main(a, b)).tokens.in, 1)
  assert.equal(fieldsOf(main(b, a)).tokens.in, 1)
  assert.equal(fieldsOf(main(answer('m1', { out: 5, in: 7 }), answer('m1', { out: 5, in: 8 }))).tokens.in, 8)
})

// wrong implementation: NaN (no record can hold it), an unknown model priced at 0, or its tokens dropped with its price
test('T11-17 an unknown model makes its key and the total null, is named, and keeps its tokens; synthetic rows add nothing', () => {
  const { fields, evidence } = runUsage([main(answer('m1', { out: 50 }), answer('m2', { out: 900 }, { model: '<synthetic>' })), agent(BACKEND, answer('m3', { out: 30 }, { model: 'claude-next-9' }))])
  assert.deepEqual(fields.cost_by_role, { main: 1000, [BACKEND]: null })
  assert.deepEqual([fields.cost_micro_usd, fields.unknown_models, evidence.unpriced_requests], [null, ['claude-next-9'], 1])
  assert.deepEqual([fields.tokens.out, fields.models, fields.usage_rows.seen], [80, ['claude-next-9', OPUS], 2])
})

// wrong implementation: a price typed wrong in the table, or read from the wrong column
test('every price is the published one, for a million tokens of each kind', () => {
  const table = [
    [['claude-opus-5-6', 'claude-opus-5-5'], [4, 20, 0.2, 5, 8]],
    [['claude-sonnet-5-6', 'claude-sonnet-5-5'], [2, 10, 0.1, 2.5, 4]],
    [['claude-fable-5-2'], [8, 40, 0.2, 10, 16]],
    [[HAIKU], [0.5, 2.5, 0.05, 0.625, 1]], // a prompt of a million tokens is over the limit of the low price
  ]
  for (const [models, prices] of table) for (const model of models) {
    const costs = ['in', 'out', 'read', 'w5m', 'w1h'].map(kind => fieldsOf(main(answer('m1', { [kind]: MILLION, ...(kind === 'out' && model === HAIKU ? { in: 100_001 } : {}) }, { model }))).cost_micro_usd)
    assert.deepEqual(costs, prices.map((price, i) => Math.round(price * MILLION) + (i === 1 && model === HAIKU ? Math.round(100_001 * 0.5) : 0)), model)
  }
  assert.equal(fieldsOf(main()).rates, recordDigest(RATES))
})

// wrong implementation: the tier picked by the input tokens alone, or >= for >
test('a Haiku request is priced by its whole prompt: input, cache reads and cache writes', () => {
  const cost = tokens => fieldsOf(main(answer('m1', tokens, { model: HAIKU }))).cost_micro_usd
  assert.equal(cost({ in: 10, out: 100, read: 99_990 }), 1051) // 1 + 50 + 999.9 at 100,000 tokens
  assert.equal(cost({ in: 10, out: 100, read: 99_991 }), 5255) // 5 + 250 + 4999.55 at 100,001 tokens
  assert.equal(cost({ in: 10, w5m: 50_000, w1h: 49_991 }), 5 + 31_250 + 49_991, 'cache writes are part of the prompt')
  assert.equal(cost({ w5m: 1000, w1h: 1000 }), 125 + 200)
})

// wrong implementation: the tier picked by the row's sum over its requests, not by each request
test('two Haiku requests behind one row are each priced by their own prompt', () => {
  const half = { in: 60_000 }
  const row = answer('m1', { in: 120_000, iterations: [iteration('message', half), iteration('message', half)] }, { model: HAIKU })
  assert.equal(fieldsOf(main(row)).cost_micro_usd, 12_000)
})

// wrong implementation: a cache read at a tenth of the input price
test('an Opus cache read costs 0.05 of an input token', () => {
  const cost = tokens => fieldsOf(main(answer('m1', tokens))).cost_micro_usd
  assert.equal(cost({ read: MILLION }) / cost({ in: MILLION }), 0.05)
})

const ADVISED = {
  in: 30, out: 12,
  iterations: [iteration('message', { in: 10, out: 5 }), iteration('advisor_message', { in: 1000, out: 100 }, FABLE), iteration('message', { in: 20, out: 7 })],
}
// wrong implementation: the top level alone (the advisor unseen), the top level and every iteration (twice), or the advisor at the row's price
test('the advisor\'s request between two of the row\'s own is added once, at its own price and under its own key', () => {
  const { fields, evidence } = runUsage([main(answer('m1', ADVISED))])
  assert.deepEqual(fields.cost_by_role, { main: 360, advisor_tool: 12_000 })
  assert.deepEqual([fields.cost_micro_usd, fields.tokens], [12_360, { ...zero, in: 1030, out: 112 }])
  assert.deepEqual([fields.models, fields.usage_rows.kept, evidence.iteration_mismatch], [[FABLE, OPUS], 1, 0])
})

// wrong implementation: section-team's advisor section and the advisor tool in one key, or an advisor's model left out of models
test('a plan-advisor agent and an advisor tool call are two keys', () => {
  const fields = fieldsOf(main(answer('m1', ADVISED)), agent('section-team:plan-advisor', answer('m2', { out: 10 }, { model: SONNET })))
  assert.deepEqual(fields.cost_by_role, { main: 360, advisor_tool: 12_000, 'section-team:plan-advisor': 100 })
  assert.deepEqual(fields.models, [FABLE, OPUS, SONNET])
})

// wrong implementation: requests that do not add up priced as they are, or the row's other requests dropped with them
test('message iterations that do not add up to the row are replaced by the row\'s own numbers, counted, and the others still added', () => {
  const row = answer('m1', { out: 50, iterations: [iteration('message', { out: 10 }), iteration('advisor_message', { out: 3 }, SONNET), iteration('message', { out: 20 })] })
  const { fields, evidence } = runUsage([main(row)])
  assert.deepEqual([fields.cost_by_role, fields.tokens.out, evidence.iteration_mismatch], [{ main: 1000, advisor_tool: 30 }, 53, 1])
})

// wrong implementation: a row without iterations counted as a mismatch, or as no request
test('a row with no iterations is one request and no mismatch', () => {
  for (const iterations of [undefined, null, []]) {
    const { fields, evidence } = runUsage([main(answer('m1', { out: 50, iterations }))])
    assert.deepEqual([fields.cost_micro_usd, evidence.iteration_mismatch], [1000, 0], JSON.stringify(iterations))
  }
})

// wrong implementation: only message and advisor iterations read, so a request the row does not sum up is lost
test('another kind of iteration is a request of the row\'s own model and key', () => {
  const row = answer('m1', { out: 50, iterations: [iteration('compaction', { in: 100, out: 10 }), iteration('message', { out: 50 })] })
  const { fields, evidence } = runUsage([main(row)])
  assert.deepEqual([fields.cost_by_role, fields.tokens, evidence.iteration_mismatch], [{ main: 1600 }, { ...zero, in: 100, out: 60 }, 0])
})

// wrong implementation: speed looked for on the iterations, where it never is, so a fast row gets the standard price
test('another speed or region is another price: its key and the total are null, its tokens stay', () => {
  const one = [iteration('message', { out: 50 })]
  for (const other of [{ speed: 'fast' }, { speed: 'fast', iterations: one }, { inference_geo: 'us' }]) {
    const { fields, evidence } = runUsage([main(answer('m1', { out: 50, ...other }))])
    assert.deepEqual([fields.cost_by_role, fields.cost_micro_usd, fields.tokens.out], [{ main: null }, null, 50], JSON.stringify(other))
    assert.deepEqual([evidence.unpriced_requests, fields.unknown_models], [1, []], 'the model is known, its price is not')
  }
  assert.deepEqual(fieldsOf(main(answer('m1', { speed: 'fast' }, { model: 'claude-next-9' }))).unknown_models, ['claude-next-9'])
})

// wrong implementation: a missing key read as another price, so no older transcript has a cost
test('no speed, a null one, standard, and any other region are the published price', () => {
  for (const same of [{}, { speed: null }, { speed: 'standard' }, { inference_geo: null }, { inference_geo: 'not_available' }, { inference_geo: 'global' }]) {
    assert.equal(fieldsOf(main(answer('m1', { out: 50, ...same }))).cost_micro_usd, 1000, JSON.stringify(same))
  }
})

// wrong implementation: the row's speed held against the advisor's request, which has the standard price of its own model
test('an advisor request beside a fast row keeps its price', () => {
  assert.deepEqual(fieldsOf(main(answer('m1', { ...ADVISED, speed: 'fast' }))).cost_by_role, { main: null, advisor_tool: 12_000 })
})

// wrong implementation: an exact match only, or a prefix match that prices a model nobody published a price for
test('a model matches with its date or [1m] left off, and never by its beginning', () => {
  const cost = model => fieldsOf(main(answer('m1', { out: 50 }, { model }))).cost_micro_usd
  for (const model of [`${OPUS}-20261201`, `${OPUS}[1m]`, `${OPUS}-20261201[1m]`]) assert.equal(cost(model), 1000, model)
  for (const model of [`${OPUS}-beta`, 'claude-opus-5', `${OPUS}-2026`, 'constructor', '']) assert.equal(cost(model), null, model)
})

// wrong implementation: an answer that names no model left out, or priced at the last model seen
test('a request with no model has no price, and its tokens count', () => {
  const { fields, evidence } = runUsage([main(answer('m1', { out: 50 }, { model: null }))])
  assert.deepEqual([fields.cost_micro_usd, fields.tokens.out, fields.models, fields.unknown_models, evidence.unpriced_requests], [null, 50, [], [], 1])
})

// wrong implementation: an unsplit write dropped (0), or priced as 1h
test('cache writes with no 5m/1h split, and what a split leaves out, are 5m', () => {
  const written = cache_creation => fieldsOf(main(answer('m1', { w5m: 0, cache_creation_input_tokens: 100, cache_creation }))).tokens
  assert.deepEqual(written(undefined), { ...zero, cache_write_5m: 100 })
  assert.deepEqual(written({ ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 60 }), { ...zero, cache_write_5m: 40, cache_write_1h: 60 })
  assert.deepEqual(runUsage([main(answer('m1', { w5m: 100, w1h: 7 }))]).cache_writes, { w5m_tokens: 100, w1h_tokens: 7 })
})

// wrong implementation: each request rounded (0), or the total rounded from the parts instead of added up from the keys (1)
test('a key is rounded once and the total is the sum of the keys', () => {
  const five = type => agent(type, ...[1, 2, 3, 4, 5].map(n => answer(`m${n}`, { in: 1 }, { model: HAIKU }))) // 5 x 0.1 = 0.5 micro-USD
  const fields = fieldsOf(five('main'), five(BACKEND))
  assert.deepEqual([fields.cost_by_role, fields.cost_micro_usd], [{ main: 1, [BACKEND]: 1 }, 2])
})

// wrong implementation: two agents of one type overwrite each other
test('agents of one type share a key', () => {
  const fields = fieldsOf(main(), agent(REVIEWER, answer('m1', { out: 10 })), agent(REVIEWER, answer('m1', { out: 20 })))
  assert.deepEqual(fields.cost_by_role, { main: 0, [REVIEWER]: 600 })
})

// wrong implementation: the sum of the transcripts that are there, which reads as a cheaper run
test('an agent with no transcript makes its key and every sum null', () => {
  const { fields, cache_writes, evidence } = runUsage([main(answer('m1', { out: 50 })), agent(REVIEWER, answer('m2', { out: 10 })), { key: REVIEWER, text: null }])
  assert.deepEqual(fields.cost_by_role, { main: 1000, [REVIEWER]: null })
  assert.deepEqual([fields.cost_micro_usd, fields.tokens, fields.web_searches, fields.compactions, cache_writes], [null, null, null, null, { w5m_tokens: null, w1h_tokens: null }])
  assert.deepEqual([evidence.missing_transcripts, evidence.unpriced_requests, fields.models], [1, 0, [OPUS]])
})

// wrong implementation: the fee's requests counted once per copied row, or taken from the iterations as well
test('web searches are the kept rows\' own count', () => {
  const searched = out => answer('m1', { out, server_tool_use: { web_search_requests: 2 } })
  assert.equal(fieldsOf(main(searched(1), searched(9)), agent(BACKEND, answer('m1', { server_tool_use: { web_search_requests: 1 } }))).web_searches, 3)
  assert.equal(fieldsOf(main(answer('m1', { out: 1 }))).web_searches, 0)
})

// wrong implementation: a cut line dropped silently, or a count that is no number added as text or as 0
test('a line that is not JSON, or whose counts are no numbers, is counted as unreadable', () => {
  const good = jsonl([answer('m1', { out: 50 })])
  const { fields, evidence } = runUsage([{ key: 'main', text: `${good}\n  \n${good.slice(0, 40)}\n` }, agent(BACKEND, answer('m2', { out: '7' }), answer('m3', { in: -1 }), answer('m4', { iterations: [iteration('message', { out: 1.5 })] }))])
  assert.deepEqual([evidence.unreadable_lines, fields.tokens.out, fields.usage_rows], [4, 50, { seen: 1, kept: 1, no_id: 0 }])
  assert.deepEqual(jsonLines('{"a":1}\r\n\r\nnull\n{"a"'), { rows: [{ a: 1 }, null], unreadable: 1 })
})

// wrong implementation: the CLI version of the first row only, or versions in the order they came
test('cli_seen and models list what the transcripts name, sorted, each once', () => {
  const fields = fieldsOf(main({ type: 'user', version: '2.1.360' }, answer('m1', { out: 1 }, { model: SONNET })), agent(BACKEND, answer('m2', { out: 1 }), answer('m3', { out: 1 })))
  assert.deepEqual([fields.cli_seen, fields.models], [['2.1.353', '2.1.360'], [OPUS, SONNET]])
})
