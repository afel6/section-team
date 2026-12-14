export type OfficeTrack = { key: string; seats: Record<string, boolean>; moves: Record<string, { kind: 'arrive' | 'leave'; at: number }> }
export function trackOffice(
  prev: OfficeTrack | undefined,
  input: { states: Record<string, string>; names: Record<string, string>; look?: string; motion?: string; now: number },
): { track: OfficeTrack; rebuild: boolean }
