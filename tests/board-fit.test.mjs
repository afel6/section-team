import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boardOffice, cardWidth, legendRows, PX, restPx } from '../hooks/board-fit.mjs'

// What the desktop board takes besides the office, in px. The desktop app's metrics: a 20 px line, a vertical gap of 10 px, a card's
// border and padding 26 px, the supervisor's double border and padding 30 px, 20 px spare for a line wrapping unforeseen.
const card = (kind, extra = {}) => ({ kind, tokens: '', helpersLine: '', ...extra })

test('the board metrics are the desktop app\'s', () => {
  assert.deepEqual(PX, { gap: 10, doubleBox: 30, box: 26, spare: 20 })
})

test('the legend wraps entry by entry, as wide as its entries in the pane font', () => {
  // Entries of 8, 8, 6, 9 and 7 cells, 2 apart: 46 cells on one row.
  assert.equal(legendRows(200), 1)
  assert.equal(legendRows(46), 1)
  assert.equal(legendRows(45), 2)
  assert.equal(legendRows(26), 2)
  assert.equal(legendRows(20), 3)
  assert.equal(legendRows(9), 5)
  assert.equal(legendRows(4), 5)
})

test('an idle board takes its supervisor box, the legend, their gaps and the spare line', () => {
  // Supervisor 30 + 3 lines, legend 1 line, 2 gaps, spare.
  assert.equal(restPx(100, '', []), 30 + 60 + 20 + 2 * 10 + 20)
  // The team line is a fourth supervisor line; a legend on 2 rows another line.
  assert.equal(restPx(100, 'team tokens 12K · 1 helper', []), 30 + 80 + 20 + 20 + 20)
  assert.equal(restPx(40, '', []), 30 + 60 + 40 + 20 + 20)
})

test('awake sections add their heading and card rows, each row as tall as its tallest card', () => {
  const idle = restPx(100, '', [])
  // One builder: heading, a 10 px gap, one card of 2 lines, and the gap after the group.
  assert.equal(restPx(100, '', [card('builder')]) - idle, 20 + 10 + (26 + 40) + 10)
  // A token line and a helpers line make that card, and so its row, 2 lines taller.
  assert.equal(restPx(100, '', [card('builder', { tokens: '12K tokens', helpersLine: '1 helper' })]) - idle, 20 + 10 + (26 + 80) + 10)
  // Advisors are a group of their own.
  assert.equal(restPx(100, '', [card('builder'), card('advisor')]) - idle, 2 * (20 + 10 + 66 + 10))
  // Three across at 100 columns: four cards make two rows; the second row is as tall as its own card.
  const four = [card('builder', { tokens: '1K' }), card('builder'), card('builder'), card('builder')]
  assert.equal(cardWidth(100), 32)
  assert.equal(restPx(100, '', four) - idle, 20 + 10 + (26 + 60) + (26 + 40) + 10)
  // Two across at 60 columns: three cards make two rows.
  assert.equal(cardWidth(60), 29)
  assert.equal(restPx(60, '', [card('builder'), card('builder'), card('builder')]) - restPx(60, '', []), 20 + 10 + 2 * 66 + 10)
})

test('the office gets the pane height the rest leaves, and that rest grows with the status', () => {
  // 100 columns by 30 rows (600 px), idle: 600 - 150 = 450 px free, under the 521 px of the full width.
  assert.deepEqual(boardOffice(100, 30, '', []), { width: 840, height: 450 })
  // Each status part shrinks the office: a team line, a busy card with two more lines, an advisor, a second card row.
  assert.deepEqual(boardOffice(100, 30, 'team tokens 1K · 0 helpers', []), { width: 840, height: 430 })
  assert.deepEqual(boardOffice(100, 30, '', [card('builder', { tokens: '1K', helpersLine: '1 helper' })]), { width: 840, height: 450 - 146 })
  assert.deepEqual(boardOffice(100, 30, '', [card('builder'), card('advisor')]), { width: 840, height: 450 - 212 })
  assert.deepEqual(boardOffice(100, 30, '', [card('builder'), card('builder'), card('builder'), card('builder')]), { width: 840, height: 450 - 172 })
  // A narrow, short pane with its legend on 2 rows: 340 - 170 px free.
  assert.deepEqual(boardOffice(40, 17, '', []), { width: 336, height: 170 })
  // No height known: the width alone.
  assert.deepEqual(boardOffice(100, undefined, 'x', [card('builder')]), { width: 840, height: 521 })
})
