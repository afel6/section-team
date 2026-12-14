import type { BoardData, SessionState, SessionStatus } from '../types'
export const IDLE_MS: number
export const HIDE_MS: number
export function statusDir(home: string): string
export function sessionState(input: { turnActive: boolean; anyRunning: boolean; updatedAt: number; now: number }): SessionState
export function parseStatus(text: string): SessionStatus | undefined
export function dashboardCards(records: readonly SessionStatus[], now: number): SessionStatus[]
export function statusRecord(input: { sessionId: string; cwd: string; request: string; board: BoardData; turnActive: boolean; startedAt: number; now: number; ended?: boolean }): SessionStatus
