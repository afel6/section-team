// The Team Board office: ten desks, each builder's creature at its desk while its section has work,
// wandering the floor between the two rows while it is free.
import { CREW, buildCreature, r2, join, ell, poly, rrect, bar } from './creatures.mjs';
import { NAME_RE } from './lib/names.mjs';
import { flingMarkup } from './fling.mjs';

const CREW_CSS = ".cr-svg{overflow:visible}.cr-svg g,.cr-svg path{transform-box:fill-box}.cr-sit{animation:cr-sit 3.8s ease-in-out infinite;transform-origin:50% 100%}.cr-hover{animation:cr-hover 4.4s ease-in-out infinite}.cr-blink{animation:cr-blink 5.2s infinite;transform-origin:50% 50%}.cr-sway{animation:cr-sway 3.4s ease-in-out infinite;transform-origin:50% 100%}.cr-twitch{animation:cr-twitch 4.6s ease-in-out infinite;transform-origin:50% 100%}.cr-wag{animation:cr-wag 1.6s ease-in-out infinite;transform-origin:0% 100%}.cr-wave{animation:cr-wave 2.8s ease-in-out infinite;transform-origin:50% 0%}.cr-float{animation:cr-float 3.2s ease-in-out infinite}.cr-tilt{animation:cr-tilt 3.6s ease-in-out infinite;transform-origin:30% 30%}.cr-glow{animation:cr-glow 2.4s ease-in-out infinite}.cr-gear{animation:cr-spin 2.4s linear infinite;transform-origin:50% 50%}.cr-dots{animation:cr-glow 1.4s ease-in-out infinite}.cr-spark{animation:cr-twinkle 1.6s ease-in-out infinite;transform-origin:50% 50%}.cr-z{animation:cr-z 3s ease-in-out infinite}.st-running .cr-sit,.st-running .cr-hover{animation-duration:1.1s}.st-waiting .cr-look{animation:cr-look 3.4s ease-in-out infinite}.st-done .cr-sit,.st-done .cr-hover{animation:cr-hop 1.5s ease-in-out infinite;transform-origin:50% 100%}.st-problem .cr-sit,.st-problem .cr-hover{animation:cr-shake 2.6s ease-in-out infinite}.st-asleep .cr-sit,.st-asleep .cr-hover{animation:cr-breathe 5.5s ease-in-out infinite;transform-origin:50% 100%}.st-asleep .cr-blink,.st-done .cr-blink{animation:none}@keyframes cr-sit{0%,100%{transform:translateY(0) scale(1,1)}50%{transform:translateY(-1.2px) scale(.99,1.015)}}@keyframes cr-hover{0%,100%{transform:translateY(0)}50%{transform:translateY(-3px)}}@keyframes cr-blink{0%,93%,100%{transform:scaleY(1)}96%{transform:scaleY(.12)}}@keyframes cr-sway{0%,100%{transform:rotate(-5deg)}50%{transform:rotate(5deg)}}@keyframes cr-twitch{0%,78%,100%{transform:rotate(0)}84%{transform:rotate(-7deg)}90%{transform:rotate(4deg)}}@keyframes cr-wag{0%,100%{transform:rotate(-8deg)}50%{transform:rotate(10deg)}}@keyframes cr-wave{0%,100%{transform:skewX(-5deg)}50%{transform:skewX(5deg)}}@keyframes cr-float{0%,100%{transform:translateY(0)}50%{transform:translateY(-2px)}}@keyframes cr-tilt{0%,100%{transform:rotate(-4deg)}50%{transform:rotate(5deg)}}@keyframes cr-glow{0%,100%{opacity:.35}50%{opacity:1}}@keyframes cr-spin{to{transform:rotate(360deg)}}@keyframes cr-twinkle{0%,100%{transform:scale(.7);opacity:.6}50%{transform:scale(1.15);opacity:1}}@keyframes cr-z{0%{transform:translateY(2px);opacity:0}30%{opacity:1}100%{transform:translateY(-4px);opacity:0}}@keyframes cr-look{0%,100%{transform:translateX(0)}25%,40%{transform:translateX(-2px)}60%,75%{transform:translateX(2px)}}@keyframes cr-hop{0%,60%,100%{transform:translateY(0) scale(1,1)}20%{transform:translateY(-5px) scale(.97,1.04)}40%{transform:translateY(0) scale(1.05,.94)}}@keyframes cr-shake{0%,70%,100%{transform:translateX(0)}74%,82%{transform:translateX(-1.2px)}78%,86%{transform:translateX(1.2px)}}@keyframes cr-breathe{0%,100%{transform:scale(1,1)}50%{transform:scale(1.03,.97)}}@media (prefers-reduced-motion: reduce){.cr-svg *{animation:none !important;transition:none !important}}";
const SCALE = 1.1;
const ROOM = { w: 1000, h: 620 };
// The desktop app's pane cell in CSS px: 1ch by 1lh of its body text (anthropic-sans, 14 px on a 20 px line), measured in that
// font. A pane is told its size in cells alone (bodyColumns, scroll.bodyRows).
const CELL = { w: 8.4, h: 20 };
// When the free height binds, the drawn room is kept at least this wide, as narrower the creatures get too small to read: the
// office stops shrinking there and the pane scrolls. (On a pane narrower than this the frame is narrower too.)
const MIN_FIT_W = 240;
const MIN_FIT_H = Math.round((MIN_FIT_W * ROOM.h) / ROOM.w);
// The engine's limit for an Svg's width and height.
const MAX_SVG_PX = 4096;

// The office's frame for a pane `columns` wide with `freePx` of its height left by the rest of the board (undefined: not known).
// The frame takes the pane's width; its height is the room's shape at that width, cut down to the free height. The desktop app
// fills the frame with the drawing at the room's shape, centred, and keeps the frame within the pane: whole, never stretched.
function officeFit(columns, freePx) {
  const width = Math.min(MAX_SVG_PX, Math.max(1, Math.floor(columns * CELL.w)));
  const full = Math.max(1, Math.round((width * ROOM.h) / ROOM.w));
  const free = freePx === undefined ? full : Math.floor(freePx);
  return { width, height: Math.min(full, Math.max(MIN_FIT_H, free)) };
}
const ROWS = [
  { base: 205, sections: ['frontend', 'backend', 'database', 'testing', 'security'] },
  { base: 545, sections: ['devops', 'uiux', 'docs', 'ai-llm', 'mobile'] },
];
const ORDER = ROWS.flatMap((row) => row.sections);
const SEATED = new Set(['running', 'waiting', 'problem']);
const WALK_MS = 2200;
const WALK_S = WALK_MS / 1000;
const CHAIR = {
  frontend: '#5B34C9', backend: '#3F7F2A', database: '#B5793F', testing: '#A16207', security: '#3730A3',
  devops: '#0F766E', uiux: '#B45FC2', docs: '#C2703A', 'ai-llm': '#0284C7', mobile: '#C2551A',
};
const OFFICE_CSS = '.of-glow{animation:cr-glow 1.8s ease-in-out infinite}'
  + '.of-glow2{animation:cr-glow 2.6s ease-in-out -1s infinite}'
  + '.of-step{animation:of-step .37s ease-in-out 6}'
  + '@keyframes of-step{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}'
  // The crew layer lets the pointer through to the gaze zones beneath it, except on the creatures themselves.
  + '.crew{pointer-events:none}'
  // Poke and fling (fling.mjs): the flight's rotate centre is in room units, so its group keeps the view box, not its own box.
  + '.cr-svg .grab{cursor:grab;pointer-events:auto;transform-box:view-box;transform-origin:0 0}.cr-svg .grab:active{cursor:grabbing}'
  + '.squish{transform-origin:50% 100%;transition:transform .12s}.grab:active .squish{transform:scale(1.15,.82)}.grab:active .oops{opacity:1}'
  // Hover or keyboard focus (its ring colour is the look's, ringCss): a squash-and-stretch hop and a heart, twice, so a creature
  // left under the pointer settles; a press holds the hop so the squish reads.
  + '.hop{transform-origin:50% 100%}.grab:hover .hop,.grab:focus-visible .hop{animation:of-hop 1.3s ease-in-out 2}.grab:active .hop{animation:none}'
  + '@keyframes of-hop{0%,72%,100%{transform:translateY(0) scale(1,1)}12%{transform:translateY(0) scale(1.1,.88)}'
  + '34%{transform:translateY(-15px) scale(.93,1.08)}52%{transform:translateY(0) scale(1.1,.9)}62%{transform:translateY(0) scale(.97,1.03)}}'
  + '.joy{transform-origin:50% 100%}.grab:hover .joy,.grab:focus-visible .joy{animation:of-joy 1.3s ease-out 2}'
  + '@keyframes of-joy{0%{opacity:0;transform:translateY(6px) scale(.5)}30%{opacity:1;transform:translateY(-6px) scale(1.15)}'
  + '70%{opacity:1;transform:translateY(-12px) scale(1)}100%{opacity:0;transform:translateY(-20px) scale(.9)}}'
  // Eyes ease toward the pointer's zone; only the groups that travel (wander rm, walk wk) get a layer of their own.
  + '.cr-eye{transition:transform .3s ease-out}g[class^=rm],g[class^=wk]{will-change:transform}'
  // The lively office's clock and plants (toys) answer a click with SMIL; their rotate centres are in room units.
  + '.toy{cursor:pointer;transform-box:view-box;transform-origin:0 0}'
  // Reduced motion: CSS stops every CSS animation (CREW_CSS), and a CSS transform masks a SMIL transform animation (checked in
  // Chromium), so the team hop, the plant wiggle and the bloom's rise stay still and only their fades remain. The fling is unchanged.
  + '@media (prefers-reduced-motion: reduce){.grab:hover .joy,.grab:focus-visible .joy{opacity:1}.cheer,.toy,.bloom{transform:none}}';

// A name outside the rules, or one holding a token the picture bans, draws the creature's default name.
const nameOf = (names, id) => (typeof names[id] === 'string' && NAME_RE.test(names[id]) && !/href/i.test(names[id]) ? names[id] : CREW[id].name);
// The clock's seconds hand, set to the real second so no rebuild restarts it.
// The keyboard focus ring, in the look's ring colour: at least 3:1 against its wall, its rug and the desks' front (tests).
// A mouse click focuses a creature too, and Chromium would draw its own `:focus` outline round it, a gold square: that is
// turned off first, so only keyboard focus (:focus-visible, after it) shows a ring.
const ringCss = (pal) => `.grab:focus{outline:none}.grab:focus-visible{outline:2px solid ${pal.ring};outline-offset:2px}`;
const handCss = (now) => `.of-hand{transform-box:view-box;transform-origin:500px 35px;animation:cr-spin 60s linear infinite;animation-delay:-${r2((now / 1000) % 60)}s}`;
const shape = (d, fill, extra = '') => `<path d="${d}" fill="${fill}"${extra}/>`;
const line = (d, stroke, w, extra = '') => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${extra}/>`;
const fillPath = (L, k, cls) => (L[k].d ? shape(L[k].d, L[k].fill, cls ? ` class="${cls}"` : '') : '');
const strokePath = (L, k) => (L[k].d ? line(L[k].d, L[k].stroke, L[k].w) : '');
const zText = (x, y, size, delay) => `<text class="cr-z" x="${x}" y="${y}" font-size="${size}" font-weight="700" font-family="sans-serif" fill="#64748B"${delay ? ` style="animation-delay:${delay}"` : ''}>z</text>`;

// One creature's drawing in its own 80 x 84 coordinates, its mood class on the outer group. Everything but the shadow sits in
// the hop group (the office hops it on hover), and the eyes in cr-eye (the office turns them toward the pointer).
function creatureMarkup(section, state, bobDelay = 0) {
  const { spec, mood, layers: L, zx, zy } = buildCreature(section, state);
  const fills = (...keys) => keys.map((k) => fillPath(L, k)).join('');
  const zs = mood === 'asleep' ? zText(zx, zy, 9) + zText(zx + 6, zy - 7, 6.5, '-1.5s') : '';
  const delay = bobDelay ? ` style="animation-delay:${r2(bobDelay)}s"` : '';
  return `<g class="st-${mood}">${fillPath(L, 'shadow')}<g class="hop"><g class="${spec.bob}"${delay}>`
    + `<g class="${spec.tb || 'cr-still'}">${fills('tb1', 'tb2')}</g>`
    + `<g class="${spec.sb || 'cr-still'}">${strokePath(L, 'sbS')}${fills('sb1', 'sb2')}</g>`
    + fills('body', 'body2', 'belly', 'acc1', 'acc2', 'acc3', 'shine', 'cheek')
    + `<g class="cr-eye"><g class="cr-look"><g class="cr-blink">${fills('e1', 'e2', 'e3', 'e4')}${strokePath(L, 'eS')}</g></g></g>`
    + strokePath(L, 'mouth')
    + `<g class="${spec.sf || 'cr-still'}">${strokePath(L, 'sfS')}${fills('sf1', 'sf2', 'sf3')}</g>`
    + strokePath(L, 'brows') + fillPath(L, 'sweat') + '</g>'
    + fillPath(L, 'gear', 'cr-gear') + fillPath(L, 'dots', 'cr-dots') + fills('badge', 'badgeMark') + fillPath(L, 'spark', 'cr-spark')
    + zs + '</g></g>';
}

// One creature alone, as a whole SVG document with its motion CSS inside.
function creatureSvg(section, state) {
  return `<svg xmlns="http://www.w3.org/2000/svg" class="cr-svg" width="80" height="84" viewBox="10 10 80 84"><style>${CREW_CSS}</style>${creatureMarkup(section, state)}</svg>`;
}

const deskSpot = (section) => {
  const r = ROWS.findIndex((row) => row.sections.includes(section));
  const col = ROWS[r].sections.indexOf(section);
  return { cx: 100 + col * 200, base: ROWS[r].base, row: r };
};
// Where a free creature's feet rest in the corridor: two lanes, so ten fit side by side.
const homeSpot = (i) => ({ x: 92 + i * 91, feet: i % 2 ? 380 : 338 });
// The top-left corner of a creature's box (80 x 84 units at SCALE) whose middle bottom (50, 90) sits at (x, feet).
const boxAt = (x, feet) => ({ x: r2(x - 40 * SCALE), y: r2(feet - 80 * SCALE) });
const seatBox = (section) => {
  const { cx, base } = deskSpot(section);
  return boxAt(cx + 18, base - 3);
};
const homeBox = (i) => boxAt(homeSpot(i).x, homeSpot(i).feet);

// The room's colours for each look, and its focus ring's; desks, chairs, props, plants and the clock keep theirs.
const PALETTES = {
  night: { wall: '#2C3454', ceil: '#363F63', trim: '#232A45', plank: '#283050', frame: '#4B5683', sky: '#1C2747', stars: '#FDE68A', rug: '#3B4677', rugEdge: '#4A5690', ring: '#FEF9C3' },
  yellow: { wall: '#FFE9A3', ceil: '#FFD966', trim: '#E8B53A', plank: '#F2D27C', frame: '#E0A82E', sky: '#9ED8FF', stars: '#FFFFFF', rug: '#B8691C', rugEdge: '#FFD966', ring: '#172554' },
};
const LOOKS = Object.keys(PALETTES);
// How much the office moves on its own: calm (the default) only bobs in place; lively wanders and has easter eggs.
const MOTIONS = ['calm', 'lively'];

function room(pal) {
  const planks = [120, 170, 220, 420, 470, 520, 570].map((y) => `M0 ${y}H1000`).join('');
  const stars = [[226, 22], [252, 40], [289, 25], [312, 46], [684, 24], [712, 44], [748, 28], [776, 47]]
    .map(([x, y]) => ell(x, y, 1.6, 1.6)).join('');
  const window = (x) => shape(rrect(x, 12, 124, 46, 6), pal.frame) + shape(rrect(x + 5, 17, 114, 36, 4), pal.sky)
    + shape(`M${x + 60} 17H${x + 64}V53H${x + 60}Z`, pal.frame);
  return shape(rrect(0, 0, ROOM.w, ROOM.h, 22), pal.wall)
    + shape('M22 0H978A22 22 0 0 1 1000 22V70H0V22A22 22 0 0 1 22 0Z', pal.ceil)
    + shape('M0 70H1000V76H0Z', pal.trim)
    + line(planks, pal.plank, 2)
    + window(196) + window(680) + shape(stars, pal.stars, ' class="of-glow2"')
    + shape(rrect(44, 268, 912, 118, 59), pal.rug)
    + line(rrect(56, 278, 888, 98, 49), pal.rugEdge, 2, ' stroke-dasharray="10 8"');
}

// The wall clock and the two plants, drawn over the gaze zones so a click reaches them. In the lively office each answers a click
// (SMIL begun by it, no script, at most 1.1 s): the clock (id clk) sets the whole crew hopping once, left to right (cheer below),
// and a plant (id pl0, pl1) wiggles while a flower pops from it and fades. The calm office draws them still.
function toys(lively) {
  const clock = shape(ell(500, 35, 18, 18), '#F1F5F9') + shape(ell(500, 35, 14.5, 14.5), '#E2E8F0')
    + line('M500 35V25', '#334155', 2.4) + line('M500 35L507 39', '#334155', 2.4)
    + line('M500 37V22', '#EF4444', 1.2, ' class="of-hand"');
  const plant = (x, k) => {
    const pot = shape(rrect(x - 11, 46, 22, 20, 4), '#C2703A')
      + shape(join(ell(x - 7, 38, 5, 11, -25), ell(x + 7, 38, 5, 11, 25), ell(x, 33, 5, 13)), '#4E9E33');
    if (!lively) return pot;
    const id = `pl${k}`;
    const fx = x + (k ? -12 : 12);
    const flower = shape(join(ell(fx - 3.4, 22, 3, 3), ell(fx + 3.4, 22, 3, 3), ell(fx, 18.6, 3, 3), ell(fx, 25.4, 3, 3)), '#F472B6')
      + shape(ell(fx, 22, 2, 2), '#FDE047');
    return `<g id="${id}" class="toy"><title>Click to wiggle</title>`
      + `<animateTransform attributeName="transform" type="rotate" values="${[0, -9, 7, -4, 0].map((a) => `${a} ${x} 66`).join(';')}" dur=".7s" begin="${id}.click"/>`
      + `${pot}<g class="bloom" opacity="0"><animate attributeName="opacity" values="0;1;1;0" keyTimes="0;.2;.6;1" dur="1.1s" begin="${id}.click"/>`
      + `<animateTransform attributeName="transform" type="translate" values="0 6;0 -10" calcMode="spline" keyTimes="0;1" keySplines=".2 .8 .3 1" dur="1.1s" begin="${id}.click"/>`
      + `${flower}</g></g>`;
  };
  return (lively ? `<g id="clk" class="toy"><title>Click for a team hop</title>${clock}</g>` : clock) + plant(34, 0) + plant(966, 1);
}
// One creature's part of the clock's team hop: a small hop of its cheer group, staggered left to right by desk column.
const cheer = (i) => `<animateTransform attributeName="transform" type="translate" values="0 0;0 -7;0 0" keyTimes="0;.45;1" calcMode="spline"`
  + ` keySplines=".2 .8 .4 1;.6 0 .8 .2" dur=".4s" begin="clk.click+${r2((i % 5) * 0.08 + Math.floor(i / 5) * 0.04)}s"/>`;

function chair(section) {
  const { cx, base } = deskSpot(section);
  return shape(rrect(cx - 7, base - 58, 50, 54, 14), CHAIR[section]) + shape(rrect(cx, base - 52, 36, 7, 3.5), 'rgba(255,255,255,0.12)');
}

function desk(section, name) {
  const { cx, base } = deskSpot(section);
  return shape(rrect(cx - 74, base + 5, 148, 46, 6), '#B07C52')
    + shape(rrect(cx - 74, base + 5, 148, 6, 3), '#8F6140')
    + shape(rrect(cx - 82, base - 6, 164, 12, 5), '#D9A877')
    + shape(rrect(cx - 38, base + 18, 76, 23, 5), '#F7EEDF')
    + shape(rrect(cx - 38, base + 18, 76, 4, 2), CREW[section].fill.body[0])
    + `<text x="${cx}" y="${base + 35.5}" text-anchor="middle" font-family="sans-serif" font-size="12.5" font-weight="700" fill="#4A3426">${name}</text>`;
}

// Each section's prop on the left of its desk, (x, y) the middle of its foot on the desk top.
const PROPS = {
  backend: (x, y) => shape(rrect(x - 14, y - 46, 28, 46, 4), '#334155')
    + shape(join(...[0, 1, 2].map((k) => rrect(x - 9, y - 40 + k * 13, 18, 7, 2))), '#1E293B')
    + shape(join(ell(x + 4.5, y - 36.5, 1.8, 1.8), ell(x + 4.5, y - 10.5, 1.8, 1.8)), '#4ADE80', ' class="of-glow"')
    + shape(ell(x + 4.5, y - 23.5, 1.8, 1.8), '#FACC15', ' class="of-glow2"'),
  frontend: (x, y) => shape(rrect(x - 3, y - 14, 6, 11, 1), '#475569') + shape(rrect(x - 11, y - 4, 22, 4, 2), '#475569')
    + shape(rrect(x - 23, y - 46, 46, 33, 4), '#1E293B') + shape(rrect(x - 20, y - 43, 40, 27, 2), '#0F172A')
    + shape(rrect(x - 18, y - 41, 36, 5, 1.5), '#8B5CF6') + shape(rrect(x - 18, y - 34, 16, 15, 1.5), '#F472B6')
    + shape(join(rrect(x, y - 34, 18, 6, 1.5), rrect(x, y - 26, 18, 7, 1.5)), '#2DD4BF'),
  database: (x, y) => [0, 1, 2].map((k) => {
    const cy = y - 8 - k * 12;
    return shape(join(rrect(x - 16, cy - 6, 32, 10, 2), ell(x, cy + 4, 16, 3.5)), '#2563EB') + shape(ell(x, cy - 6, 16, 3.5), '#7CB7FF');
  }).join('') + shape(ell(x + 10, y - 8, 1.4, 1.4), '#A5F3FC', ' class="of-glow"'),
  testing: (x, y) => shape(rrect(x - 16, y - 46, 32, 44, 4), '#C08A4C') + shape(rrect(x - 13, y - 40, 26, 35, 2), '#FFFFFF')
    + shape(rrect(x - 7, y - 49, 14, 7, 2), '#64748B')
    + line('M-7 -31l3 3 5-6M-7 -20l3 3 5-6', '#16A34A', 2.2, ` transform="translate(${x} ${y})"`)
    + line(`M${x + 2} ${y - 30}H${x + 9}M${x + 2} ${y - 19}H${x + 9}`, '#94A3B8', 2),
  security: (x, y) => line(`M${x - 8} ${y - 26}V${y - 33}A8 8 0 0 1 ${x + 8} ${y - 33}V${y - 26}`, '#94A3B8', 4.5)
    + shape(rrect(x - 14, y - 28, 28, 25, 5), '#FBBF24') + shape(join(ell(x, y - 18, 3, 3), rrect(x - 1.4, y - 17, 2.8, 7, 1)), '#92400E'),
  devops: (x, y) => shape(rrect(x - 12, y - 5, 24, 5, 2), '#475569')
    + shape(ell(x, y - 13, 3.5, 6), '#FDE047', ' class="of-glow"')
    + shape(join(poly([[x - 9, y - 12], [x - 15, y - 6], [x - 6, y - 18]]), poly([[x + 9, y - 12], [x + 15, y - 6], [x + 6, y - 18]])), '#F97316')
    + shape(join(ell(x, y - 30, 8.5, 17), poly([[x - 8.5, y - 30], [x + 8.5, y - 30], [x + 6, y - 14], [x - 6, y - 14]])), '#E2E8F0')
    + shape(ell(x, y - 33, 3.8, 3.8), '#38BDF8'),
  uiux: (x, y, pal) => shape(join(ell(x, y - 12, 22, 12)), '#F5DEB3') + shape(ell(x + 9, y - 9, 4, 3.2), pal.wall)
    + shape(ell(x - 12, y - 13, 3.4, 3.4), '#EF4444') + shape(ell(x - 4, y - 18, 3.4, 3.4), '#3B82F6')
    + shape(ell(x + 5, y - 19, 3.4, 3.4), '#22C55E') + shape(ell(x - 11, y - 5, 3, 3), '#FACC15')
    + shape(bar(x + 4, y - 3, x + 20, y - 34, 3), '#92400E') + shape(ell(x + 20.5, y - 35, 2.6, 3.4, 27), '#EFA3FA'),
  docs: (x, y) => shape(rrect(x - 21, y - 9, 42, 9, 2), '#2563EB') + shape(rrect(x - 17, y - 18, 35, 9, 2), '#DC2626')
    + shape(rrect(x - 19, y - 27, 38, 9, 2), '#16A34A')
    + shape(join(rrect(x + 15, y - 7, 4, 5, 1), rrect(x + 14, y - 16, 2.5, 5, 1), rrect(x + 15, y - 25, 2.5, 5, 1)), '#F8FAFC'),
  'ai-llm': (x, y) => shape(rrect(x - 13, y - 7, 26, 7, 3), '#475569') + shape(ell(x, y - 22, 14, 14), '#8B5CF6')
    + shape(ell(x - 4, y - 26, 6, 6), '#C4B5FD', ' class="of-glow"') + shape(ell(x - 5.5, y - 28, 2, 2), '#FFFFFF'),
  mobile: (x, y) => shape(rrect(x - 8, y - 6, 16, 6, 2), '#475569') + shape(rrect(x - 11, y - 44, 22, 38, 4), '#1E293B')
    + shape(rrect(x - 9, y - 41, 18, 30, 2), '#0F172A')
    + shape(join(rrect(x - 6.5, y - 38, 5, 5, 1.2), rrect(x + 1.5, y - 38, 5, 5, 1.2)), '#FB923C')
    + shape(join(rrect(x - 6.5, y - 30, 5, 5, 1.2), rrect(x + 1.5, y - 30, 5, 5, 1.2)), '#38BDF8'),
};

// The free floor a wandering creature's feet stay on: low enough that its head stays under the top row's nameplates, above the
// bottom row's chairs, clear of the walls.
const FLOOR = { x0: 70, x1: 930, y0: 336, y1: 452 };
// A fling flies a creature up to 144 units toward the room's middle from its home spot (fling.mjs), so the middle's side of its
// wander keeps this much floor free and a flight from anywhere on it stays in the room.
const FLING_ROOM = 150;

// A number in [0, 1) from the desk number and a step: the same on every render, so a redraw never moves a creature.
function unit(i, k) {
  let h = Math.imul(i + 1, 0x9E3779B1) ^ Math.imul(k + 1, 0x85EBCA77);
  h = Math.imul(h ^ (h >>> 15), 0x2C1B3C6D);
  h = Math.imul(h ^ (h >>> 12), 0x297A2D39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

// A free creature's wander, as feet spots: its home spot, then three or four spots on the free floor, each a short stroll from the
// last, across (mostly toward the middle of its range) and up or down at once, seeded by the desk number.
function wanderPoints(i) {
  const home = homeSpot(i);
  const [xMin, xMax] = home.x < ROOM.w / 2 ? [FLOOR.x0, FLOOR.x1 - FLING_ROOM] : [FLOOR.x0 + FLING_ROOM, FLOOR.x1];
  const within = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  return Array.from({ length: 3 + (i % 2) }).reduce((points, _, k) => {
    const prev = points[points.length - 1];
    const inward = prev.x < (xMin + xMax) / 2 ? 1 : -1;
    const dir = unit(i, k + 8) < 0.7 ? inward : -inward;
    const x = within(prev.x + dir * (80 + unit(i, k) * 160), xMin, xMax);
    // Up or down 40 to 110, turned back when it would leave the floor.
    const dy = (unit(i, k + 16) < 0.5 ? -1 : 1) * (40 + unit(i, k + 32) * 70);
    const y = within(prev.y + dy >= FLOOR.y0 && prev.y + dy <= FLOOR.y1 ? prev.y + dy : prev.y - dy, FLOOR.y0, FLOOR.y1);
    return [...points, { x: r2(x), y: r2(y) }];
  }, [{ x: home.x, y: home.feet }]);
}

// The wander's keyframes: a pause at each spot, an eased stroll to the next at the creature's own pace, and home again at 100%.
function roamCss(i) {
  const points = wanderPoints(i);
  const home = points[0];
  const pace = 34 + ((i * 7) % 15);
  const stops = points.map((p, k) => {
    const next = points[k + 1] ?? home;
    return { p, rest: 1.2 + unit(i, k + 24) * 2.4, walk: Math.hypot(next.x - p.x, next.y - p.y) / pace };
  });
  const total = stops.reduce((t, s) => t + s.rest + s.walk, 0);
  const pct = (t) => r2((t / total) * 100);
  const at = (p) => `{transform:translate(${r2(p.x - home.x)}px,${r2(p.y - home.y)}px)}`;
  const frames = stops.reduce((acc, s) => ({ t: acc.t + s.rest + s.walk, css: `${acc.css}${pct(acc.t)}%,${pct(acc.t + s.rest)}%${at(s.p)}` }), { t: 0, css: '' });
  return { dur: Math.round(total), keyframes: `@keyframes rm${i}{${frames.css}100%${at(home)}}` };
}

// Unseen hover zones over the room, four across and three down, laid under the crew: the creatures look toward the one under the pointer.
const ZONE_W = ROOM.w / 4;
const ZONE_H = r2(ROOM.h / 3);
const ZONES = Array.from({ length: 12 }, (_, k) => ({ x: (k % 4) * ZONE_W, y: r2(Math.floor(k / 4) * ZONE_H) }));
const zones = () => ZONES.map(({ x, y }, k) => `<rect class="z${k}" x="${x}" y="${y}" width="${ZONE_W}" height="${ZONE_H}" fill-opacity="0"/>`).join('');
// How far, in its own units, a creature's eyes turn toward the pointer's zone: less up and down, where the face is short.
const GAZE = 2.4;
// The eyes' turn for each zone, from where the creature's eyes rest (eye, in room units): its desk, or its home spot while free.
const gazeCss = (i, eye) => ZONES.map(({ x, y }, k) => {
  const dx = x + ZONE_W / 2 - eye.x;
  const dy = y + ZONE_H / 2 - eye.y;
  const s = GAZE / Math.max(120, Math.hypot(dx, dy));
  return `.z${k}:hover~.crew #fl${i} .cr-eye{transform:translate(${r2(dx * s)}px,${r2(dy * s * 0.6)}px)}`;
}).join('');

// The heart that pops over a creature's head while the pointer is on it.
function joy(box) {
  const x = r2(box.x + 72);
  const y = r2(box.y + 4);
  const at = (dx, dy) => `${r2(x + dx)} ${r2(y + dy)}`;
  return shape(`M${at(0, 9)}L${at(-7, 2)}A4 4 0 0 1 ${at(0, -2)}A4 4 0 0 1 ${at(7, 2)}Z`, '#EC4899', ' class="joy" opacity="0"');
}
// What the tooltip says a creature's section is doing; any other state reads as asleep.
const SAYS = { running: 'is running', waiting: 'is waiting', problem: 'has a problem', done: 'is done', asleep: 'is asleep' };
const says = (state) => (Object.hasOwn(SAYS, state) ? SAYS[state] : SAYS.asleep);

// A move counts only when its kind agrees with the seat. Returns seconds since it began, or null.
function moveAge(move, seated, now) {
  if (!move || move.kind !== (seated ? 'arrive' : 'leave') || !Number.isFinite(move.at)) return null;
  return Math.max(0, (now - move.at) / 1000);
}

// One creature placed in the office. Seated ones sit at the desk, free ones stand at their spot (calm) or wander the floor (lively); a move
// under WALK_S old makes it walk between the two, and later rebuilds carry on from where it is (negative delays).
function placed(section, state, move, now, name, lively) {
  const i = ORDER.indexOf(section);
  const seated = SEATED.has(state);
  const age = moveAge(move, seated, now);
  const walking = age !== null && age < WALK_S;
  const box = seated ? seatBox(section) : homeBox(i);
  const mood = seated || state === 'done' ? state : 'idle';
  // Wrapped for poke and fling first, so a walk or a wander carries the flight along with the creature.
  const drawn = `<svg x="${box.x}" y="${box.y}" width="${80 * SCALE}" height="${r2(84 * SCALE)}" viewBox="10 10 80 84" overflow="visible">${creatureMarkup(section, mood, -i * 0.37)}</svg>${joy(box)}`;
  // The team hop moves a group of its own: on the squish group, whose press transition is on transform, Chromium never shows it.
  let body = flingMarkup(i, section, box, lively ? `<g class="cheer">${drawn}${cheer(i)}</g>` : drawn,
    `${name} (${section}) ${says(state)}. Click to fling.`);
  let css = gazeCss(i, { x: box.x + 44, y: box.y + 55 });
  if (!seated && lively) {
    const roam = roamCss(i);
    const delay = walking ? `${r2(WALK_S - age)}s`
      : `-${r2((age === null ? now / 1000 + i * 1.9 : age - WALK_S) % roam.dur)}s`;
    css += `.rm${i}{animation:rm${i} ${roam.dur}s ease-in-out ${delay} infinite}${roam.keyframes}`;
    body = `<g class="rm${i}">${body}</g>`;
  }
  if (walking) {
    const from = seated ? homeBox(i) : seatBox(section);
    const dx = r2(from.x - box.x);
    const dy = r2(from.y - box.y);
    css += `.wk${i}{animation:wk${i} ${WALK_S}s ease-in-out -${r2(age)}s both}@keyframes wk${i}{from{transform:translate(${dx}px,${dy}px)}to{transform:translate(0px,0px)}}.wk${i} .of-step{animation-delay:-${r2(age)}s}`;
    body = `<g class="wk${i}"><g class="of-step">${body}</g></g>`;
  }
  return { markup: body, css, inDeskLayer: seated || walking };
}

// The whole office as one SVG document. states: section -> board state (missing is asleep, so free);
// names: section -> the name on its desk; moves: section -> { kind: 'arrive' | 'leave', at: epoch ms };
// now: epoch ms, so walks and strolls carry on where they were when the picture is rebuilt; one that is not finite counts as 0;
// look: one of LOOKS, anything else draws night; motion: one of MOTIONS, anything else is calm (no wander, no easter eggs).
function officeSvg({ states = {}, names = {}, moves = {}, now: clock = 0, look = 'night', motion = 'calm' } = {}) {
  const now = Number.isFinite(clock) ? clock : 0;
  const pal = Object.hasOwn(PALETTES, look) ? PALETTES[look] : PALETTES.night;
  const lively = motion === 'lively';
  const plan = ORDER.map((section) => ({ section, ...placed(section, states[section] ?? 'asleep', moves[section], now, nameOf(names, section), lively) }));
  const rowLayer = (r) => ROWS[r].sections.map((section) => {
    const p = plan.find((q) => q.section === section);
    return chair(section) + (p.inDeskLayer ? p.markup : '') + desk(section, nameOf(names, section))
      + PROPS[section](deskSpot(section).cx - 50, deskSpot(section).base - 6, pal);
  }).join('');
  const corridor = plan.filter((p) => !p.inDeskLayer)
    .sort((a, b) => homeSpot(ORDER.indexOf(a.section)).feet - homeSpot(ORDER.indexOf(b.section)).feet)
    .map((p) => p.markup).join('');
  const css = CREW_CSS + OFFICE_CSS + ringCss(pal) + handCss(now) + plan.map((p) => p.css).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" class="cr-svg" width="${ROOM.w}" height="${ROOM.h}" viewBox="0 0 ${ROOM.w} ${ROOM.h}">`
    + `<style>${css}</style>${room(pal)}${zones()}${toys(lively)}<g class="crew">${rowLayer(0)}${corridor}${rowLayer(1)}</g></svg>`;
}

// What the office says to a reader who cannot see it.
function officeAlt({ states = {}, names = {} } = {}) {
  const seated = ORDER.filter((s) => SEATED.has(states[s] ?? 'asleep'));
  const who = (s) => `${nameOf(names, s)} (${s}) ${states[s]}`;
  const free = ORDER.length - seated.length;
  return seated.length === 0 ? 'The office: all ten builders are free, in the corridor.'
    : `The office: ${seated.map(who).join(', ')} at their desks; ${free} free in the corridor.`;
}

export { ORDER, SEATED, WALK_MS, ROOM, CELL, officeFit, PALETTES, LOOKS, MOTIONS, FLOOR, officeSvg, officeAlt, creatureSvg, wanderPoints };
