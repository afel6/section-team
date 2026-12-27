// What a run used, from its transcripts: tokens, cost, models and compactions. An answer is written to a transcript several times while it streams, so
// one message id is one answer in its file; the requests behind the answer (usage.iterations) are what is priced, each by its own model.
// With evidence.unreadable_lines above 0, or an end_reason other than ok, cost and tokens are a lower bound: what the lost lines or the stopped
// process used is in no transcript. The fee for web searches is not in the cost.
import { recordDigest } from '../../hooks/lib/digest.mjs'

// The keys of cost_by_role that are no agent type: the main session, agents of no known type, and the advisor tool's requests, whoever made them.
export const MAIN = 'main'
export const UNKNOWN = 'unknown'
export const ADVISOR_TOOL = 'advisor_tool'

// List prices, https://platform.claude.com/docs/en/about-claude/pricing, read 23 Dec 2026. In nano-USD a token (USD per million tokens x 1000), so
// every price and every sum is an integer. A model has one row per prompt size: the first whose max_prompt the request's prompt does not pass.
const HAIKU_SMALL_PROMPT = 100_000
const NANO_PER_MICRO = 1000
const TOKEN_KEYS = Object.freeze(['in', 'out', 'cache_read', 'cache_write_5m', 'cache_write_1h'])
const price = (max_prompt, ...prices) => ({ max_prompt, ...Object.fromEntries(TOKEN_KEYS.map((key, i) => [key, prices[i]])) })
const OPUS = [price(null, 4000, 20_000, 200, 5000, 8000)]
const SONNET = [price(null, 2000, 10_000, 100, 2500, 4000)]
const HAIKU = [price(HAIKU_SMALL_PROMPT, 100, 500, 10, 125, 200), price(null, 500, 2500, 50, 625, 1000)]
const FABLE = [price(null, 8000, 40_000, 200, 10_000, 16_000)]
export const RATES = Object.freeze({
  unit: 'nano-usd/token',
  models: {
    'claude-opus-5-6': OPUS, 'claude-opus-5-5': OPUS, 'claude-sonnet-5-6': SONNET, 'claude-sonnet-5-5': SONNET, 'claude-haiku-5-5': HAIKU, 'claude-fable-5-2': FABLE,
  },
})
const MODEL_SUFFIX = /(?:-\d{8})?(?:\[1m\])?$/ // a release date, the long-context mark: the same model at the same price
const SYNTHETIC = '<synthetic>' // a row Claude Code wrote itself: no request

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const sum = numbers => numbers.reduce((total, n) => total + n, 0)
const sorted = values => [...new Set(values)].sort()

// The rows of a JSON-lines text, and how many of its lines that are not empty are not JSON.
export function jsonLines(text) {
  const parsed = text.split(/\r?\n/).filter(line => line.trim() !== '').map(line => {
    try {
      return { row: JSON.parse(line) }
    } catch {
      return null
    }
  })
  const good = parsed.filter(line => line !== null)
  return { rows: good.map(line => line.row), unreadable: parsed.length - good.length }
}

const iterationsOf = usage => (Array.isArray(usage.iterations) ? usage.iterations.filter(isObject) : [])
const searchesOf = usage => usage.server_tool_use?.web_search_requests ?? 0

// A count left out is 0. A text, a fraction or a negative number is no count: its row is unreadable, neither added up nor taken as 0.
const isCount = n => n === undefined || n === null || (Number.isSafeInteger(n) && n >= 0)
const isCounted = usage => [
  usage.input_tokens, usage.output_tokens, usage.cache_read_input_tokens, usage.cache_creation_input_tokens, usage.cache_creation?.ephemeral_5m_input_tokens,
  usage.cache_creation?.ephemeral_1h_input_tokens, searchesOf(usage),
].every(isCount)

// The tokens of a row or of one iteration. What the 5m/1h split leaves out of the cache writes, all of them when there is no split, is 5m.
function tokensOf(usage) {
  const { ephemeral_5m_input_tokens: w5m, ephemeral_1h_input_tokens: w1h } = usage.cache_creation ?? {}
  return {
    in: usage.input_tokens ?? 0, out: usage.output_tokens ?? 0, cache_read: usage.cache_read_input_tokens ?? 0,
    cache_write_5m: Math.max(w5m ?? 0, (usage.cache_creation_input_tokens ?? 0) - (w1h ?? 0)), cache_write_1h: w1h ?? 0,
  }
}
const addTokens = list => Object.fromEntries(TOKEN_KEYS.map(key => [key, sum(list.map(tokens => tokens[key]))]))
const isSame = (a, b) => TOKEN_KEYS.every(key => a[key] === b[key])

// One message per id: the whole row with the most output tokens, the later one on a tie. A row with no id is its own.
function onePerMessage(messages) {
  const byId = new Map()
  const loose = []
  for (const message of messages) {
    if (typeof message.id !== 'string' || message.id === '') loose.push(message)
    else if ((message.usage.output_tokens ?? 0) >= (byId.get(message.id)?.usage.output_tokens ?? 0)) byId.set(message.id, message)
  }
  return { kept: [...loose, ...byId.values()], no_id: loose.length }
}

// The API requests behind a kept row, each { key, model, listed, tokens }: listed is false when its price is not the list price. A row's top-level fields
// are the sum of its message iterations; where they are not (isMismatch), or there are none, they are one request. Speed and region stand on the
// row and hold for its own requests, not for the advisor's, which has the list price of its own model.
function requestsOf({ model, usage }, key) {
  const listed = (usage.speed ?? 'standard') === 'standard' && usage.inference_geo !== 'us'
  const requestOf = item => {
    const own = item.type === 'advisor_message' ? { key: ADVISOR_TOOL, listed: true } : { key, listed }
    return { ...own, model: item.model ?? model, tokens: tokensOf(item) }
  }
  const iterations = iterationsOf(usage)
  const messages = iterations.filter(item => item.type === 'message')
  const isMismatch = iterations.length > 0 && !isSame(addTokens(messages.map(tokensOf)), tokensOf(usage))
  const own = iterations.length === 0 || isMismatch ? [{ key, listed, model, tokens: tokensOf(usage) }] : messages.map(requestOf)
  return { isMismatch, requests: [...own, ...iterations.filter(item => item.type !== 'message').map(requestOf)] }
}

const listName = model => String(model).replace(MODEL_SUFFIX, '')
const isKnown = model => Object.hasOwn(RATES.models, listName(model))

// The cost of a request in nano-USD, null when no list price is known for it.
function costOf({ model, listed, tokens }) {
  if (!listed || !isKnown(model)) return null
  const prompt = tokens.in + tokens.cache_read + tokens.cache_write_5m + tokens.cache_write_1h
  const rate = RATES.models[listName(model)].find(({ max_prompt }) => max_prompt === null || prompt <= max_prompt)
  return sum(TOKEN_KEYS.map(kind => tokens[kind] * rate[kind]))
}

// One transcript, read and priced. A missing one (text null) has no requests, and isMissing says that this is no zero.
function readTranscript({ key, text }) {
  const { rows, unreadable } = jsonLines(text ?? '')
  const answers = rows.filter(row => row?.type === 'assistant' && isObject(row.message) && row.message.model !== SYNTHETIC).map(row => row.message)
  const used = answers.filter(({ usage }) => isObject(usage))
  const counted = used.filter(({ usage }) => [usage, ...iterationsOf(usage)].every(isCounted))
  const { kept, no_id } = onePerMessage(counted)
  const read = kept.map(message => requestsOf(message, key))
  return {
    key, isMissing: text === null, unreadable: unreadable + used.length - counted.length, seen: counted.length, kept: kept.length, no_id,
    requests: read.flatMap(row => row.requests).map(request => ({ ...request, cost: costOf(request) })),
    mismatches: read.filter(row => row.isMismatch).length,
    searches: sum(kept.map(({ usage }) => searchesOf(usage))),
    compactions: rows.filter(row => row?.type === 'system' && row.subtype === 'compact_boundary').length,
    models: [...answers, ...used.flatMap(({ usage }) => iterationsOf(usage))].map(({ model }) => model),
    versions: rows.map(row => row?.version),
  }
}

// Micro-USD per key, rounded once per key; null for a key with a request that has no price or an agent that has no transcript.
function costByRole(files, requests) {
  const costs = new Map(files.map(({ key }) => [key, 0]))
  const add = (key, cost) => costs.set(key, cost === null || costs.get(key) === null ? null : (costs.get(key) ?? 0) + cost)
  for (const { key, cost } of requests) add(key, cost)
  for (const { key, isMissing } of files) if (isMissing) add(key, null)
  return Object.fromEntries([...costs].map(([key, nano]) => [key, nano === null ? null : Math.round(nano / NANO_PER_MICRO)]))
}

const names = values => sorted(values.filter(value => typeof value === 'string' && value !== SYNTHETIC && value !== ''))

// The usage of a run, from one { key, text } per agent and one for the main session: key is MAIN, the agent's type or UNKNOWN,
// text the transcript, null when it is missing or cannot be read. Gives the record's keys as they are (fields), the two token counts of cache_ttl
// (cache_writes) and the part of evidence that comes from the transcripts. tokens is the sum over every request, priced or not. With a transcript
// missing, every sum is null: the rest of the run is no measure of the whole.
export function runUsage(transcripts) {
  const files = transcripts.map(readTranscript)
  const total = key => sum(files.map(file => file[key]))
  const requests = files.flatMap(file => file.requests)
  const missing = files.filter(file => file.isMissing).length
  const whole = value => (missing > 0 ? null : value)
  const cost_by_role = costByRole(files, requests)
  const costs = Object.values(cost_by_role)
  const tokens = whole(addTokens(requests.map(request => request.tokens)))
  return {
    fields: {
      tokens, cost_micro_usd: costs.includes(null) ? null : sum(costs), cost_by_role, rates: recordDigest(RATES),
      unknown_models: names(requests.map(request => request.model).filter(model => !isKnown(model))), web_searches: whole(total('searches')),
      compactions: whole(total('compactions')), models: names(files.flatMap(file => file.models)), cli_seen: names(files.flatMap(file => file.versions)),
      usage_rows: { seen: total('seen'), kept: total('kept'), no_id: total('no_id') }, dedupe: 'message.id/file/max-output', cost_source: 'transcript',
    },
    cache_writes: { w5m_tokens: tokens?.cache_write_5m ?? null, w1h_tokens: tokens?.cache_write_1h ?? null },
    evidence: {
      unreadable_lines: total('unreadable'), missing_transcripts: missing, iteration_mismatch: total('mismatches'),
      unpriced_requests: requests.filter(request => request.cost === null).length,
    },
  }
}
