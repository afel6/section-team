export const MODES: readonly string[]
export const RETIRED_MODE: string
export const activeMode: (mode: string | null) => string | null
export const RETIRED_LINE: string
export const DEFAULT_MODE: string
export const OFF_MODE: string
export const MODE_LABELS: Readonly<Record<string, string>>
export const MODE_FILE: string
export const CHOICE_FILE: string
export const NOT_FOLDER: string
export type ParsedMode = {
  mode: string
  autoInstallSkills: boolean | null
  problem: string | null
  modeUsable: boolean
  retired?: string
  off?: boolean
}
export const balancedBecause: (reason: string, ending?: string) => ParsedMode
export function parseModeFile(text: string | null, ending?: string): ParsedMode
export function assertMode(mode: string, pick?: string): void
export function assertSavable(mode: string): void
export function modeName(mode: string): string
export function serializeMode(previousText: string | null, mode: string): string
export const readReason: (err: { code?: string } | undefined) => string
