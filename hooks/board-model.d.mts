import type { BoardCard, BoardData, CardState } from '../types'
import type { ParsedReport } from './lib/report.mjs'

export type AgentLike = { id: string; type?: string; parentId?: string; status?: string; description?: string }
export type SectionUsage = { total: number; out: number; helpers: number; models: [string, number][] }

export function cardState(agentStatus: string | undefined, reportStatus: string | undefined): CardState
export function cardLine(state: CardState, agent: AgentLike | undefined, report: Partial<ParsedReport> | undefined): string
export function formatTokens(n: number): string
export function shortModel(id: string): string
export function sectionUsage(input?: {
  agents?: readonly AgentLike[]
  spawns?: Record<string, { parentAgentId?: string; subagentType: string; model: string }>
  usage?: Record<string, { total: number; out: number }>
}): Record<string, SectionUsage>
export function boardModel(input?: {
  agents?: readonly AgentLike[]
  reports?: Record<string, Partial<ParsedReport>>
  request?: string
  lastSummary?: string
  usage?: Record<string, SectionUsage>
  names?: Record<string, string>
}): BoardData
export function stripLine(data: BoardData): string
export function emptyBoard(): BoardData
export function latestReportFiles(entries: readonly { name: string }[]): { byId: Record<string, string>; summary: string | null }
export type { BoardCard }
