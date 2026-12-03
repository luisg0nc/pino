// The little of a page that pino's views draw on, for their tests, which run with no DOM. Not part of the module.

type Listener = (event: Record<string, unknown>) => void

/** The arguments of each call of a drawing method, in order, and what the context's properties were set to last. */
export interface Drawn {
  name: string
  args: unknown[]
  fillStyle: unknown
  strokeStyle: unknown
  lineWidth: unknown
}

/** A `Path2D` that counts what was put in it, and how many were made. */
export class FakePath2D {
  static made = 0
  parts: string[] = []
  constructor() {
    FakePath2D.made++
  }
  moveTo(): void {
    this.parts.push('moveTo')
  }
  lineTo(): void {
    this.parts.push('lineTo')
  }
  arc(): void {
    this.parts.push('arc')
  }
  closePath(): void {
    this.parts.push('closePath')
  }
  roundRect(): void {
    this.parts.push('roundRect')
  }
  addPath(): void {
    this.parts.push('addPath')
  }
}

export class FakeMatrix {
  translate(): this {
    return this
  }
  rotate(): this {
    return this
  }
  scale(): this {
    return this
  }
}

/** A 2D context that records what is drawn with it. */
export function fakeContext(canvas: { width: number; height: number } = { width: 0, height: 0 }): { ctx: CanvasRenderingContext2D; calls: Drawn[] } {
  const calls: Drawn[] = []
  const set: Record<string | symbol, unknown> = { canvas }
  const ctx = new Proxy(set, {
    get(held, name) {
      if (name in held) return held[name]
      return (...args: unknown[]) => {
        calls.push({ name: String(name), args, fillStyle: held.fillStyle, strokeStyle: held.strokeStyle, lineWidth: held.lineWidth })
        if (name === 'measureText') return { width: String(args[0]).length * 6 }
        if (name === 'createPattern') return { setTransform: () => {} }
        return undefined
      }
    }
  })
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls }
}

/** Colours each of which is its own name, so that a test can say what was drawn in which. */
export const NAMED_COLOURS = {
  paper: 'paper', ink: 'ink', muted: 'muted', accent: 'accent', accentWash: 'accentWash', onAccent: 'onAccent', warn: 'warn', fail: 'fail',
  cu: 'cu', cuFar: 'cuFar', hatch: 'hatch', hatchFar: 'hatchFar', silk: 'silk', rat: 'rat', userMark: 'userMark', agentMark: 'agentMark', onMark: 'onMark',
  signals: ['signal0', 'signal1'], supplies: ['supply0'],
  sheet: { paper: 'p', ink: 'i', fill: 'f', wire: 'w', net: 'n', pin: 'pin', block: 'b', dnp: 'd' },
  fontUi: 'ui', fontMono: 'mono'
}

export class FakeElement {
  children: FakeElement[] = []
  parent: FakeElement | null = null
  private words = ''
  className = ''
  title = ''
  type = ''
  hidden = false
  width = 0
  height = 0
  clientWidth = 0
  clientHeight = 0
  style: Record<string, string> = {}
  dataset: Record<string, string> = {}
  attributes: Record<string, string> = {}
  private listeners = new Map<string, Set<Listener>>()
  /** What `getContext` hands out; a test of a canvas puts its recorder here. */
  context: unknown = null

  constructor(readonly tag: string) {}

  readonly ownerDocument = { createElement: (tag: string): FakeElement => new FakeElement(tag) }

  get textContent(): string {
    return this.children.length ? this.children.map((child) => child.textContent).join('') : this.words
  }
  set textContent(words: string) {
    this.children = []
    this.words = words
  }

  append(...children: FakeElement[]): void {
    for (const child of children) {
      child.remove()
      child.parent = this
      this.children.push(child)
    }
  }
  replaceChildren(...children: FakeElement[]): void {
    for (const child of this.children) child.parent = null
    this.children = []
    this.words = ''
    this.append(...children)
  }
  remove(): void {
    if (!this.parent) return
    this.parent.children = this.parent.children.filter((child) => child !== this)
    this.parent = null
  }
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value
  }
  addEventListener(type: string, fn: Listener): void {
    const held = this.listeners.get(type) ?? new Set<Listener>()
    held.add(fn)
    this.listeners.set(type, held)
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn)
  }
  /** Sends an event to who listens on this element. */
  fire(type: string, event: Record<string, unknown> = {}): void {
    const full = { type, button: 0, clientX: 0, clientY: 0, pointerId: 1, preventDefault: () => {}, stopPropagation: () => {}, ...event }
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(full)
  }
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }
  }
  setPointerCapture(): void {}
  /** Only `[<attribute>]` is read: this element or the nearest above it that has the attribute. */
  closest(selector: string): FakeElement | null {
    return selector.slice(1, -1) in this.attributes ? this : (this.parent?.closest(selector) ?? null)
  }
  getContext(): unknown {
    if (!this.context && this.tag === 'canvas') {
      const { ctx, calls } = fakeContext(this)
      this.context = ctx
      this.drawn = calls
    }
    return this.context
  }
  /** What was drawn on this canvas. */
  drawn: Drawn[] = []

  /** This element and all below it. */
  all(): FakeElement[] {
    return [this, ...this.children.flatMap((child) => child.all())]
  }
  /** All of this element and those below it that have the class. */
  of(className: string): FakeElement[] {
    return this.all().filter((one) => one.className.split(' ').includes(className))
  }
  /** What a person reads here: the words of what is not hidden. */
  shown(): string {
    if (this.hidden || this.tag === 'style') return ''
    return this.children.length ? this.children.map((child) => child.shown()).filter(Boolean).join(' ') : this.words
  }
}
