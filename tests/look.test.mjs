import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyLook, describeLook, lookFile, parseLook, serializeLook, NOT_VALID_LOOK } from '../hooks/lib/look.mjs'

const NIGHT_CALM = { look: 'night', motion: 'calm' }

test('the look file sits beside names.json', () => {
  assert.equal(lookFile('C:/Users/u'), 'C:/Users/u/.claude/section-team/office.json')
})

test('no file, or a good one, reads with no problem', () => {
  assert.deepEqual(parseLook(null), { look: 'night', motion: 'calm', problem: null })
  assert.deepEqual(parseLook('{"v":1,"look":"yellow","motion":"lively"}'), { look: 'yellow', motion: 'lively', problem: null })
  assert.deepEqual(parseLook('{"v":1,"look":"night","motion":"calm"}'), { look: 'night', motion: 'calm', problem: null })
})

test('a 0.6.0 file holding only the look still reads, as calm; a motion this version does not know reads as calm too', () => {
  assert.deepEqual(parseLook('{"v":1,"look":"yellow"}'), { look: 'yellow', motion: 'calm', problem: null })
  assert.deepEqual(parseLook('{"v":1,"look":"night"}'), { look: 'night', motion: 'calm', problem: null })
  for (const motion of ['"wild"', '5', 'null', '"constructor"', '["lively"]']) {
    assert.deepEqual(parseLook(`{"v":1,"look":"yellow","motion":${motion}}`), { look: 'yellow', motion: 'calm', problem: null }, motion)
  }
})

test('a file that is not valid draws a calm night and says so', () => {
  assert.equal(NOT_VALID_LOOK, 'office.json is not valid')
  for (const text of ['{', '', '[]', 'null', '{"v":2,"look":"yellow"}', '{"v":1,"look":"pink"}', '{"v":1,"look":"constructor"}', '{"v":1,"motion":"lively"}', ' '.repeat(2000)]) {
    assert.deepEqual(parseLook(text), { look: 'night', motion: 'calm', problem: NOT_VALID_LOOK }, JSON.stringify(text.slice(0, 30)))
  }
})

test('saving writes the one shape the reader takes, with v kept at 1', () => {
  assert.equal(serializeLook({ look: 'yellow', motion: 'lively' }), '{"v":1,"look":"yellow","motion":"lively"}')
  for (const look of [NIGHT_CALM, { look: 'yellow', motion: 'lively' }]) assert.deepEqual(parseLook(serializeLook(look)), { ...look, problem: null })
})

test('the command lines name both pairs, and a change keeps the other half', () => {
  assert.equal(describeLook(NIGHT_CALM), 'The office is night and calm. /team office yellow|night or calm|lively changes it.')
  assert.deepEqual(applyLook(NIGHT_CALM, 'yellow'), { line: 'The office is yellow now.', next: { look: 'yellow', motion: 'calm' } })
  assert.deepEqual(applyLook(NIGHT_CALM, 'YELLOW'), { line: 'The office is yellow now.', next: { look: 'yellow', motion: 'calm' } })
  assert.deepEqual(applyLook({ look: 'yellow', motion: 'calm' }, 'yellow'), { line: 'The office is already yellow.' })
  assert.deepEqual(applyLook({ look: 'yellow', motion: 'calm' }, 'lively'), { line: 'The office is lively now.', next: { look: 'yellow', motion: 'lively' } })
  assert.deepEqual(applyLook({ look: 'yellow', motion: 'lively' }, 'Calm'), { line: 'The office is calm now.', next: { look: 'yellow', motion: 'calm' } })
  assert.deepEqual(applyLook(NIGHT_CALM, 'calm'), { line: 'The office is already calm.' })
  const unknown = 'Looks: night, yellow. Motion: calm, lively.'
  assert.deepEqual(applyLook(NIGHT_CALM, 'pink'), { line: `No office look or motion called pink. ${unknown}` })
  assert.equal(applyLook(NIGHT_CALM, 'x'.repeat(200)).line, `No office look or motion called ${'x'.repeat(24)}. ${unknown}`)
  assert.deepEqual(applyLook(NIGHT_CALM, 'constructor'), { line: `No office look or motion called constructor. ${unknown}` })
})
