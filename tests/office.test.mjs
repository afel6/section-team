import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ORDER, SEATED, WALK_MS, PALETTES, LOOKS, MOTIONS, FLOOR, ROOM, CELL, officeFit, officeSvg, officeAlt, creatureSvg, wanderPoints } from '../hooks/office.mjs'
import { CREW } from '../hooks/creatures.mjs'

// WCAG contrast ratio between two #RRGGBB colours.
const luminance = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const NOW = 100000
const WALK = '.wk1{animation:wk1 2.2s ease-in-out -1s both}'
// Every builder in one state with the longest name, all mid-walk: arriving at the desk, or leaving it (free, so a lively office
// also wanders).
const worst = (state = 'running', { look = 'night', motion = 'calm', kind = 'arrive' } = {}) => officeSvg({
  states: Object.fromEntries(ORDER.map(id => [id, state])),
  names: Object.fromEntries(ORDER.map(id => [id, 'ABCDEFGHIJKL'])),
  moves: Object.fromEntries(ORDER.map(id => [id, { kind, at: NOW - 1000 }])),
  now: NOW, look, motion,
})

test('exports', () => {
  assert.equal(ORDER.length, 10)
  assert.deepEqual([...SEATED], ['running', 'waiting', 'problem'])
  assert.equal(WALK_MS, 2200)
  assert.deepEqual(MOTIONS, ['calm', 'lively'])
  assert.match(creatureSvg('backend', 'idle'), /^<svg /)
})

test('the office fits the Svg limit at its worst: every builder arriving at its desk with a problem', () => {
  assert.ok(worst('problem').length < 131072)
})

test('the office holds only plain vector', () => {
  for (const src of [worst(), officeSvg({})]) {
    assert.doesNotMatch(src, /url\(|href|data:|<image|\\|NaN|undefined/)
    assert.doesNotMatch(src, /&(?!amp;|lt;|gt;|quot;)/)
  }
})

test('same input, same source; now moves only delays', () => {
  assert.equal(worst(), worst())
  const strip = s => s.replace(/-?[\d.]+s\b/g, 's')
  assert.equal(strip(officeSvg({ now: 0 })), strip(officeSvg({ now: 5000 })))
})

test('a move that disagrees with the state is ignored', () => {
  assert.equal(
    officeSvg({ states: { backend: 'asleep' }, moves: { backend: { kind: 'arrive', at: 0 } }, now: 0 }),
    officeSvg({ states: { backend: 'asleep' }, now: 0 }))
  assert.equal(
    officeSvg({ states: { backend: 'running' }, moves: { backend: { kind: 'leave', at: 0 } }, now: 0 }),
    officeSvg({ states: { backend: 'running' }, now: 0 }))
})

test('seats: running, waiting and problem sit; done and asleep stroll when lively and stand at home when calm', () => {
  for (const s of ['running', 'waiting', 'problem']) assert.ok(!officeSvg({ states: { backend: s }, motion: 'lively' }).includes('.rm1{'))
  const done = officeSvg({ states: { backend: 'done' }, motion: 'lively' })
  assert.ok(done.includes('.rm1{') && done.includes('class="st-done"'))
  const asleep = officeSvg({ states: { backend: 'asleep' }, motion: 'lively' })
  assert.ok(asleep.includes('.rm1{') && !asleep.includes('class="st-done"'))
  for (const s of ['done', 'asleep']) {
    const calm = officeSvg({ states: { backend: s } })
    assert.ok(!calm.includes('.rm1{') && !calm.includes('class="rm1"') && calm.includes('id="fl1"'), s)
  }
})

test('walk timing', () => {
  const svg = (state, kind, at) => officeSvg({ states: { backend: state }, moves: { backend: { kind, at } }, now: NOW, motion: 'lively' })
  assert.ok(svg('running', 'arrive', 99000).includes(WALK))
  assert.ok(!svg('running', 'arrive', 97000).includes('.wk1{'))
  const leaving = svg('asleep', 'leave', 99000)
  assert.ok(leaving.includes(WALK))
  assert.ok(leaving.includes('.rm1{animation:rm1 28s ease-in-out 1.2s infinite}'))
  // 60 s after leaving: 57.8 s into a 28 s wander, so 1.8 s into its third loop.
  assert.ok(svg('asleep', 'leave', 40000).includes('.rm1{animation:rm1 28s ease-in-out -1.8s infinite}'))
  assert.ok(svg('running', 'arrive', 99000).includes('.wk1 .of-step{animation-delay:-1s}'))
  // Calm keeps the walk to and from the desk; only the stroll after it goes.
  const calm = officeSvg({ states: { backend: 'asleep' }, moves: { backend: { kind: 'leave', at: 99000 } }, now: NOW })
  assert.ok(calm.includes(WALK) && !calm.includes('.rm1{'))
})

test('a creature that never moved strolls on the clock', () => {
  assert.ok(officeSvg({ now: 0, motion: 'lively' }).includes('.rm1{animation:rm1 28s ease-in-out -1.9s infinite}'))
})

test('a name outside the rules falls back to the default', () => {
  const bad = officeSvg({ names: { backend: '<&">' } })
  assert.ok(bad.includes('>Moss</text>') && !bad.includes('<&">'))
  const evil = officeSvg({ names: { backend: 'a\\b url(x)' } })
  assert.ok(evil.includes('>Moss</text>') && !evil.includes('\\') &&!evil.includes('url('))
  assert.match(officeAlt({ states: { backend: 'running' }, names: { backend: '<&">' } }), /Moss \(backend\)/)
  const href = officeSvg({ names: { backend: 'Href' } })
  assert.ok(href.includes('>Moss</text>') && !/href/i.test(href))
  assert.match(officeAlt({ states: { backend: 'running' }, names: { backend: 'xHREFx' } }), /^The office: Moss \(backend\) running/)
})

test('a clock that is not a number draws as time zero', () => {
  for (const now of [NaN, Infinity, -Infinity]) {
    assert.ok(!officeSvg({ now }).includes('NaN'))
    assert.equal(officeSvg({ now }), officeSvg({ now: 0 }))
  }
})

test('the clock hand keeps the real seconds across rebuilds', () => {
  const hand = (now) => /\.of-hand\{[^}]*animation-delay:(-[\d.]+s)\}/.exec(officeSvg({ now }))?.[1]
  assert.equal(hand(5000), '-5s')
  assert.equal(hand(65000), '-5s')
  assert.notEqual(hand(5000), hand(20000))
})

test('in-walk and walk-over strolls line up', () => {
  const delay = (svg) => Number(/\.rm1\{animation:rm1 28s ease-in-out (-?[\d.]+)s infinite\}/.exec(svg)[1])
  const build = (now) => officeSvg({ states: { backend: 'asleep' }, moves: { backend: { kind: 'leave', at: 100000 } }, now, motion: 'lively' })
  const startMs = 101000 + delay(build(101000)) * 1000 // mid-walk build: the stroll starts when the walk ends
  const later = 107000
  assert.equal(startMs, 102200)
  assert.equal(-delay(build(later)), (later - startMs) / 1000)
})

test('default and custom nameplates', () => {
  const svg = officeSvg({ names: { backend: 'Nova' } })
  assert.ok(svg.includes('>Nova</text>') && svg.includes('>Iris</text>'))
  assert.ok(!svg.includes('>Moss</text>'))
})

test('alt text', () => {
  assert.equal(officeAlt({}), 'The office: all ten builders are free, in the corridor.')
  assert.equal(officeAlt({ states: { backend: 'running', frontend: 'done' }, names: { backend: 'Nova' } }),
    'The office: Nova (backend) running at their desks; 9 free in the corridor.')
})

// The look: night (the default) or yellow, chosen per user.
test('night is the default and matches no look', () => {
  assert.deepEqual(LOOKS, ['night', 'yellow'])
  const night = officeSvg({ now: 0 })
  assert.equal(officeSvg({ now: 0, look: 'night' }), night)
  assert.equal(officeSvg({ now: 0, look: 'pink' }), night)
})

test('the yellow look paints the room yellow and keeps the desks', () => {
  const yellow = officeSvg({ now: 0, look: 'yellow' })
  assert.ok(yellow.includes('fill="#FFE9A3"'))
  assert.ok(yellow.includes('fill="#B8691C"'))
  for (const night of ['#2C3454', '#3B4677']) assert.ok(!yellow.includes(night), night)
  for (const src of [yellow, officeSvg({ now: 0 })]) assert.ok(src.includes('fill="#D9A877"'))
})

test('Riva stays easy to see on the yellow rug', () => {
  assert.equal(CREW.testing.fill.body[0], '#FACC15')
  assert.ok(contrast('#FACC15', '#B8691C') >= 2, String(contrast('#FACC15', '#B8691C')))
})

// Poke and fling: every creature is a clickable group, its id by desk number so no name reaches it.
test('every creature is flingable, ids by desk number', () => {
  const src = officeSvg({ now: 0 })
  ORDER.forEach((_, i) => assert.equal(src.split(`id="fl${i}"`).length - 1, 1, `fl${i}`))
  assert.equal(src.split('id="fl').length - 1, 10)
  const odd = officeSvg({ now: 0, names: Object.fromEntries(ORDER.map(id => [id, 'Ri va'])) })
  assert.deepEqual(odd.match(/id="[^"]*"/g), src.match(/id="[^"]*"/g))
})

test('a walking creature flies inside its walk', () => {
  const src = worst()
  const after = src.slice(src.indexOf('class="wk1"'))
  const next = after.indexOf('class="wk', 1)
  assert.ok(after.indexOf('id="fl1"') > 0 && after.indexOf('id="fl1"') < next)
})

test('the yellow office with ten flights fits the limit and stays plain vector', () => {
  const src = worst('problem', { look: 'yellow' })
  assert.ok(src.length < 131072)
  assert.doesNotMatch(src, /url\(|href|data:|<image|\|NaN|undefined|\son\w+=|<script/)
  assert.doesNotMatch(src, /&(?!amp;|lt;|gt;|quot;)/)
})

// The wander: every free creature roams the floor in 2D on its own loop, the same on every render.
const MIXED = {
  states: { frontend: 'running', backend: 'waiting', testing: 'done', security: 'problem' },
  names: { frontend: 'Iris', testing: 'Riva' },
  now: NOW,
}
const translates = (frames) => [...frames.matchAll(/translate\((-?[\d.]+)px,(-?[\d.]+)px\)/g)].map(m => ({ dx: Number(m[1]), dy: Number(m[2]) }))
const roamFrames = (src, i) => /@keyframes rm\d+\{(?:[^{}]*\{[^{}]*\})*\}/g[Symbol.match](src).find(k => k.startsWith(`@keyframes rm${i}{`))

test('free creatures wander in two dimensions in the lively office, starting and ending at home', () => {
  const src = officeSvg({ now: 0, motion: 'lively' })
  ORDER.forEach((_, i) => {
    const frames = roamFrames(src, i)
    assert.ok(frames, `rm${i}`)
    const moves = translates(frames)
    assert.ok(moves.length >= 4, `rm${i} has ${moves.length} stops`)
    assert.ok(moves.some(m => Math.abs(m.dx) >= 20) && moves.some(m => Math.abs(m.dy) >= 20), `rm${i} moves in x and y: ${frames}`)
    assert.deepEqual([moves[0], moves.at(-1)], [{ dx: 0, dy: 0 }, { dx: 0, dy: 0 }], `rm${i} starts and ends at home`)
    assert.ok(frames.includes(`@keyframes rm${i}{0%,`) && frames.includes('100%{'), frames)
  })
})

test('every stop of every wander stays on the free floor, and flings from there stay in the room', () => {
  const src = officeSvg({ now: 0, motion: 'lively' })
  ORDER.forEach((_, i) => {
    const points = wanderPoints(i)
    const [home] = points
    for (const { dx, dy } of translates(roamFrames(src, i))) {
      const x = home.x + dx
      const y = home.y + dy
      assert.ok(x >= FLOOR.x0 && x <= FLOOR.x1 && y >= FLOOR.y0 && y <= FLOOR.y1, `rm${i} stop ${x},${y}`)
      // A fling flies up to 144 units toward the middle and the creature is 44 either side: still inside 0..1000.
      assert.ok(home.x < 500 ? x + 144 + 44 <= 1000 : x - 144 - 44 >= 0, `rm${i} fling from ${x}`)
    }
  })
  // The floor lies between the top row's desks (front at 256) and the bottom row's chairs (top at 487); a creature's head, 88 above
  // its feet, stays under the top row's nameplates (bottom at 246).
  assert.ok(FLOOR.y0 - 88 >= 246 && FLOOR.y1 < 487 && FLOOR.x0 >= 44 && FLOOR.x1 <= 956)
})

test('each creature has its own wander, seeded by its desk, so a redraw never moves it', () => {
  const paths = ORDER.map((_, i) => JSON.stringify(wanderPoints(i)))
  assert.equal(new Set(paths).size, ORDER.length)
  assert.deepEqual(ORDER.map((_, i) => JSON.stringify(wanderPoints(i))), paths)
  assert.equal(officeSvg({ ...MIXED, motion: 'lively' }), officeSvg({ ...MIXED, motion: 'lively' }))
})

// How many elements are open at index i of an SVG source: 1 means a direct child of the root svg.
const depthAt = (src, i) => [...src.slice(0, i).matchAll(/<(\/?)[a-zA-Z][^>]*?(\/?)>/g)].reduce((d, m) => (m[1] ? d - 1 : m[2] ? d : d + 1), 0)

test('the hover zones lie under the crew, cover the room, and turn each creature\'s eyes', () => {
  for (const look of LOOKS) {
    const src = officeSvg({ ...MIXED, look })
    const zones = src.match(/<rect class="z\d+"[^>]*\/>/g) ?? []
    assert.equal(zones.length, 12)
    assert.ok(zones.every(z => z.includes('fill-opacity="0"')))
    const firstZone = src.indexOf('<rect class="z0"')
    const crew = src.indexOf('<g class="crew">')
    assert.ok(firstZone > src.indexOf('</style>') && firstZone < crew, 'zones after the room, before the crew')
    // Siblings of the crew right under the svg, so the ~ rules reach it: a wrapper around the zones would break the eyes.
    for (let k = 0; k < 12; k++) assert.equal(depthAt(src, src.indexOf(`<rect class="z${k}"`)), 1, `z${k}`)
    assert.equal(depthAt(src, crew), 1, 'crew')
    assert.ok(src.indexOf('id="fl0"') > crew, 'creatures inside the crew')
    assert.equal(src.split('class="cr-eye"').length - 1, 10)
    ORDER.forEach((_, i) => assert.equal(src.split(`~.crew #fl${i} .cr-eye{transform:translate(`).length - 1, 12, `fl${i}`))
    // The crew lets the pointer through to the zones, except on the creatures.
    assert.ok(src.includes('.crew{pointer-events:none}') && /\.grab\{[^}]*pointer-events:auto/.test(src))
  }
  // Pointer to the room's left: a creature on the right looks left.
  const src = officeSvg({ now: 0 })
  const look = (z, i) => /translate\((-?[\d.]+)px,(-?[\d.]+)px\)/.exec(src.split(`.z${z}:hover~.crew #fl${i} .cr-eye{`)[1]).slice(1).map(Number)
  assert.ok(look(4, 9)[0] < -1, String(look(4, 9)))
  assert.ok(look(7, 0)[0] > 1, String(look(7, 0)))
  for (const z of [0, 11]) for (const i of [0, 9]) assert.ok(Math.hypot(...look(z, i)) <= 2.4, `${z} ${i}`)
})

test('hovering a creature hops it, pops a heart and names it in a tooltip', () => {
  const src = officeSvg(MIXED)
  assert.ok(src.includes('.grab:hover .hop,.grab:focus-visible .hop{animation:of-hop'))
  assert.ok(src.includes('.grab:hover .joy,.grab:focus-visible .joy{animation:of-joy'))
  // Keyboard: each creature takes the focus in turn, shows a ring, and hops as on hover.
  assert.equal(src.split('class="grab" tabindex="0"').length - 1, 10)
  assert.ok(src.includes('.grab:focus-visible{outline:'))
  assert.ok(src.includes('.grab:active .hop{animation:none}'), 'a press holds the hop so the squish reads')
  assert.equal(src.split('<g class="hop">').length - 1, 10)
  assert.equal(src.split('class="joy" opacity="0"').length - 1, 10)
  assert.ok(src.includes('<g id="fl0" class="grab" tabindex="0"><title>Iris (frontend) is running. Click to fling.</title>'))
  assert.ok(src.includes('<title>Moss (backend) is waiting. Click to fling.</title>'))
  assert.ok(src.includes('<title>Riva (testing) is done. Click to fling.</title>'))
  assert.ok(src.includes('<title>Ward (security) has a problem. Click to fling.</title>'))
  assert.ok(src.includes('<title>Rigg (devops) is asleep. Click to fling.</title>'))
  // A state the board does not know reads as asleep, never as itself.
  const odd = officeSvg({ states: { backend: '<b>' } })
  assert.ok(odd.includes('<title>Moss (backend) is asleep. Click to fling.</title>') && !odd.includes('<b>'))
})

// The desks' front (#B07C52), the largest desk face a focus ring crosses. Their top (#D9A877) is lighter: no one colour reaches 3:1
// against both it and the night wall, so the night ring is light and passes the wall, the rug and the desk front.
const DESK_FRONT = '#B07C52'

test('each look draws its own focus ring, at least 3:1 against its wall, its rug and the desks', () => {
  for (const look of LOOKS) {
    const src = officeSvg({ ...MIXED, look })
    const ring = /\.grab:focus-visible\{outline:2px solid (#[0-9A-F]{6});outline-offset:2px\}/.exec(src)?.[1]
    assert.equal(ring, PALETTES[look].ring, look)
    for (const [what, colour] of [['wall', PALETTES[look].wall], ['rug', PALETTES[look].rug], ['desk', DESK_FRONT]]) {
      assert.ok(contrast(ring, colour) >= 3, `${look} ring on ${what}: ${contrast(ring, colour).toFixed(2)}`)
    }
  }
  assert.notEqual(PALETTES.night.ring, PALETTES.yellow.ring)
})

// 0.6.2: a mouse click focuses a creature (tabindex="0") and Chromium drew its own gold `:focus` outline, a square round the
// creature, while the look's ring is for keyboard focus alone. The plain-focus outline is turned off before the ring rule.
test('a creature focused by a mouse click draws no outline; keyboard focus still draws the look\'s ring', () => {
  for (const look of LOOKS) {
    for (const motion of MOTIONS) {
      const src = officeSvg({ ...MIXED, look, motion })
      const off = src.indexOf('.grab:focus{outline:none}')
      const ring = src.indexOf(`.grab:focus-visible{outline:2px solid ${PALETTES[look].ring}`)
      assert.ok(off >= 0, `${look}/${motion}: no plain-focus reset`)
      assert.ok(ring > off, `${look}/${motion}: the keyboard ring must come after the reset, so it wins`)
    }
  }
})

test('no hover or focus animation loops forever: the hop and the heart play twice', () => {
  for (const motion of MOTIONS) {
    const src = officeSvg({ ...MIXED, motion })
    const css = src.slice(src.indexOf('<style>'), src.indexOf('</style>'))
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => /:hover|:focus/.test(m[1]))
    assert.ok(rules.length > 0)
    for (const [, selector, body] of rules) assert.ok(!body.includes('infinite'), `${selector}{${body}}`)
    assert.ok(css.includes('.grab:hover .hop,.grab:focus-visible .hop{animation:of-hop 1.3s ease-in-out 2}'))
    assert.ok(css.includes('.grab:hover .joy,.grab:focus-visible .joy{animation:of-joy 1.3s ease-out 2}'))
  }
})

test('reduced motion stops the wander, walks and hops, leaves the easter eggs only their fades, and keeps the picture', () => {
  for (const motion of MOTIONS) {
    const src = officeSvg({ ...MIXED, motion })
    assert.ok(src.includes('@media (prefers-reduced-motion: reduce){.cr-svg *{animation:none !important;transition:none !important}}'))
    // A CSS transform masks a SMIL transform animation: the team hop (on .cheer), the wiggle (.toy) and the rise (.bloom).
    assert.ok(src.includes('@media (prefers-reduced-motion: reduce){.grab:hover .joy,.grab:focus-visible .joy{opacity:1}.cheer,.toy,.bloom{transform:none}}'))
    assert.ok(src.includes('<g class="crew">') && src.includes('id="fl9"'))
  }
})

test('motion stays light: transform and opacity only, no filter, a layer only for the groups that travel', () => {
  for (const [look, motion] of LOOKS.flatMap(l => MOTIONS.map(m => [l, m]))) {
    const src = officeSvg({ ...MIXED, look, motion })
    assert.doesNotMatch(src, /filter/)
    for (const anim of src.match(/<animate\w*[^>]*>/g) ?? []) assert.match(anim, /attributeName="(transform|opacity)"|<animateMotion /, anim)
    const css = src.slice(src.indexOf('<style>'), src.indexOf('</style>'))
    const animated = [...css.matchAll(/@keyframes [\w-]+\{((?:[^{}]*\{[^{}]*\})*)\}/g)].flatMap(m => [...m[1].matchAll(/\{([^{}]*)\}/g)].map(b => b[1]))
    for (const block of animated) for (const decl of block.split(';')) assert.match(decl.split(':')[0], /^(transform|opacity)$/, block)
    assert.deepEqual(css.match(/[^{}]*\{[^{}]*will-change[^{}]*\}/g), ['g[class^=rm],g[class^=wk]{will-change:transform}'])
  }
})

test('both looks, calm and lively, stay under 100,000 characters, at a typical board and at their worst', () => {
  for (const look of LOOKS) for (const motion of MOTIONS) {
    assert.ok(officeSvg({ ...MIXED, look, motion }).length < 100000, `${look} ${motion}`)
    const all = worst('problem', { look, motion })
    assert.ok(all.length < 100000, `${look} ${motion} worst ${all.length}`)
    assert.ok(officeSvg({ now: NOW, look, motion }).length < 100000, `${look} ${motion} all free`)
    // The heaviest lively board: every builder leaving its desk, so each carries both its walk and its wander.
    const leaving = worst('asleep', { look, motion, kind: 'leave' })
    if (motion === 'lively') ORDER.forEach((_, i) => assert.ok(leaving.includes(`.wk${i}{`) && leaving.includes(`.rm${i}{`), `wk${i} rm${i}`))
    assert.ok(leaving.length < 100000, `${look} ${motion} all leaving ${leaving.length}`)
  }
})

// Calm (the default) is a status picture: no wander and no easter eggs. Lively adds both.
test('calm is the default, and a motion this version does not know is calm', () => {
  const calm = officeSvg(MIXED)
  assert.equal(officeSvg({ ...MIXED, motion: 'calm' }), calm)
  assert.equal(officeSvg({ ...MIXED, motion: 'wild' }), calm)
  assert.notEqual(officeSvg({ ...MIXED, motion: 'lively' }), calm)
})

test('calm has no wander and no easter eggs, but keeps the bob, the hover, the eyes and the fling', () => {
  const calm = officeSvg({ now: 0 })
  assert.doesNotMatch(calm, /@keyframes rm|class="rm\d|id="clk"|id="pl\d"|clk\.click|pl\d\.click|class="toy"|class="bloom"|class="cheer"/)
  assert.ok(calm.includes('cr-sit') && calm.includes('.grab:hover .hop') && calm.includes('.cr-eye{transform:translate(') && calm.includes('begin="fl0.click"'))
  const lively = officeSvg({ now: 0, motion: 'lively' })
  ORDER.forEach((_, i) => assert.ok(lively.includes(`@keyframes rm${i}{`) && lively.includes(`class="rm${i}"`), `rm${i}`))
})

const smil = (src, begin) => (src.match(/<(?:animate|animateTransform|animateMotion|set)\b[^>]*>/g) ?? []).filter(a => a.includes(`begin="${begin}`))
const secs = (anim, attr) => Number(new RegExp(`${attr}="(?:[a-z0-9]+\\.click\\+)?([\\d.]+)s"`).exec(anim)?.[1] ?? 0)

test('lively easter egg: a click on the wall clock hops the whole crew once, staggered, within 1.2 s', () => {
  const src = officeSvg({ ...MIXED, motion: 'lively' })
  assert.ok(src.includes('<g id="clk" class="toy"><title>Click for a team hop</title>'))
  const hops = smil(src, 'clk.click')
  assert.equal(hops.length, 10)
  const offsets = hops.map(a => secs(a, 'begin'))
  assert.ok(new Set(offsets).size > 1, 'staggered')
  for (const a of hops) {
    assert.match(a, /attributeName="transform" type="translate"/)
    assert.doesNotMatch(a, /repeatCount|repeatDur|indefinite/)
    assert.ok(secs(a, 'begin') + secs(a, 'dur') <= 1.2, a)
  }
  // Each hop moves a cheer group of its own inside the creature's squish group (whose press transition on transform would hide a
  // SMIL transform), and reduced motion pins it with a CSS transform.
  ORDER.forEach((_, i) => {
    const squish = src.slice(src.indexOf(`id="fl${i}"`)).split('<g class="squish">')[1].split('<text class="oops"')[0]
    assert.ok(squish.startsWith('<g class="cheer">'), `fl${i}`)
    assert.equal(smil(squish, 'clk.click').length, 1, `fl${i}`)
  })
})

test('lively easter egg: a click on a plant wiggles it and pops a flower that fades, within 1.2 s', () => {
  const src = officeSvg({ ...MIXED, motion: 'lively' })
  for (const id of ['pl0', 'pl1']) {
    assert.ok(src.includes(`<g id="${id}" class="toy"><title>Click to wiggle</title>`), id)
    const anims = smil(src, `${id}.click`)
    assert.ok(anims.some(a => a.includes('type="rotate"')), `${id} wiggles`)
    assert.ok(anims.some(a => a.includes('attributeName="opacity"') && a.includes('values="0;')), `${id} flower fades in and out`)
    for (const a of anims) {
      assert.doesNotMatch(a, /repeatCount|repeatDur|indefinite/)
      assert.ok(secs(a, 'dur') <= 1.2, a)
    }
  }
  assert.equal(src.split('<g class="bloom" opacity="0">').length - 1, 2)
})

test('the toys sit over the hover zones and under the crew, so a click reaches them and they cover no one', () => {
  for (const motion of MOTIONS) {
    const src = officeSvg({ ...MIXED, motion })
    const clock = src.indexOf('class="of-hand"')
    assert.ok(clock > src.indexOf('<rect class="z11"') && clock < src.indexOf('<g class="crew">'), motion)
  }
  const src = officeSvg({ ...MIXED, motion: 'lively' })
  assert.ok(src.indexOf('id="pl1"') < src.indexOf('<g class="crew">'))
  assert.ok(src.includes('.toy{cursor:pointer;'))
})

test('the lively office stays plain vector, with no script and no event attribute, at its worst', () => {
  for (const look of LOOKS) {
    for (const free of [worst('problem', { look, motion: 'lively' }), worst('asleep', { look, motion: 'lively', kind: 'leave' }), officeSvg({ now: NOW, look, motion: 'lively' })]) {
      assert.doesNotMatch(free, /url\(|href|data:|<image|\\|NaN|undefined|\son\w+=|<script|indefinite|repeatCount/)
      assert.doesNotMatch(free, /&(?!amp;|lt;|gt;|quot;)/)
    }
  }
})

// 0.6.2: the office fits its pane's width and height. A pane is told its size in cells alone; the desktop app's cell is 1ch by 1lh
// of its body text, 8.4 by 20 CSS px. The frame takes the pane's width, and its height is the room's shape cut down to the rows
// the rest of the board leaves free. The desktop fills the frame with the drawing at the room's shape (the svg's default `meet`),
// so what shows is the room scaled to the smaller of the two ratios, centred: whole, never stretched, never clipped.
const drawn = ({ width, height }) => {
  const scale = Math.min(width / ROOM.w, height / ROOM.h)
  return { w: ROOM.w * scale, h: ROOM.h * scale }
}
test('the office fits a narrow pane, half and full windows, a tall and a short pane: whole, at its shape, no scroll', () => {
  assert.deepEqual(CELL, { w: 8.4, h: 20 })
  // [name, columns, free rows, frame, which side binds]
  const SIZES = [
    ['narrow pane', 36, 30, { width: 302, height: 187 }, 'width'],
    ['half window', 88, 33, { width: 739, height: 458 }, 'width'],
    ['full window', 214, 33, { width: 1797, height: 660 }, 'height'],
    ['tall pane', 60, 80, { width: 504, height: 312 }, 'width'],
    ['short pane', 150, 12, { width: 1260, height: 240 }, 'height'],
  ]
  for (const [name, columns, rows, frame, bound] of SIZES) {
    const fit = officeFit(columns, rows)
    assert.deepEqual(fit, frame, name)
    // Inside the pane: no wider than its columns, no taller than its free rows, so nothing is clipped and nothing scrolls.
    assert.ok(fit.width <= columns * CELL.w, `${name}: wider than the pane`)
    assert.ok(fit.height <= rows * CELL.h, `${name}: taller than the free rows`)
    const room = drawn(fit)
    assert.ok(Math.abs(room.w / room.h - ROOM.w / ROOM.h) < 1e-9, `${name}: not at the room's shape`)
    // It uses the room it has: the binding side is filled to the pixel the rounding leaves.
    if (bound === 'width') assert.ok(fit.width - room.w < 1, `${name}: not the pane's full width`)
    else assert.ok(fit.height - room.h < 1 && fit.height === rows * CELL.h, `${name}: not the free height`)
  }
})

test('with no free height known the office takes the pane\'s width; a pane too short for it keeps it 240 px wide and scrolls', () => {
  assert.deepEqual(officeFit(100), { width: 840, height: 521 })
  // Fewer than 8 free rows (149 px) would draw the creatures too small to read: the office stops there.
  assert.deepEqual(officeFit(100, 3), { width: 840, height: 149 })
  assert.deepEqual(officeFit(100, -4), { width: 840, height: 149 })
  // Never past the engine's 4096 px, never under 1 px.
  assert.deepEqual(officeFit(1000), { width: 4096, height: 2540 })
  assert.deepEqual(officeFit(0, 10), { width: 1, height: 1 })
})
