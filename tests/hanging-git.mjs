import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'

// A git that never answers, first on PATH: one node script on every platform, so no shell or date flag is involved. Where the platform runs a
// script as git it is one with a node shebang; on Windows it is a copy of node.exe that preloads the script (NODE_OPTIONS, and only in a program
// named git.exe). bin is a new empty folder of the caller's, hookEnv the environment its hooks run in; env, what to add to that, gives the git to a
// hook. Each call appends "S <epoch ms of its process start>" to a log file in bin (the start is taken before node boots, so a slow boot counts as run
// time) and "T <epoch ms>" every 200 ms while it hangs, so the log shows how long the hook let it run. warm() starts the copy once with no preload,
// so the first-launch cost of a fresh exe (a scan on a loaded machine) falls outside the hook's window; reset() empties the log between hooks.
export function hangingGit(bin, hookEnv) {
  const log = join(bin, 'git-calls.log')
  const pathKey = Object.keys(hookEnv).find(key => key.toUpperCase() === 'PATH') ?? 'PATH'
  const env = { [pathKey]: `${bin}${delimiter}${hookEnv[pathKey] ?? ''}` }
  const body = [
    "const fs = require('node:fs')",
    `const log = ${JSON.stringify(log)}`,
    'fs.appendFileSync(log, `S ${Math.round(performance.timeOrigin)}\\n`)',
    'for (;;) {',
    '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200)',
    '  fs.appendFileSync(log, `T ${Date.now()}\\n`)',
    '}', ''].join('\n')
  const stub = { calls: () => callsIn(log), reset: () => rmSync(log, { force: true }), warm() {} }
  if (process.platform === 'win32') {
    copyFileSync(process.execPath, join(bin, 'git.exe'))
    const preload = join(bin, 'hang.cjs')
    writeFileSync(preload, `if (/^git\\.exe$/i.test(require('node:path').basename(process.execPath))) {\n${body}}\n`)
    const { NODE_OPTIONS: _skip, ...plain } = hookEnv
    stub.warm = () => spawnSync(join(bin, 'git.exe'), ['-e', ''], { env: plain, timeout: 120_000 })
    return { ...stub, env: { ...env, NODE_OPTIONS: `--require "${preload.replaceAll('\\', '/')}"` } }
  }
  writeFileSync(join(bin, 'git'), `#!/usr/bin/env node\n${body}`)
  chmodSync(join(bin, 'git'), 0o755)
  return { ...stub, env }
}

// The calls the log shows, each as how many ms it ran from its process start to its last tick (a call killed before it started is not in it).
function callsIn(log) {
  const lives = []
  for (const line of existsSync(log) ? readFileSync(log, 'utf8').split(/\r?\n/).filter(Boolean) : []) {
    const [kind, at] = [line[0], Number(line.slice(2))]
    if (kind === 'S') lives.push({ start: at, ran: 0 })
    else if (lives.length > 0) lives[lives.length - 1].ran = at - lives[lives.length - 1].start
  }
  return lives.map(call => call.ran)
}
