import type { BoardCard } from '../types'

type FitCard = Pick<BoardCard, 'kind' | 'tokens' | 'helpersLine'>
export const PX: { gap: number; doubleBox: number; box: number; spare: number }
export function cardWidth(columns: number): number
export function legendRows(columns: number): number
export function restPx(columns: number, teamLine: string, awake: readonly FitCard[]): number
export function boardOffice(columns: number, bodyRows: number | undefined, teamLine: string, awake: readonly FitCard[]): { width: number; height: number }
