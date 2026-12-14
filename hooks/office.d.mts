export const ORDER: string[]
export const SEATED: Set<string>
export const WALK_MS: number
export const LOOKS: string[]
type Moves = Record<string, { kind: 'arrive' | 'leave'; at: number }>
export function officeSvg(input?: { states?: Record<string, string>; names?: Record<string, string>; moves?: Moves; now?: number; look?: string }): string
export function officeAlt(input?: { states?: Record<string, string>; names?: Record<string, string> }): string
export function creatureSvg(section: string, state: string): string
