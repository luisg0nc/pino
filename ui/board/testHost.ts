// An app for the Board view's tests: a host and a view's context that record what the view asks and says what they
// are told to, a build's and a route's files behind `fetch`, and the little of a browser the view uses. Not part of the
// module.

import type { BuildProblem, Mark, Selection } from '@molda/sdk'
import type { UiHost, ViewContext } from '@molda/sdk/ui'
import { FakeElement, FakeMatrix, FakePath2D, fakeContext, type Drawn } from '../testDom'

/** A way to hold an answer back until a test lets it go. */
export function gate(): { held: Promise<void>; open(): void } {
  let open!: () => void
  const held = new Promise<void>((resolve) => (open = resolve))
  return { held, open }
}

/** Long enough for what waits on promises alone to be done. */
export const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5))

export interface FakeCanvas {
  width: number
  height: number
  drawn: Drawn[]
}

/** The globals a view uses, to stub. `pictures` are the canvases made off the screen. */
export function browser() {
  const pictures: FakeCanvas[] = []
  const observers = new Set<() => void>()
  const themes = new Set<() => void>()
  const files = new Map<string, string>()
  const holds = new Map<string, Promise<void>>()
  const asked: string[] = []
  const keys = new Set<(event: unknown) => void>()

  class Offscreen {
    drawn: Drawn[] = []
    private context: CanvasRenderingContext2D
    constructor(
      public width: number,
      public height: number
    ) {
      const made = fakeContext(this)
      this.context = made.ctx
      this.drawn = made.calls
      pictures.push(this)
    }
    getContext(): CanvasRenderingContext2D {
      return this.context
    }
    /** A PNG's first bytes, which say its size. */
    async convertToBlob(options: { type: string }): Promise<Blob> {
      const bytes = new Uint8Array(33)
      bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
      new DataView(bytes.buffer).setUint32(16, this.width)
      new DataView(bytes.buffer).setUint32(20, this.height)
      return new Blob([bytes], { type: options.type })
    }
  }

  const globals: Record<string, unknown> = {
    Path2D: FakePath2D,
    DOMMatrix: FakeMatrix,
    OffscreenCanvas: Offscreen,
    ResizeObserver: class {
      constructor(private heard: () => void) {}
      observe(): void {
        observers.add(this.heard)
      }
      disconnect(): void {
        observers.delete(this.heard)
      }
    },
    // The window's keys.
    addEventListener: (type: string, fn: (event: unknown) => void) => void (type === 'keydown' && keys.add(fn)),
    removeEventListener: (_type: string, fn: (event: unknown) => void) => void keys.delete(fn),
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 0),
    cancelAnimationFrame: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
    matchMedia: () => ({
      matches: false,
      addEventListener: (_type: string, fn: () => void) => void themes.add(fn),
      removeEventListener: (_type: string, fn: () => void) => void themes.delete(fn)
    }),
    // Each property of pino's reads as its own short name, as `NAMED_COLOURS` has them.
    getComputedStyle: () => ({
      getPropertyValue: (name: string) => {
        const short = name.replace(/^--(pino-)?/, '').replace(/-(\w)/g, (_, c: string) => c.toUpperCase())
        const renamed: Record<string, string> = { accentSoft: 'accentWash', netSignal0: 'signal0', netSignal1: 'signal1', netSupply0: 'supply0' }
        return renamed[short] ?? short
      }
    }),
    document: {
      documentElement: {},
      createElement: (tag: string) => new FakeElement(tag),
      fonts: { load: async () => [], ready: Promise.resolve() }
    },
    fetch: async (url: string) => {
      asked.push(url)
      await holds.get(url)
      const text = files.get(url)
      return text === undefined ? { ok: false, status: 404, text: async () => '' } : { ok: true, status: 200, text: async () => text }
    }
  }

  return {
    globals,
    pictures,
    files,
    holds,
    asked,
    observers,
    themes,
    keys,
    /** A key pressed in the window. Says whether who heard it kept it from doing anything else. */
    press(key: string, more: Record<string, unknown> = {}): boolean {
      let prevented = false
      const event = { key, ctrlKey: false, metaKey: false, altKey: false, defaultPrevented: false, target: null, preventDefault: () => void (prevented = true), ...more }
      for (const fn of [...keys]) fn(event)
      return prevented
    },
    /** The element has changed its size. */
    resize: () => [...observers].forEach((heard) => heard())
  }
}

export const PROJECT = { id: 'p1', dir: '/projects/lamp', name: 'lamp' }

export function fakeApp() {
  const problems = new Map<number, BuildProblem[]>()
  const routes = new Map<number, { number: number; folder: string[] }>()
  const added: Array<{ item: string; anchor: unknown; note: string }> = []
  let selection: Selection = { refs: [], from: 'person' }
  const selecting = new Set<(s: Selection) => void>()
  const selected: string[][] = []
  let marks: Mark[] = []
  const marking = new Set<(all: Mark[]) => void>()
  const state = { refuseMark: null as string | null }

  /** The selection as someone makes it. */
  const select = (from: Selection['from'], ...refs: string[]): void => {
    selection = { refs, from }
    for (const fn of [...selecting]) fn(selection)
  }

  const host = {
    toolkit: { id: 'pino', version: '0.1.0' },
    call: async (op: string, body: { build: number }) => (op === 'board.route' ? (routes.get(body.build) ?? null) : null),
    builds: {
      url: (_project: unknown, item: string, build: number, ...inside: string[]) => `build:${item}/${build}/${inside.join('/')}`,
      problems: async (_project: unknown, _item: string, build: number) => problems.get(build) ?? []
    },
    storage: { url: (_project: unknown, ...inside: string[]) => `store:${inside.join('/')}` },
    selection: {
      get: () => selection,
      set: (refs: string[]) => {
        selected.push(refs)
        select('view:pino', ...refs)
      },
      on: (fn: (s: Selection) => void) => {
        selecting.add(fn)
        return () => void selecting.delete(fn)
      }
    },
    marks: {
      list: (item: string) => marks.filter((m) => m.item === item),
      on: (fn: (all: Mark[]) => void) => {
        marking.add(fn)
        return () => void marking.delete(fn)
      },
      add: async (mark: (typeof added)[number]) => {
        if (state.refuseMark) throw new Error(state.refuseMark)
        added.push(mark)
        return mark
      }
    }
  } as unknown as UiHost

  return {
    host,
    problems,
    routes,
    added,
    selected,
    state,
    select,
    listeners: () => selecting.size + marking.size,
    setMarks(next: Mark[]) {
      marks = next
      for (const fn of [...marking]) fn(next)
    }
  }
}

export function fakeContextOfView(build: number | null = 1, compare: ViewContext['compare'] = null) {
  const building = new Set<(b: { number: number } | null) => void>()
  const showing = new Set<(data: unknown) => void>()
  const tooling = new Set<(tool: 'none' | 'pin') => void>()
  let now = build === null ? null : { number: build }
  let tool: 'none' | 'pin' = 'none'
  const ctx: ViewContext = {
    project: PROJECT,
    item: { id: 'ctl', toolkit: 'pino', kind: 'board' },
    tool: {
      get: () => tool,
      on: (fn) => {
        tooling.add(fn)
        return () => void tooling.delete(fn)
      }
    },
    onShow: (fn) => {
      showing.add(fn)
      return () => void showing.delete(fn)
    },
    get build() {
      return now
    },
    onBuild: (fn) => {
      building.add(fn)
      return () => void building.delete(fn)
    },
    compare
  }
  return {
    ctx,
    buildIs(number: number | null) {
      now = number === null ? null : { number }
      for (const fn of [...building]) fn(now)
    },
    show: (data: unknown) => [...showing].forEach((fn) => fn(data)),
    holdTool(next: 'none' | 'pin') {
      tool = next
      for (const fn of [...tooling]) fn(next)
    },
    listeners: () => building.size + showing.size + tooling.size
  }
}
