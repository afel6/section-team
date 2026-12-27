import { statSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { SCRIPT_EXT, SCRIPT_EXTS, readFile, splitCommand } from './record.mjs'

// Memory folders: the scan never reads them and the write snapshot leaves them out.
export const MEMORY_DIRS = ['agent-memory', 'agent-memory-local', 'memory']
// Folders the scan never reads: memory folders and key folders.
const PRIVATE_DIRS = new Set([...MEMORY_DIRS, '.ssh', '.aws'])
const MODEL_HOOK_TYPES = new Set(['prompt', 'agent'])
const INLINE_CODE = new Set(['-c', '-e', '--eval'])
const SCRIPT_PATH = new RegExp(`[^\\s"'=;(),]+\\.(?:${SCRIPT_EXTS.join('|')})\\b`, 'gi')
const MODEL_CALL = new RegExp([
  /api\.anthropic\.com|api\.openai\.com|@anthropic-ai\/sdk/.source,
  /\bclaude\s+(?:-p|--print)\b/.source,
  /['"]claude['"]\s*,\s*\[?\s*['"](?:-p|--print)['"]/.source, // spawn('claude', ['-p', ...])
  /^\s*(?:import|from)\s+anthropic\b/.source,
].join('|'), 'm')
const JS_EXTS = ['.mjs', '.js', '.cjs', '.ts']
const JS_FILE = new RegExp(`\\.(?:${JS_EXTS.map(ext => ext.slice(1)).join('|')})$`, 'i')
const PY_FILE = /\.py$/i
const DATA_FILE = /\.json$/i
const JS_INDEX = ['index.mjs', 'index.js']
// import/export ... from 'x' (comments between them skipped, so a quote inside one does not end the match), or import 'x'.
// Each piece between the keywords can be read one way only, so a file with no match is scanned in linear time.
const JS_FROM = /\b(?:import|export)(?![\w$])(?:[^'"`;/]|\/(?![/*])|\/\/[^\n]*(?![^\n])|\/\*(?:[^*]|\*(?!\/))*\*\/)*?\bfrom\s*(['"])([^'"\n]+)\1|\bimport\s*(['"])([^'"\n]+)\3/g
const JS_CALL = /\b(?:require|import)\s*\(([^)]*)\)/g
const JS_LITERAL = /^\s*(['"`])([^'"`$]*)\1\s*$/
// One whole import statement on a line; any other line naming import is a form the scan does not parse.
const PY_ALIAS = String.raw`(?:[ \t]+as[ \t]+\w+)?`
const PY_IMPORT = new RegExp(String.raw`^[ \t]*import[ \t]+([\w.]+${PY_ALIAS}(?:[ \t]*,[ \t]*[\w.]+${PY_ALIAS})*)[ \t]*(?:#.*)?$`)
const PY_FROM = new RegExp(String.raw`^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+(\*|\w+${PY_ALIAS}(?:[ \t]*,[ \t]*\w+${PY_ALIAS})*)[ \t]*(?:#.*)?$`)
const PY_DYNAMIC = /\bimportlib\b|\b__import__\s*\(|\brunpy\b|\bexec\s*\(/
const BUILTIN = Symbol('builtin')

// $NAME or ${NAME}; ${NAME:-other} is a form only a shell can fill, so it stays as written.
const variable = name => new RegExp(String.raw`\$(?:\{${name}\}|${name}(?![A-Za-z0-9_]))`, 'g')
const [PLUGIN_ROOT, PROJECT_DIR, HOME] = ['CLAUDE_PLUGIN_ROOT', 'CLAUDE_PROJECT_DIR', 'HOME'].map(variable)

// The plugin folder, the project folder and the home folder ($HOME, ~/) written into a command.
export function fillVars(command, { pluginRoot, cwd, home }) {
  return command
    .replace(PLUGIN_ROOT, () => pluginRoot ?? '')
    .replace(PROJECT_DIR, () => cwd)
    .replace(HOME, () => home)
    .replace(/(^|[\s"'=])~(?=\/)/g, (m, lead) => `${lead}${home}`)
}

// A command hook's words with variables filled: its command and args as given (exec form, no shell), else the command split.
export const commandWords = (row, vars) => (Array.isArray(row.args)
  ? [row.command, ...row.args].map(word => fillVars(word, vars))
  : splitCommand(fillVars(row.command, vars)))

// Script paths the words name: whole words, and paths inside longer words such as python -c code.
const scriptPaths = words => [...new Set(words.flatMap(w => (SCRIPT_EXT.test(w) && !/["'=]/.test(w) ? [w] : [...w.matchAll(SCRIPT_PATH)].map(m => m[0]))))]

// A path the scan can read as a file; any stat error (missing, a folder in the way, an illegal name, no access) means it cannot.
function isFile(path) {
  try {
    return statSync(path).isFile()
  } catch (err) {
    if (typeof err?.code === 'string') return false
    throw err
  }
}

const isPrivate = path => path.split(/[\\/]/).some(part => PRIVATE_DIRS.has(part)) || basename(path).startsWith('.env')

const isInside = (root, path) => {
  const rel = relative(root, path)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

// A JS specifier as a file to read, BUILTIN for a Node builtin, or null when its code cannot be read (a package, a missing file).
function jsTarget(spec, from) {
  if (spec.startsWith('node:') || builtinModules.includes(spec.split('/')[0])) return BUILTIN
  if (!spec.startsWith('.') && !isAbsolute(spec)) return null
  const base = resolve(dirname(from), spec)
  return [base, ...JS_EXTS.map(ext => base + ext), ...JS_INDEX.map(name => join(base, name))].find(isFile) ?? null
}

// Files a JS file imports (static, re-export, side-effect, require and import() with one literal); null for one it cannot read.
function jsImports(text, from) {
  const specs = [...text.matchAll(JS_FROM)].map(m => m[2] ?? m[4])
  const calls = [...text.matchAll(JS_CALL)].map(m => JS_LITERAL.exec(m[1])?.[2] ?? null)
  return [...specs, ...calls].map(spec => (spec === null ? null : jsTarget(spec, from))).filter(target => target !== BUILTIN)
}

const pyNames = list => list.split(',').map(item => item.trim().split(/\s+/)[0]).filter(name => name !== '' && name !== '*')
// A package folder wins over a module file of the same name, as in Python's own finder.
const pyPackage = (dir, name) => [join(dir, name, '__init__.py'), join(dir, `${name}.py`)].find(isFile)

// A module's own file, then each parent package's __init__.py, which Python runs first; null when it is not a local file.
function pyModule(base, dotted) {
  const parts = dotted.split('.')
  const target = pyPackage(join(base, ...parts.slice(0, -1)), parts.at(-1))
  if (target === undefined) return null
  return [target, ...parts.slice(0, -1).map((part, i) => join(base, ...parts.slice(0, i + 1), '__init__.py')).filter(isFile)]
}

// Submodules a `from pkg import a, b` loads when pkg is a package folder (names that are not files are attributes); null for
// `import *`, which loads the submodules __all__ names.
function pySubmodules(moduleFile, list) {
  if (basename(moduleFile) !== '__init__.py') return []
  if (list.trim() === '*') return [null]
  return pyNames(list).map(name => pyPackage(dirname(moduleFile), name)).filter(Boolean)
}

// Files one parsed `from` statement loads; null for a module that is not a local file.
function pyFrom(file, named, [, dots, mod, list]) {
  if (dots === '') {
    const module = named(mod)
    return module[0] === null ? module : [...module, ...pySubmodules(module[0], list)]
  }
  const base = resolve(dirname(file), ...Array(dots.length - 1).fill('..'))
  if (mod !== '') {
    const module = pyModule(base, mod) ?? [null]
    return module[0] === null ? module : [...module, ...pySubmodules(module[0], list)]
  }
  const init = [join(base, '__init__.py')].filter(isFile)
  if (list.trim() === '*') return [null]
  return [...init, ...pyNames(list).map(name => pyPackage(base, name) ?? (init.length > 0 ? undefined : null)).filter(t => t !== undefined)]
}

// Files a Python file imports, found beside it or under the plugin root; null for one it cannot read, and for any line naming
// import that is not one whole statement this scan parses (parentheses, two statements, after try:); backslash continuations
// are joined first.
// ponytail: a stdlib import (json, sys) finds no local file, so any Python hook with one is unchecked; ask the hook's own
// interpreter for sys.stdlib_module_names when a Python hook must scan clean.
function pyImports(text, file, root) {
  if (PY_DYNAMIC.test(text)) return [null]
  const named = dotted => [dirname(file), ...(root ? [root] : [])].map(base => pyModule(base, dotted)).find(Boolean) ?? [null]
  return text.replace(/\\\r?\n/g, ' ').split(/\r?\n/).filter(line => /\bimport\b/.test(line) && !/^\s*#/.test(line)).flatMap(line => {
    const plain = PY_IMPORT.exec(line)
    if (plain) return pyNames(plain[1]).flatMap(named)
    const parsed = PY_FROM.exec(line)
    return parsed ? pyFrom(file, named, parsed) : [null]
  })
}

// Reads the files a hook runs and, transitively, the local modules they import: model-call hits by file name, and whether some
// code it runs could not be read (a private or missing file, a shell script, a package, a computed or outside import).
function readRun(entries, pluginRoot) {
  const root = pluginRoot !== null && entries.some(file => isInside(pluginRoot, file)) ? pluginRoot : null
  const hits = []
  const seen = new Set()
  const queue = [...entries]
  let unread = false
  while (queue.length > 0) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    if (isPrivate(file) || !isFile(file)) {
      unread = true
      continue
    }
    const text = readFile(file, 'utf8')
    if (MODEL_CALL.test(text)) hits.push(basename(file))
    const next = JS_FILE.test(file) ? jsImports(text, file) : PY_FILE.test(file) ? pyImports(text, file, root) : DATA_FILE.test(file) ? [] : [null]
    for (const target of next) {
      if (target === null || (root !== null && !isInside(root, target))) unread = true
      else queue.push(resolve(target))
    }
  }
  return { hits, unread }
}

function scanRow(row, vars) {
  if (MODEL_HOOK_TYPES.has(row.type)) return { hits: [`${row.type} hook`], unchecked: [] }
  if (row.type !== 'command') return { hits: [], unchecked: [] } // not replayed
  const words = commandWords(row, { ...vars, pluginRoot: row.pluginRoot })
  const scripts = scriptPaths(words)
  const entries = scripts.filter(path => isAbsolute(path)).map(path => resolve(path))
  const { hits, unread } = readRun(entries, row.pluginRoot)
  const read = scripts.length > 0 && entries.length === scripts.length && !unread && !words.some(word => INLINE_CODE.has(word))
  return { hits: [...(MODEL_CALL.test(words.join(' ')) ? ['command text'] : []), ...hits], unchecked: read ? [] : [row.command_id] }
}

// What may call a model, by source (a grep, so a hit means "may"): prompt and agent hooks, which are model calls; a command whose own
// words name a model API or `claude -p`; a file a hook runs, or a local module it imports, that names one. A hook whose code was not all
// read (no script named, inline code, a shell script, a package or computed import) is listed as unchecked, by its command_id, so no
// text cut from the command reaches the result.
export function modelCallScan(rows, home, projectDir = home) {
  const bySource = new Map()
  for (const row of rows) {
    const { hits, unchecked } = scanRow(row, { cwd: projectDir, home })
    const was = bySource.get(row.source) ?? { hits: [], unchecked: [] }
    bySource.set(row.source, { hits: [...was.hits, ...hits], unchecked: [...was.unchecked, ...unchecked] })
  }
  const sorted = xs => [...new Set(xs)].sort()
  return [...bySource]
    .filter(([, found]) => found.hits.length > 0 || found.unchecked.length > 0)
    .map(([source, found]) => ({ source, hits: sorted(found.hits), unchecked: sorted(found.unchecked) }))
    .sort((a, b) => (a.source < b.source ? -1 : 1))
}
