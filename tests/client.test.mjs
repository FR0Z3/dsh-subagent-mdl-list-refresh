/**
 * Client-half tests: the settings panel renders, calls the Host route, and
 * writes settings through the form fence. React is provided by the deployment,
 * so the test supplies the same module the browser loader would.
 *
 * Run: node --test tests/client.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

/** Minimal stand-ins for the browser module table and the loader. */
function makeHarness({ hostValue, hostError } = {}) {
  const registered = { slots: [], locales: [] }
  let factory

  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useCallback: fn => fn,
    useEffect: () => {},
    useMemo: fn => fn(),
    useRef: value => ({ current: value }),
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
  }

  const moduleTable = { react: React }

  const globalObject = {
    __ModuleLoader__: {
      load({ id, factory: received }) {
        assert.equal(id, 'dsh-subagent-models-refresh')
        factory = received
      },
    },
  }

  const ctx = {
    effect: (fn) => { fn() },
    locale: {
      register: (ns, dictionaries) => { registered.locales.push({ ns, dictionaries }) },
      bind: () => (key, values) => {
        const table = registered.locales.at(-1)?.dictionaries?.en ?? {}
        const text = table[key] ?? key
        return values === undefined
          ? text
          : String(text).replace(/\{(\w+)\}/g, (m, k) => (values[k] === undefined ? m : String(values[k])))
      },
    },
    slots: {
      inject: (owner, install) => { registered.slots.push({ owner, install }) },
      register: (options, component) => ({ options, component }),
    },
    get: (key) => {
      if (key === 'connection') {
        return {
          rpc: {
            async call(_channel, method) {
              if (hostError !== undefined) throw new Error(hostError)
              assert.equal(method, 'subagent-models-refresh/status')
              return { ok: true, value: hostValue }
            },
          },
        }
      }
      if (key === 'configForms') {
        return {
          get: () => ({
            subscribe: () => () => {},
            getSnapshot: () => ({ status: 'ready', writable: true, value: { enabled: true } }),
          }),
        }
      }
      return undefined
    },
  }

  // Evaluate the browser artifact against the harness globals. The loader hands
  // the factory its own `require`, resolved from the module table, so the test
  // passes that table-backed function rather than the file's own require.
  const source = require('node:fs').readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const run = new Function('window', 'require', source)
  run(globalObject, specifier => moduleTable[specifier])

  const plugin = factory(specifier => {
    const value = moduleTable[specifier]
    if (value === undefined) throw new Error(`unexpected module request: ${specifier}`)
    return value
  })
  plugin.apply(ctx)

  return { plugin, registered, ctx, React }
}

test('the client half registers one settings page and one bundle card', () => {
  const { registered } = makeHarness()
  const owners = registered.slots.map(entry => entry.owner)
  assert.deepEqual(owners, ['settings.section', 'plugins.bundle.config'])

  const page = registered.slots[0].install()
  assert.equal(page.options.name, 'settings.section')
  assert.equal(page.options.id, 'dsh-subagent-models-refresh')
  assert.equal(typeof page.component, 'function')

  const card = registered.slots[1].install()
  assert.equal(card.options.name, 'plugins.bundle.config')
  assert.equal(card.options.key, 'dsh-subagent-models-refresh')
})

test('the panel renders its controls and the refresh buttons', () => {
  const { registered } = makeHarness()
  const page = registered.slots[0].install()
  const element = page.component()
  assert.equal(typeof element.type, 'function')
  const tree = element.type(element.props)

  const english = registered.locales[0].dictionaries.en
  const texts = []
  // Render function components the way React would, so nested rows contribute
  // their own text instead of staying as unexpanded elements.
  const walk = node => {
    if (node === null || node === undefined || typeof node === 'boolean') return
    if (typeof node === 'string') { texts.push(node); return }
    if (typeof node === 'function') { walk(node({})); return }
    if (Array.isArray(node)) { for (const child of node) walk(child); return }
    if (typeof node.type === 'function') { walk(node.type(node.props)); return }
    if (node.children !== undefined) for (const child of node.children) walk(child)
  }
  walk(tree)
  assert.ok(texts.includes(english.title), 'renders the title')
  assert.ok(texts.includes(english.description), 'renders the description')
  assert.ok(texts.includes(english.refresh), 'renders the refresh button')
  assert.ok(texts.includes(english.refreshDry), 'renders the preview button')
  assert.ok(texts.includes(english.commandHint), 'documents the command')
  assert.ok(texts.includes(english.auto), 'renders the automatic-refresh row')
  assert.ok(texts.includes(english.tool), 'renders the tool row')
})

test('both locale dictionaries carry the same keys', () => {
  const { registered } = makeHarness()
  const { dictionaries } = registered.locales[0]
  const zh = Object.keys(dictionaries.zh).sort()
  const en = Object.keys(dictionaries.en).sort()
  assert.deepEqual(zh, en, 'the two dictionaries must stay in step')
})

test('the locale files on disk match the inline dictionaries', async () => {
  const { readFile } = await import('node:fs/promises')
  const { registered } = makeHarness()
  const { dictionaries } = registered.locales[0]
  for (const [language, inline] of Object.entries(dictionaries)) {
    const file = JSON.parse(await readFile(new URL(`../locale/${language}.json`, import.meta.url), 'utf8'))
    for (const [key, value] of Object.entries(inline)) {
      assert.equal(file.settings[key], value, `${language}.${key} drifted from the inline dictionary`)
    }
  }
})
