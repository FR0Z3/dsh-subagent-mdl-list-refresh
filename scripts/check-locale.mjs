/**
 * Locale parity check.
 *
 * The browser half duplicates its dictionaries inline (a bundle is one artifact
 * with no build step), while the Plugin Manager reads `locale/*.json` without
 * activating the plugin. Both must agree, and every locale must cover every key
 * of `settings`.
 *
 * Run: node scripts/check-locale.mjs
 */
import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const localeDir = path.join(root, 'locale')

/** Read the inline dictionaries straight out of the browser artifact. */
async function inlineDictionaries() {
  const source = await readFile(path.join(root, 'client.js'), 'utf8')
  const match = source.match(/const zh = (\{[\s\S]*?\n    \})\n\n    const en = (\{[\s\S]*?\n    \})\n/)
  if (match === null) throw new Error('check-locale: cannot find the inline zh/en dictionaries in client.js')
  // The literals are plain JSON objects.
  return { zh: JSON.parse(match[1]), en: JSON.parse(match[2]) }
}

const problems = []
const inline = await inlineDictionaries()
const reference = Object.keys(inline.en).sort()

const files = (await readdir(localeDir)).filter(name => name.endsWith('.json')).sort()
for (const file of files) {
  const language = file.slice(0, -'.json'.length)
  const document = JSON.parse(await readFile(path.join(localeDir, file), 'utf8'))
  const settings = document.settings ?? {}
  const keys = Object.keys(settings).sort()
  const missing = reference.filter(key => !(key in settings))
  const extra = keys.filter(key => !reference.includes(key))
  if (missing.length > 0) problems.push(`${file}: missing keys ${missing.join(', ')}`)
  if (extra.length > 0) problems.push(`${file}: unknown keys ${extra.join(', ')}`)
  if (document.meta?.title === undefined) problems.push(`${file}: meta.title is missing`)
  if (document.meta?.description === undefined) problems.push(`${file}: meta.description is missing`)
  const local = inline[language]
  if (local === undefined) {
    problems.push(`${file}: no inline ${language} dictionary in client.js`)
    continue
  }
  for (const key of keys) {
    if (local[key] !== settings[key]) {
      problems.push(`${file}: "${key}" differs from the inline dictionary`)
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join('\n'))
  process.exitCode = 1
} else {
  console.log(`locale: ${files.length} file(s) agree with the inline dictionaries (${reference.length} keys)`)
}
