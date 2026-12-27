// A lease glob of the plan file v0 as a regular expression over a path relative to its checkout, folders split by /: {a,b} is
// either part, ** any number of folders, * and ? stay inside one folder, and a trailing / names the folder with everything in it. So does a last
// part with no * or ?, which names a file or a folder; in a lease with braces only when it has none anywhere, so {src/*,src/a} does not grow.
// A ./ at the start of the lease, or of a part of braces, says nothing and is dropped, and on Windows a \ splits folders too.
// Letter case is ignored on Windows, as its file system does. Hand-rolled because path.matchesGlob is missing on Node 20.16 and 22.3.
const SPECIAL = /[.+^$()|[\]\\{}]/
const WILDCARD = /[*?]/

// Whether every { has its } and no } comes first; braces that do not pair are plain characters.
function paired(glob) {
  let depth = 0
  for (const c of glob) {
    depth += c === '{' ? 1 : c === '}' ? -1 : 0
    if (depth < 0) return false
  }
  return depth === 0
}

export function globToRegExp(glob, platform = process.platform) {
  const slashed = platform === 'win32' ? glob.replaceAll('\\', '/') : glob
  const text = slashed.endsWith('/') ? `${slashed}**` : slashed
  const braces = text.includes('{') && paired(text)
  const namesFolder = !WILDCARD.test(braces ? text : text.slice(text.lastIndexOf('/') + 1))
  const open = [] // for each brace around this place, whether it starts a part of the path, and so whether each of its parts does
  let starts = true // whether a part of the path starts here
  let source = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    const here = starts
    starts = c === '/'
    if (here && text.startsWith('**/', i)) [source, i, starts] = [`${source}(?:[^/]*/)*`, i + 2, true] // also matches no folder at all
    else if (here && text[i - 1] !== '/' && text.startsWith('./', i)) [i, starts] = [i + 1, true]
    else if (c === '*' && text[i + 1] === '*') [source, i] = [`${source}.*`, i + 1]
    else if (c === '*') source += '[^/]*'
    else if (c === '?') source += '[^/]'
    else if (braces && c === '{') {
      open.push(here)
      starts = here
      source += '(?:'
    } else if (braces && c === '}') {
      open.pop()
      source += ')'
    } else if (braces && c === ',' && open.length > 0) [source, starts] = [`${source}|`, open.at(-1)]
    else source += SPECIAL.test(c) ? `\\${c}` : c
  }
  return new RegExp(`^${source}${namesFolder ? '(?:/.*)?' : ''}$`, platform === 'win32' ? 'i' : '')
}
