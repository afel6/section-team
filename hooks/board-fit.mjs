// The Team Board's height on the desktop app, so the office gets the part of the pane's height the status leaves.
import { CELL, officeFit } from './office.mjs';

// Three cards across a wide pane, two across a narrow one.
const cardWidth = (columns) => Math.max(18, Math.floor(columns / (columns >= 90 ? 3 : 2)) - 1);

// The desktop app's metrics in CSS px, read from its renderer: a vertical gap of 1 is half a line (a horizontal one is 1ch, a
// cell); a bordered box adds its border and 12 px padding above and below, 3 px double, else 1 px. `spare` is one line that wraps
// where no one expects it.
const PX = { gap: CELL.h / 2, doubleBox: 2 * (3 + 12), box: 2 * (1 + 12), spare: CELL.h };
// The legend's entries in cells, measured in the pane's font and rounded up, 2 cells apart; it wraps entry by entry.
const LEGEND = [8, 8, 6, 9, 7];
const LEGEND_GAP = 2;

function legendRows(columns) {
  let rows = 1;
  let used = 0;
  for (const width of LEGEND) {
    if (used > 0 && used + LEGEND_GAP + width > columns) {
      rows += 1;
      used = 0;
    }
    used += (used > 0 ? LEGEND_GAP : 0) + width;
  }
  return rows;
}

// The px the board takes besides the office on a pane `columns` wide: the supervisor box, each awake group's heading and card rows
// (a row as tall as its tallest card), the legend, a gap after each part and the spare line.
function restPx(columns, teamLine, awake) {
  const perRow = Math.max(1, Math.floor((columns + 1) / (cardWidth(columns) + 1)));
  const cardPx = (card) => PX.box + CELL.h * (2 + (card.tokens ? 1 : 0) + (card.helpersLine ? 1 : 0));
  const rowsPx = (cards) => {
    let px = 0;
    for (let i = 0; i < cards.length; i += perRow) px += Math.max(...cards.slice(i, i + perRow).map(cardPx));
    return px;
  };
  const groups = ['builder', 'advisor'].map((kind) => awake.filter((card) => card.kind === kind)).filter((cards) => cards.length > 0);
  const parts = [PX.doubleBox + CELL.h * (teamLine ? 4 : 3), ...groups.map((cards) => CELL.h + PX.gap + rowsPx(cards)), CELL.h * legendRows(columns)];
  // A gap after each part: with the office, the board has one part more.
  return parts.reduce((sum, px) => sum + px, PX.gap * parts.length + PX.spare);
}

// The office frame on a pane `columns` wide and `bodyRows` tall (undefined: its height is not known).
const boardOffice = (columns, bodyRows, teamLine, awake) =>
  officeFit(columns, bodyRows === undefined ? undefined : bodyRows * CELL.h - restPx(columns, teamLine, awake));

export { PX, cardWidth, legendRows, restPx, boardOffice };
