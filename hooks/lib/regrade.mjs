import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { BUILDER_IDS, PASS_OVERALL, changesFiles, extractReport, parseReport } from './report.mjs'

// Saved section REPORTs are <root>/.team/reports/<date>/<HHMMSS>-<id>[-<n>].md.
const REPORT_NAME = /^(\d{6})-([a-z-]+?)(?:-(\d{1,3}))?\.md$/

const key = (date, time, n) => `${date} ${time} ${String(n).padStart(3, '0')}`

// The section REPORTs saved after the previous supervisor summary (sinceFile, or all when none), oldest first, as { id, report }.
function reportsSince(root, sinceFile) {
  const base = join(root, '.team', 'reports')
  if (!existsSync(base)) return []
  const since = sinceFile === null ? '' : (() => {
    const m = /^(\d{6})-supervisor-summary(?:-(\d{1,3}))?\.md$/.exec(basename(sinceFile))
    return m ? key(basename(dirname(sinceFile)), m[1], Number(m[2] ?? 1)) : ''
  })()
  const found = []
  for (const date of readdirSync(base).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d))) {
    for (const name of readdirSync(join(base, date))) {
      const m = REPORT_NAME.exec(name)
      if (!m || [...BUILDER_IDS].every(id => id !== m[2])) continue
      const order = key(date, m[1], Number(m[3] ?? 1))
      if (order > since) found.push({ order, id: m[2], file: join(base, date, name) })
    }
  }
  return found.sort((a, b) => (a.order < b.order ? -1 : 1)).map(({ id, file }) => ({ id, report: parseReport(extractReport(readFileSync(file, 'utf8'))) }))
}

// A testing REPORT that did not pass: partial, or done under the pass mark.
const failingReview = ({ id, report }) => id === 'testing' && (report.status === 'partial' || (report.status === 'done' && report.quality !== null && report.quality < PASS_OVERALL))
const passingReview = ({ id, report }) => id === 'testing' && !failingReview({ id, report }) && !['blocked', 'ungraded'].includes(report.status)
const isFix = ({ id, report }) => id !== 'testing' && changesFiles(report.changed)

// The one line for the user when a failing final review (a testing REPORT) is followed by builder fixes and no later passing testing
// REPORT, since the previous summary; null otherwise. It reads only the saved REPORTs and never refuses anything.
export function regradeLine(root, lastSummary = null) {
  const reports = reportsSince(root, lastSummary)
  const failed = reports.findLastIndex(failingReview)
  if (failed < 0) return null
  const afterFail = reports.slice(failed + 1)
  const lastFix = afterFail.findLastIndex(isFix)
  if (lastFix < 0) return null
  return afterFail.slice(lastFix + 1).some(passingReview) ? null : 'section-team: the final review failed and builders fixed afterwards, but no testing REPORT grades those fixes: the final review was not re-graded'
}
