export type OfficeLook = { look: string; motion: string }
export const DEFAULT_LOOK: string
export const DEFAULT_MOTION: string
export const NOT_VALID_LOOK: string
export const NO_HOME_LOOK: string
export const LOOK_COMMAND: string
export const lookFile: (home: string) => string
export const serializeLook: (look: OfficeLook) => string
export const describeLook: (look: OfficeLook) => string
export function parseLook(text: string | null | undefined): OfficeLook & { problem: string | null }
export function applyLook(current: OfficeLook, raw: string): { line: string; next?: OfficeLook }
