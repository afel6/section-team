import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Rules several modules share have one definition each, and the others import it: a second copy drifts.
const source = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const importsFrom = (file, name, from) => new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from '[^']*/${from}'`).test(source(file))

const HANDBACK_HOOKS = ['hooks/pre-tool-use.mjs', 'hooks/subagent-stop.mjs']
const SHARED = [
  // The nearest folder with a .git entry, by one path of a folder and by both, and what is said where git refuses the checkout there.
  { name: 'checkoutAbove', home: 'hooks/lib/packet.mjs', users: ['hooks/lib/handback-diff.mjs'], copy: /\bdirname\(/ },
  { name: 'checkoutAbove', home: 'hooks/lib/packet.mjs', users: ['hooks/lib/citation.mjs', 'hooks/pre-tool-use.mjs'], copy: /function checkoutAbove\b/ },
  { name: 'checkoutOf', home: 'hooks/lib/packet.mjs', users: ['hooks/lib/project-settings.mjs'], copy: /inCheckout|function checkoutOf\b/ },
  { name: 'checkoutRefused', home: 'hooks/lib/packet.mjs', users: ['scripts/card.mjs'], copy: /'\.git'|\bfatal: / },
  // A subagent's meta file: its name, and what it says.
  { name: 'META_FILE', home: 'hooks/lib/heads.mjs', users: ['hooks/lib/handback-diff.mjs'], copy: /META_FILE =|meta\\\.json/ },
  { name: 'metaOf', home: 'hooks/lib/heads.mjs', users: ['hooks/lib/handback-diff.mjs'], copy: /function metaOf\b|\.agentType\b/ },
  // Whether a head still works, and since when it does not.
  { name: 'headState', home: 'hooks/lib/heads.mjs', users: ['hooks/lib/handback-diff.mjs'], copy: /\b(?:hasFinished|tailEntries)\b/ },
  // The reviewer calls a hand-back stands on, and what the Packet line of a prompt cites.
  { name: 'reviewsOf', home: 'hooks/lib/grade.mjs', users: ['hooks/lib/handback-diff.mjs'], copy: /isReviewerCall|REVIEWER_TYPES/ },
  { name: 'citationIn', home: 'hooks/lib/packet.mjs', users: ['hooks/lib/citation.mjs', 'hooks/lib/grade.mjs'], copy: /'Packet:|\^Packet: / },
  // The rows of a transcript, and how many were left out.
  { name: 'readRows', home: 'hooks/lib/transcript.mjs', users: ['hooks/lib/grade.mjs'], copy: /readFileSync|JSON\.parse/ },
  // What a builder's hand-back is judged by: the gate, the requirement check and the refusal when the gate breaks.
  { name: 'handbackGate', home: 'hooks/lib/handback-gate.mjs', users: HANDBACK_HOOKS, copy: /function (?:handbackGate|gateReasons)\b|\bgradeCheck\b/ },
  { name: 'handbackSchema', home: 'hooks/lib/handback-gate.mjs', users: HANDBACK_HOOKS, copy: /function handbackSchema\b|\bwriteGap\b/ },
  { name: 'brokenGateReason', home: 'hooks/lib/handback-gate.mjs', users: HANDBACK_HOOKS, copy: /\buncheckedReason\b/ },
  // Git's id of the empty tree.
  { name: 'emptyTree', home: 'hooks/lib/packet.mjs', users: ['kit/lib/judge.mjs'], copy: /emptyTree =|tree 0\\0|mktree|hash-object/ },
]

// wrong implementation: the name exported from one module while another keeps its own copy, under the same name or as an open-coded loop or pattern
test('a rule that several modules share is defined once and imported', () => {
  for (const { name, home, users, copy } of SHARED) {
    assert.ok(new RegExp(`export (?:const|function) ${name}\\b`).test(source(home)), `${home} exports ${name}`)
    for (const file of users) {
      assert.ok(importsFrom(file, name, home.split('/').at(-1)), `${file} imports ${name}`)
      assert.ok(!copy.test(source(file)), `${file} has a copy of ${name}`)
    }
  }
})

// wrong implementation: a function that asks git for an event's checkout, under the name of the one that looks for a .git entry
test('checkoutOf names one function: handback-diff.mjs has no other one of that name', () => {
  assert.ok(!/function checkoutOf\b/.test(source('hooks/lib/handback-diff.mjs')))
})
