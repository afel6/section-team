// Loaded before a script (packet-repo.mjs, ENOTDIR_STAT), it makes fs.statSync and fs.lstatSync answer for a path under a file as Node 20 and 22 do outside
// Windows: they throw ENOTDIR, also with throwIfNoEntry: false. Windows says ENOENT there, so a test that needs the other answer loads this on any machine.
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { dirname } from 'node:path'

const { statSync, lstatSync } = fs
const isFile = path => {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}
const isUnderFile = path => dirname(path) !== path && (isFile(dirname(path)) || isUnderFile(dirname(path)))
const notAFolder = (syscall, path) => Object.assign(new Error(`ENOTDIR: not a directory, ${syscall} '${path}'`), { code: 'ENOTDIR', syscall, path })

for (const [syscall, original] of Object.entries({ stat: statSync, lstat: lstatSync })) {
  fs[`${syscall}Sync`] = (path, options) => {
    if (typeof path === 'string' && isUnderFile(path)) throw notAFolder(syscall, path)
    return original(path, options)
  }
}
syncBuiltinESMExports()
