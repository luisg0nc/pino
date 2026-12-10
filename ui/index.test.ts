import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseManifest } from '@molda/sdk'
import type { UiHost } from '@molda/sdk/ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import manifest from '../toolkit.json'
import { activate, deactivate } from './index'

/** The little of a page `activate` puts pino's colours in: these tests run with no DOM. */
class Element {
  textContent = ''
  dataset: Record<string, string> = {}
  removed = false
  constructor(readonly tag: string) {}
  remove(): void {
    this.removed = true
  }
}

let head: Element[]
beforeEach(() => {
  head = []
  vi.stubGlobal('document', { createElement: (tag: string) => new Element(tag), head: { append: (one: Element) => void head.push(one) } })
})
afterEach(async () => {
  await deactivate()
  vi.unstubAllGlobals()
})

function activated() {
  const views: Array<{ kind: string; id: string; def: Parameters<UiHost['views']['register']>[2] }> = []
  const panels: Array<{ kind: string; id: string; def: Parameters<UiHost['panels']['register']>[2] }> = []
  void activate({
    views: { register: (kind: string, id: string, def: (typeof views)[number]['def']) => void views.push({ kind, id, def }) },
    panels: { register: (kind: string, id: string, def: (typeof panels)[number]['def']) => void panels.push({ kind, id, def }) }
  } as unknown as UiHost)
  return { views, panels }
}

const named = (list: Array<{ kind: string; id: string }>) => list.map(({ kind, id }) => ({ kind, id }))

test('the manifest names the UI module, the two views of a board and the panels, and is whole', () => {
  const read = parseManifest(manifest)
  expect(read).toMatchObject({ ok: true, manifest: { ui: 'dist/ui.js', sdk: '^1.2.0' } })
  if (read.ok) expect(read.warnings ?? []).toEqual([])
  expect(manifest.views).toEqual([
    { id: 'schematic', kind: 'board', name: 'Schematic' },
    { id: 'board', kind: 'board', name: 'Board' }
  ])
  expect(named(manifest.panels)).toEqual(['layers', 'checks', 'net', 'routing'].map((id) => ({ kind: 'board', id })))
})

test('activate registers the views and the panels the manifest lists, and no other', () => {
  const { views, panels } = activated()
  expect(named(views)).toEqual(named(manifest.views))
  expect(named(panels)).toEqual(named(manifest.panels))
})

test("activate puts pino's colours in the page, and deactivate takes them out", async () => {
  activated()
  expect(head).toHaveLength(1)
  expect(head[0]!.textContent).toContain('--pino-cu')
  await deactivate()
  expect(head[0]!.removed).toBe(true)
})

// What the SDK says of a toolkit's UI (`docs/toolkits.md`, "The UI module" and "The look").
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]))
// Neither the tests nor what is only for them (`testPanels.ts`) is part of the module.
const files = walk(__dirname).filter((path) => /\.(ts|css)$/.test(path) && !path.endsWith('.test.ts') && !path.endsWith('testPanels.ts'))
const sources = files.map((path) => readFileSync(path, 'utf8')).join('\n')

test("the UI module imports its own files and @molda/sdk/ui, and the SDK's types: nothing of the app's, nor a package", () => {
  expect(files.length).toBeGreaterThan(0)
  for (const path of files) {
    for (const [, type, from] of readFileSync(path, 'utf8').matchAll(/^(?:import|export)\s+(type\s+)?[^'"]*?from\s+['"]([^'"]+)['"]/gm)) {
      if (from!.startsWith('.')) expect(resolve(path, '..', from!).startsWith(__dirname), `${path}: ${from}`).toBe(true)
      else expect(from === '@molda/sdk/ui' || (type !== undefined && from === '@molda/sdk'), `${path}: ${from}`).toBe(true)
    }
  }
})

test("defines no class that starts with molda-: its own start with pino-", () => {
  // The rules the module writes: each selector of a class in a string of CSS.
  const defined = [...sources.matchAll(/^\s*\.([a-zA-Z][\w-]*)[^\n{;()=]*\{/gm)].map((m) => m[1]!)
  expect(defined.length).toBeGreaterThan(0)
  expect(defined.filter((name) => !name.startsWith('pino-'))).toEqual([])
})

test('sets no token of MOLDA’s, by a rule or by code, and names no custom property but the tokens and its own', () => {
  const set = [...sources.matchAll(/(?<![\w-])(--[a-z0-9-]+)\s*:|setProperty\(\s*['"](--[a-z0-9-]+)/g)].map((m) => m[1] ?? m[2]!)
  expect(set.filter((name) => !name.startsWith('--pino-'))).toEqual([])
})
