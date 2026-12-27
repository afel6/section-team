import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const text = path => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const read = path => JSON.parse(text(path))

test('the repo is its own marketplace: one entry that points at the plugin at the repo root', () => {
  const marketplace = read('../.claude-plugin/marketplace.json')
  const plugin = read('../.claude-plugin/plugin.json')
  assert.equal(marketplace.name, 'section-team')
  assert.equal(typeof marketplace.owner?.name, 'string')
  assert.equal(marketplace.owner.email, undefined, 'no email: the owner keeps it private')
  assert.equal(marketplace.plugins.length, 1)
  const [entry] = marketplace.plugins
  assert.equal(entry.name, plugin.name)
  assert.equal(entry.source, './')
  assert.equal(entry.description, plugin.description)
})

test('package.json, plugin.json and the marketplace entry agree on the version', () => {
  const pkg = read('../package.json')
  const plugin = read('../.claude-plugin/plugin.json')
  const [entry] = read('../.claude-plugin/marketplace.json').plugins
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/)
  assert.equal(pkg.version, plugin.version)
  assert.ok(entry.version === undefined || entry.version === plugin.version, 'marketplace entry version must be absent or equal plugin.json')
})

// plugin.json is the one version source: validate --strict does not compare it with the README or the changelog.
test('the README and the top changelog entry name the plugin.json version, and the changelog entry is dated', () => {
  const { version } = read('../.claude-plugin/plugin.json')
  assert.match(text('../README.md'), new RegExp(`^Current version: ${version.replaceAll('.', '\\.')}\\.`, 'm'))
  const top = text('../CHANGELOG.md').split('\n').find(l => l.startsWith('## '))
  assert.match(top, new RegExp(`^## ${version.replaceAll('.', '\\.')} \\(\\d{4}-\\d{2}-\\d{2}\\)$`), top)
})

// wrong implementation: a release that raises the version and leaves a pin behind, so a team that pins as it is told gets an old release
test('every pin in the README and SECURITY.md names the plugin.json version', () => {
  const { version } = read('../.claude-plugin/plugin.json')
  for (const [path, count] of Object.entries({ '../README.md': 2, '../SECURITY.md': 1 })) {
    const pins = [...text(path).matchAll(/#section-team--v([^`\s]+)/g)].map(match => match[1])
    assert.deepEqual(pins, Array(count).fill(version), path)
  }
})

// Claude Code ignores permissionMode, hooks, mcpServers and initialPrompt in a plugin agent (docs: plugins/components,
// "Frontmatter fields in plugin agents"), so any other key would be a setting that silently does nothing.
test('every plugin agent uses only the frontmatter keys Claude Code reads for plugin agents', () => {
  const supported = new Set(['name', 'description', 'model', 'effort', 'maxTurns', 'autoCompactWindow', 'tools', 'disallowedTools', 'skills', 'memory', 'background', 'omitClaudeMd', 'isolation', 'color', 'experimental'])
  const files = readdirSync(fileURLToPath(new URL('../agents/', import.meta.url))).filter(f => f.endsWith('.md'))
  assert.ok(files.length >= 16, `${files.length} agent files`)
  for (const f of files) {
    const front = text(`../agents/${f}`).split(/^---$/m)[1]
    assert.ok(front, `${f} has no frontmatter`)
    for (const key of front.split(/\r?\n/).filter(l => /^[A-Za-z]/.test(l)).map(l => l.split(':')[0])) assert.ok(supported.has(key), `${f}: ${key} is ignored in a plugin agent`)
  }
})

// The upload of a plugin takes <word> in a name or a description for an XML tag and fails.
// wrong implementation: a placeholder such as <url> in the description of a skill, which every check on this machine lets through
test('no name or description of a shipped plugin, skill or agent holds an angle bracket', () => {
  const list = dir => readdirSync(fileURLToPath(new URL(`../${dir}/`, import.meta.url)))
  const skills = ['skills', 'directory/skills'].flatMap(dir => list(dir).map(name => `${dir}/${name}/SKILL.md`))
  const agents = ['agents', 'directory/agents', 'kit/agents'].flatMap(dir => list(dir).filter(f => f.endsWith('.md')).map(f => `${dir}/${f}`))
  // Each value with the indented lines that continue it.
  const ofFrontmatter = file => text(`../${file}`).split(/^---$/m)[1].match(/^(?:name|description):.*(?:\r?\n[ \t].*)*/gm)
  const ofManifest = file => {
    const found = []
    JSON.parse(text(`../${file}`), (key, value) => {
      if (key === 'name' || key === 'description') found.push(`${key}: ${value}`)
      return value
    })
    return found
  }
  const manifests = ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', 'directory/.claude-plugin/plugin.json', 'kit/.claude-plugin/plugin.json']
  const values = [...[...skills, ...agents].map(file => [file, ofFrontmatter(file)]), ...manifests.map(file => [file, ofManifest(file)])]
  for (const [file, found] of values) assert.ok(found?.length >= 2, `${file}: a name and a description`)
  assert.deepEqual(values.flatMap(([file, found]) => found.filter(value => /[<>]/.test(value)).map(value => `${file}: ${value}`)), [])
})

test('the listing says what the plugin does, what it costs and how to turn it off, with keywords and a homepage', () => {
  const plugin = read('../.claude-plugin/plugin.json')
  const marketplace = read('../.claude-plugin/marketplace.json')
  for (const part of ['supervisor', 'specialist', 'code-review gate', 'Team Board', 'about 7x', 'on average (12-14x on multi-area work)', '10x', '/team mode off']) assert.ok(plugin.description.includes(part), `plugin description lacks ${part}`)
  assert.equal(marketplace.plugins[0].description, plugin.description, 'the marketplace entry says the same')
  assert.ok(marketplace.description.includes('supervisor') && marketplace.description.includes('specialist'), marketplace.description)
  assert.ok(Array.isArray(plugin.keywords) && plugin.keywords.includes('multi-agent') && plugin.keywords.includes('code-review'))
  assert.equal(plugin.homepage, 'https://github.com/afel6/section-team#readme')
})
