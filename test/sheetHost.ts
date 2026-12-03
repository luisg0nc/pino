// What the tests of the Schematic view stand it on: a host and a context as the app's are, as far as the view uses
// them, over the files of the reference build. For tests only.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { BuildProblem, Mark, Selection } from '@molda/sdk'
import type { UiHost, ViewContext } from '@molda/sdk/ui'
import { vi } from 'vitest'

const fixture = (name: string): string => readFileSync(resolve(__dirname, 'fixtures/reference-build', name), 'utf8')
export const FILES = { 'schematic.svg': fixture('schematic.svg'), 'sheet.json': fixture('sheet.json'), 'circuit.json': fixture('circuit.json') }

let projects = 0

export function standIn() {
  /** A project of its own for each, since the view keeps where it was left. */
  const project = { id: `p${++projects}`, dir: '/projects/lamp', name: 'lamp' }
  const files = new Map<string, string>()
  const problems = new Map<number, BuildProblem[]>()
  /** What each fetch waits for, by URL. */
  const held = new Map<string, Promise<void>>()
  const url = (number: number, name: string): string => `molda-project://${project.id}/pino/builds/main/${number}/${name}`
  vi.stubGlobal('fetch', async (asked: string) => {
    await held.get(asked)
    const text = files.get(asked)
    return { ok: text !== undefined, status: text === undefined ? 404 : 200, text: async () => text ?? '' }
  })

  const heard = {
    selection: new Set<(s: Selection) => void>(),
    marks: new Set<(m: Mark[]) => void>(),
    tool: new Set<(t: 'none' | 'pin') => void>(),
    build: new Set<(b: { number: number } | null) => void>(),
    show: new Set<(data: unknown) => void>()
  }
  const listen = <T>(into: Set<T>, fn: T): (() => void) => (into.add(fn), () => void into.delete(fn))

  let selection: Selection = { refs: [], from: 'person' }
  let marks: Mark[] = []
  let tool: 'none' | 'pin' = 'none'
  let build: { number: number } | null = { number: 1 }
  /** A place shown before the view listened, which it is told as it does. */
  let shown: { data: unknown } | null = null

  const select = (refs: string[], from: Selection['from']): void => {
    selection = { refs, from }
    for (const fn of heard.selection) fn(selection)
  }
  const set = vi.fn((refs: string[]) => select(refs, 'view:pino'))
  const add = vi.fn(async (mark: Pick<Mark, 'item' | 'anchor' | 'note'>) => {
    const made: Mark = { ...mark, id: String(marks.length + 1), kind: 'pin', status: 'draft', by: 'person', madeAt: '' }
    marks = [...marks, made]
    for (const fn of heard.marks) fn(marks)
    return made
  })

  const host = {
    builds: {
      url: (_project: unknown, _item: string, number: number, ...inside: string[]) => url(number, inside.join('/')),
      problems: vi.fn(async (_project: unknown, _item: string, number: number) => problems.get(number) ?? [])
    },
    selection: { get: () => selection, set, on: (fn: (s: Selection) => void) => listen(heard.selection, fn) },
    marks: { list: () => marks, on: (fn: (m: Mark[]) => void) => listen(heard.marks, fn), add }
  } as unknown as UiHost

  const ctx = {
    project,
    item: { id: 'main', toolkit: 'pino', kind: 'board' },
    compare: null,
    get build() {
      return build
    },
    tool: { get: () => tool, on: (fn: (t: 'none' | 'pin') => void) => listen(heard.tool, fn) },
    onBuild: (fn: (b: { number: number } | null) => void) => listen(heard.build, fn),
    onShow: (fn: (data: unknown) => void) => {
      if (shown) fn(shown.data)
      return listen(heard.show, fn)
    }
  } as unknown as ViewContext

  return {
    host,
    ctx,
    set,
    add,
    heard,
    problems,
    /** The files of a build: the reference build's, with others in their place; a null one is not there. */
    put(number: number, over: Partial<Record<string, string | null>> = {}): void {
      for (const [name, text] of Object.entries({ ...FILES, ...over })) {
        if (text === null) files.delete(url(number, name))
        else files.set(url(number, name), text!)
      }
    },
    /** Makes a file of a build wait, until what this returns is called. */
    hold(number: number, name: string): () => void {
      let go = (): void => {}
      held.set(url(number, name), new Promise<void>((done) => (go = done)))
      return () => go()
    },
    select,
    showNothing: () => (shown = null),
    /** The host shows a place of the view. */
    show(data: unknown): void {
      shown = { data }
      for (const fn of heard.show) fn(data)
    },
    useTool(next: 'none' | 'pin'): void {
      tool = next
      for (const fn of heard.tool) fn(next)
    },
    buildIs(number: number | null): void {
      build = number === null ? null : { number }
      for (const fn of heard.build) fn(build)
    },
    marksAre(next: Mark[]): void {
      marks = next
      for (const fn of heard.marks) fn(marks)
    }
  }
}
