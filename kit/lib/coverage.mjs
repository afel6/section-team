// Whether a run's changes are covered by passing reviews: one pure function the Stop gate (A) and the after-run check (B) share.
export const REVIEW_ROUNDS = 1
export const FIX_ROUNDS = 2
// A run's stop is blocked at most once for its review and once for each fix round; after that it ends unverified.
export const MAX_BLOCKS = REVIEW_ROUNDS + FIX_ROUNDS

// Whether a packet's files (a Map path -> blob, null for one its folder left out) show a changed path as it is now: they hold its final blob, or,
// deleted, do not hold it at all. No packet shows a nested repository.
export const holds = (files, { path, blob, nested }) => nested !== true && (blob === null ? !files.has(path) : files.get(path) === blob)

// changed: [{ path, blob, nested }] since the run started, blob null for a deleted file, nested true for a nested repository, which no packet
// holds. receipts: the graded reviews, oldest first, as [{ pass, files }], files being the review's own packet. The newest review whose packet
// holds a path as it is now decides that path: covered when it passed, so a later failing review of the same content takes back an earlier pass.
// newlyFailing: tracked checks that passed at the start and do not pass now; any of them leaves the run uncovered.
export function coverage({ changed, receipts, newlyFailing = [] }) {
  const isCovered = change => receipts.findLast(receipt => holds(receipt.files, change))?.pass === true
  const uncovered = changed.filter(change => !isCovered(change)).map(change => change.path)
  const verdict = uncovered.length > 0 || newlyFailing.length > 0 ? 'uncovered' : 'covered'
  return { verdict, uncovered, newly_failing: newlyFailing }
}

// What a stop does with a coverage result after blocks earlier stops of this run: block while the cap allows, else pass as unverified.
export function stopVerdict(result, blocks) {
  if (result.verdict !== 'uncovered') return { verdict: result.verdict, block: false }
  return blocks < MAX_BLOCKS ? { verdict: 'uncovered', block: true } : { verdict: 'unverified', block: false }
}

// The verdict after the run has ended: nothing can be reviewed any more, so what is not covered is unverified.
export const afterRunVerdict = result => (result.verdict === 'uncovered' ? 'unverified' : result.verdict)
