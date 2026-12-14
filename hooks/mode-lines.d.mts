import type { ParsedMode } from './lib/mode.mjs'
export const OFF_LABEL: string
export const MODE_OPTIONS: readonly Readonly<{ value: string; label: string }>[]
export function unknownModeLine(mode: string): string | null
export const savedLine: (mode: string, fromOff?: boolean) => string
export const modeHint: (mode: string) => string
export const notAFolder: () => Error
export const codeOf: (error: unknown) => string | null
export function saveFailedLine(error: unknown): string
export const unreadableModeFile: (error: unknown) => ParsedMode
export function modeSummary(parsed: { mode: string; problem: string | null; off?: boolean }): string
