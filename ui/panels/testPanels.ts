// For the tests of the panels: the little of a DOM they draw with, since the tests run with none, and the part of a
// UiHost they use, whose build files are the ones a test puts there.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BuildProblem, Selection } from '@molda/sdk'
import type { UiHost, ViewContext } from '@molda/sdk/ui'
import { vi } from 'vitest'
import { forgetBuildFiles } from '../files'
import { forgetViewState } from '../viewState'

export class Element {
  children: Element[] = []
  private own = ''
  className = ''
  type = ''
  disabled = false
  max = 0
  value = 0
  onclick: (() => void) | null = null
  private readonly attributes = new Map<string, string>()
  constructor(readonly tag: string) {}
  readonly ownerDocument = { createElement: (tag: string) => new Element(tag) }
  get textContent(): string {
    return this.own + this.children.map((child) => child.textContent).join('')
  }
  set textContent(words: string) {
    this.own = words
    this.children = []
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }
  append(...children: Element[]): void {
    this.children.push(...children)
  }
  replaceChildren(...children: Element[]): void {
    this.own = ''
    this.children = children
  }
}

export const all = (el: Element, wanted: (one: Element) => boolean): Element[] => [
  ...(wanted(el) ? [el] : []),
  ...el.children.flatMap((child) => all(child, wanted))
]
export const buttons = (el: Element): Element[] => all(el, (one) => one.tag === 'button')
export const button = (el: Element, words: string): Element => {
  const found = buttons(el).find((one) => one.textContent.includes(words))
  if (!found) throw new Error(`no button "${words}" among ${JSON.stringify(buttons(el).map((one) => one.textContent))}`)
  return found
}

/** What a person reads: one line for each paragraph, heading, button and item, a row's name and value apart. */
export function lines(el: Element): string[] {
  if (el.tag === 'style') return []
  if (['div', 'ul', 'li'].includes(el.tag)) return el.children.flatMap(lines)
  const words = el.children.length ? el.children.map((child) => child.textContent).join(' ') : el.textContent
  return words ? [words] : []
}

export const reference = (name: string): string => readFileSync(join(__dirname, '../../test/fixtures/reference-build', name), 'utf8')

export function panelSetUp() {
  forgetBuildFiles()
  forgetViewState()
  /** By `<build>/<path>`. */
  const files = new Map<string, string>()
  const problems = new Map<number, BuildProblem[]>()
  const heard = new Map<string, Set<(body: unknown) => void>>()
  let selection: Selection = { refs: [], from: 'person' }
  const selecting = new Set<(s: Selection) => void>()
  vi.stubGlobal('fetch', async (url: string) => {
    const text = files.get(url)
    return { ok: text !== undefined, status: text === undefined ? 404 : 200, text: async () => text ?? '' }
  })
  const show = vi.fn(async (_where: { view: string; ref?: string; problem?: number; build?: number }) => {})
  const call = vi.fn(async (_op: string, _body?: unknown): Promise<unknown> => null)
  const host = {
    show,
    call,
    on: (event: string, fn: (body: unknown) => void) => {
      const mine = heard.get(event) ?? new Set()
      heard.set(event, mine.add(fn))
      return () => void mine.delete(fn)
    },
    selection: {
      get: () => selection,
      on: (fn: (s: Selection) => void) => {
        selecting.add(fn)
        return () => void selecting.delete(fn)
      }
    },
    builds: {
      url: (_: unknown, _item: string, number: number, ...inside: string[]) => `${number}/${inside.join('/')}`,
      problems: async (_: unknown, item: string, number: number) => {
        const found = problems.get(number)
        if (!found) throw new Error(`${item} has no build #${number}.`)
        return found
      }
    }
  } as unknown as UiHost

  let build: { number: number } | null = { number: 1 }
  let compare: ViewContext['compare'] = null
  const building = new Set<(b: { number: number } | null) => void>()
  const ctx = {
    project: { id: 'p1', dir: '/projects/lamp', name: 'lamp' },
    item: { id: 'ctl', toolkit: 'pino', kind: 'board' },
    get build() {
      return build
    },
    get compare() {
      return compare
    },
    onBuild: (fn: (b: { number: number } | null) => void) => {
      building.add(fn)
      return () => void building.delete(fn)
    }
  } as unknown as ViewContext

  const el = new Element('div')
  return {
    host,
    ctx,
    el,
    show,
    call,
    files,
    problems,
    put: (number: number, name: string, text: string) => void files.set(`${number}/${name}`, text),
    /** The build the panel is to draw; those that listen hear of it. */
    toBuild: (number: number | null) => {
      build = number === null ? null : { number }
      for (const fn of building) fn(build)
    },
    comparing: () => void (compare = { side: 'from', other: 2, data: null }),
    select: (...refs: string[]) => {
      selection = { refs, from: 'person' }
      for (const fn of selecting) fn(selection)
    },
    send: (event: string, body: unknown) => {
      for (const fn of heard.get(event) ?? []) fn(body)
    },
    /** How many still listen, to anything. */
    listening: () => building.size + selecting.size + [...heard.values()].reduce((sum, one) => sum + one.size, 0),
    mount: (panel: Parameters<UiHost['panels']['register']>[2]) => panel.mount(el as unknown as HTMLElement, ctx),
    lines: () => lines(el)
  }
}
