export const ORDER: string[]
export const SEATED: Set<string>
export const WALK_MS: number
export const ROOM: { w: number; h: number }
export const CELL: { w: number; h: number }
export function officeFit(columns: number, freeRows?: number): { width: number; height: number }
export const PALETTES: Record<string, Record<string, string>>
export const LOOKS: string[]
export const MOTIONS: string[]
export const FLOOR: { x0: number; x1: number; y0: number; y1: number }
type Moves = Record<string, { kind: 'arrive' | 'leave'; at: number }>
export function officeSvg(input?: { states?: Record<string, string>; names?: Record<string, string>; moves?: Moves; now?: number; look?: string; motion?: string }): string
export function officeAlt(input?: { states?: Record<string, string>; names?: Record<string, string> }): string
export function creatureSvg(section: string, state: string): string
export function wanderPoints(i: number): { x: number; y: number }[]
