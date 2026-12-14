export const PREFIX: string
export const BUILDER_IDS: string[]
export const ADVISOR_IDS: string[]
export const SECTION_IDS: string[]
export const ADVISOR_HELPERS: string[]
export type ParsedReport = {
  status: string
  job: string
  changed: string
  tests: string
  coordination: string
  helpers: string
  problems: string
  next: string
  quality: number | null
}
export function sectionIdFromType(type: unknown): string | null
export function parseReport(block: unknown): ParsedReport
