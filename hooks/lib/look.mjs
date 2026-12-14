import { LOOKS, MOTIONS } from '../office.mjs'

// The office look and motion, saved per user beside names.json: {"v":1,"look":"yellow","motion":"lively"}. No file means night;
// a missing or unknown motion means calm, so a file from 0.6.0 that holds only the look still reads.
export const DEFAULT_LOOK = 'night'
export const DEFAULT_MOTION = 'calm'
export const NOT_VALID_LOOK = 'office.json is not valid'
export const NO_HOME_LOOK = 'The office look needs USERPROFILE or HOME to be set.'
// The file holds one short line; anything longer is not one this plugin wrote.
const MAX_FILE = 1024
// How much of an unknown word the reply echoes back.
const MAX_ECHO = 24
const DEFAULT = { look: DEFAULT_LOOK, motion: DEFAULT_MOTION }

export const lookFile = (home) => `${home}/.claude/section-team/office.json`
export const serializeLook = ({ look, motion }) => JSON.stringify({ v: 1, look, motion })
export const LOOK_COMMAND = '/team office yellow|night or calm|lively'
export const describeLook = ({ look, motion }) => `The office is ${look} and ${motion}. ${LOOK_COMMAND} changes it.`

export function parseLook(text) {
  if (text == null) return { ...DEFAULT, problem: null }
  let doc = null
  if (text.length <= MAX_FILE) {
    try { doc = JSON.parse(text) } catch { doc = null }
  }
  const good = doc !== null && typeof doc === 'object' && doc.v === 1 && LOOKS.includes(doc.look)
  if (!good) return { ...DEFAULT, problem: NOT_VALID_LOOK }
  return { look: doc.look, motion: MOTIONS.includes(doc.motion) ? doc.motion : DEFAULT_MOTION, problem: null }
}

// `/team office <raw>`: the reply line, and the look and motion to save when either changes.
export function applyLook(current, raw) {
  const word = raw.toLowerCase()
  const field = LOOKS.includes(word) ? 'look' : MOTIONS.includes(word) ? 'motion' : null
  if (field === null) {
    return { line: `No office look or motion called ${raw.slice(0, MAX_ECHO)}. Looks: ${LOOKS.join(', ')}. Motion: ${MOTIONS.join(', ')}.` }
  }
  if (current[field] === word) return { line: `The office is already ${word}.` }
  return { line: `The office is ${word} now.`, next: { look: current.look, motion: current.motion, [field]: word } }
}
