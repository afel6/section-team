// The slice a hand-back is about: one rule for the hand-back schema check (handback-gate.mjs) and the hand-back record (handback-diff.mjs).
import { parseId } from './digest.mjs'
import { subagentBase } from './head-context.mjs'
import { namesSlice, sliceIdIn } from './plan-file.mjs'
import { BUILDER_IDS, sectionIdFromType } from './report.mjs'
import { jobPrompts } from './transcript.mjs'

// The slice ID a builder head's own prompts name, or null: the prompt of its current job, else its first one, as long as no later job's
// prompt names a slice, since the head has then moved on from the first. No other agent has a slice of its own.
function promptSlice(e) {
  if (!BUILDER_IDS.includes(sectionIdFromType(e.agent_type))) return null
  const base = subagentBase(e, e.agent_id)
  if (base === null) return null
  let prompts
  try {
    prompts = jobPrompts(`${base}.jsonl`)
  } catch {
    return null // a transcript that cannot be read names no slice
  }
  const [first, ...later] = prompts
  const current = sliceIdIn(prompts.at(-1), true)
  return current !== null || later.some(namesSlice) ? current : sliceIdIn(first, true)
}

// The slice of the hand-back event e whose REPORT is report: { id, job, local, source, mismatch }. source says where id comes from: card
// (the job card bound to the head; null when it has none or it cannot be read), report (its Slice line), prompt, or none with id, job and
// local null. mismatch is true when the card and the REPORT each name a slice and they differ.
export function headSlice(e, card, report) {
  const fromReport = sliceIdIn(report)
  const [source, id] = [['card', card?.slice ?? null], ['report', fromReport]].find(([, slice]) => slice !== null) ?? ['prompt', promptSlice(e)]
  if (id === null) return { id, job: null, local: null, source: 'none', mismatch: false }
  const { job, local } = parseId(id)
  return { id, job, local, source, mismatch: source === 'card' && fromReport !== null && fromReport !== id }
}
