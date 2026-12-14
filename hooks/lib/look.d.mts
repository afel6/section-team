export const DEFAULT_LOOK: string
export const NOT_VALID_LOOK: string
export const NO_HOME_LOOK: string
export const LOOK_COMMAND: string
export const lookFile: (home: string) => string
export const serializeLook: (look: string) => string
export const describeLook: (look: string) => string
export function parseLook(text: string | null | undefined): { look: string; problem: string | null }
export function applyLook(current: string, raw: string): { line: string; next?: string }
