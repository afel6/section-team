export const NAME_RE: RegExp
export const DEFAULT_NAMES: Record<string, string>
export const NO_HOME_LINE: string
export const UNREADABLE_LINE: string
export const NOT_READ_LINE: string
export const unread: (problem: string | null) => boolean
export const namesFile: (home: string) => string
export const cleanName: (raw: string) => string
export function parseNames(text: string | null | undefined): { names: Record<string, string>; problem: string | null }
export function applyName(current: Record<string, string>, rawSection: string, raw?: string): { line: string; next?: Record<string, string> }
export const listNames: (current: Record<string, string>) => string
export const serializeNames: (current: Record<string, string>) => string
