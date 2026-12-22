// @vitest-environment jsdom
import type { Mark } from '@molda/sdk'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { forgetBuildFiles } from '../files'
import { FILES, standIn } from '../../test/sheetHost'
import { checkSheet } from './types'
import { schematicView } from './view'

const sheet = checkSheet(JSON.parse(FILES['sheet.json']))!
const u2 = sheet.symbols.find((s) => s.ref === 'U2')!
const vin = u2.pins.find((p) => p.number === '1')!
const middle = { x: (u2.x0 + u2.x1) / 2, y: (u2.y0 + u2.y1) / 2 }
const BARE = { x: 1, y: 1 }
/** Where a part stands among the sheet's symbols, which is the order their marks are drawn in. */
const sheetOrder = (ref: string): number => sheet.symbols.findIndex((s) => s.ref === ref)

const W = 800
const H = 600
let unmounts: Array<() => void> = []

beforeEach(() => {
  forgetBuildFiles()
  // jsdom lays nothing out: every element is as large as the stage.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(W)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(H)
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} })
  // jsdom refuses to capture a pointer it never saw pressed, and the events here are made by hand.
  Element.prototype.setPointerCapture = () => {}
  // A frame comes at once, unless a test holds the frames back.
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => (fn(0), 0))
  vi.stubGlobal('cancelAnimationFrame', () => {})
})
afterEach(() => {
  for (const unmount of unmounts) unmount()
  unmounts = []
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

type StandIn = ReturnType<typeof standIn>

function mount(stand: StandIn) {
  const el = document.body.appendChild(document.createElement('div'))
  const unmount = schematicView(stand.host).mount(el, stand.ctx)
  unmounts.push(unmount)
  const $ = <T extends Element = HTMLElement>(selector: string): T | null => el.querySelector<T & Element>(selector) as T | null
  const stage = (): HTMLElement => $('.pino-sheet-stage')!
  const viewBox = (): number[] => $<SVGElement>('.pino-sheet-over')!.getAttribute('viewBox')!.split(' ').map(Number)
  const screen = (p: { x: number; y: number }): { x: number; y: number } => {
    const [x, y, w] = viewBox()
    return { x: (p.x - x!) * (W / w!), y: (p.y - y!) * (W / w!) }
  }
  /** What of the sheet is on show. */
  const sees = (p: { x: number; y: number }): boolean => {
    const at = screen(p)
    return at.x >= 0 && at.x <= W && at.y >= 0 && at.y <= H
  }
  const pointer = (type: string, at: { x: number; y: number }, target: Element = stage(), button = 0): void =>
    void target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: at.x, clientY: at.y, button }))
  const click = (p: { x: number; y: number }): void => {
    pointer('pointerdown', screen(p))
    pointer('pointerup', screen(p))
  }
  const words = (): string => el.textContent ?? ''
  return { el, unmount, $, stage, viewBox, screen, sees, pointer, click, words, note: () => $('.pino-sheet-note')!.textContent }
}

async function drawn(stand: StandIn = standIn(), number = 1) {
  stand.put(number)
  const view = mount(stand)
  await vi.waitFor(() => expect(view.$('.pino-sheet-ink > svg')).not.toBeNull())
  return { stand, ...view }
}

describe('the drawing', () => {
  test("shows KiCad's sheet in pino's ink, fitted to what is drawn, and the hint of what the pointer does", async () => {
    const { $, sees, words } = await drawn()
    expect($('.pino-sheet-ink > svg')!.outerHTML).toContain('var(--pino-sch-wire)')
    for (const f of sheet.frames) expect(sees({ x: f.x0, y: f.y0 }) && sees({ x: f.x1, y: f.y1 })).toBe(true)
    expect(words()).toContain('Click a part, pin or wire · drag pans · scroll zooms')
    // Both lie over each other in sheet millimetres.
    expect($('.pino-sheet-ink > svg')!.getAttribute('viewBox')).toBe($('.pino-sheet-over')!.getAttribute('viewBox'))
  })

  test('gives a part that is not fitted a dashed outline and the words, not a colour alone', async () => {
    const { $ } = await drawn()
    await vi.waitFor(() => expect($('[data-dnp="R9"]')).not.toBeNull())
    expect($('[data-dnp="R9"] rect')).not.toBeNull()
    expect($('[data-dnp="R9"] text')!.textContent).toBe('not fitted')
    expect($('[data-dnp="U2"]')).toBeNull()
    // The words stand clear above the line where KiCad writes a part's reference.
    const r9 = sheet.symbols.find((s) => s.ref === 'R9')!
    expect(Number($('[data-dnp="R9"] text')!.getAttribute('y'))).toBeLessThanOrEqual(r9.y0 - 3.4)
  })

  test('zooms at the pointer with the wheel, pans with a drag, which selects nothing, and fits again', async () => {
    const { stage, viewBox, screen, pointer, $, stand } = await drawn()
    const fitted = viewBox()
    const at = screen(middle)
    stage().dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, deltaY: -400 }))
    expect(viewBox()[2]).toBeLessThan(fitted[2]!)
    expect(screen(middle).x).toBeCloseTo(at.x, 3)
    expect(screen(middle).y).toBeCloseTo(at.y, 3)
    const before = screen(middle)
    pointer('pointerdown', before)
    pointer('pointermove', { x: before.x + 50, y: before.y + 20 })
    pointer('pointerup', { x: before.x + 50, y: before.y + 20 })
    expect(screen(middle).x).toBeCloseTo(before.x + 50, 3)
    expect(stand.set).not.toHaveBeenCalled()
    ;($('.pino-sheet-fit') as HTMLElement).click()
    viewBox().forEach((v, i) => expect(v).toBeCloseTo(fitted[i]!, 3))
  })

  test('pans with the middle button, which clicks nothing', async () => {
    const { viewBox, screen, pointer, stage, stand } = await drawn()
    const [x] = viewBox()
    const at = screen(middle)
    pointer('pointerdown', at, stage(), 1)
    pointer('pointermove', { x: at.x + 40, y: at.y })
    pointer('pointerup', { x: at.x + 40, y: at.y }, stage(), 1)
    expect(viewBox()[0]).toBeLessThan(x!)
    expect(stand.set).not.toHaveBeenCalled()
  })

  test('is left where the person had it when the view is drawn again, and when a new build comes', async () => {
    const first = await drawn()
    first.stage().dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 10, clientY: 10, deltaY: -300 }))
    const left = first.viewBox()
    first.stand.put(2)
    first.stand.buildIs(2)
    await vi.waitFor(() => expect(first.el.querySelector('.pino-sheet')!.getAttribute('data-build')).toBe('2'))
    expect(first.viewBox()).toEqual(left)
    first.unmount()
    const again = mount(first.stand)
    await vi.waitFor(() => expect(again.$('.pino-sheet-ink > svg')).not.toBeNull())
    expect(again.viewBox()).toEqual(left)
  })
})

describe('the place that is kept', () => {
  /** A view mounted at one size and taken down, as `look` mounts one off the screen, then one at the stage's size. */
  async function after(act: (first: Awaited<ReturnType<typeof drawn>>) => void) {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1600)
    const first = await drawn()
    act(first)
    first.unmount()
    width.mockReturnValue(W)
    const again = mount(first.stand)
    await vi.waitFor(() => expect(again.$('.pino-sheet-ink > svg')).not.toBeNull())
    return again
  }
  const fresh = async (): Promise<number[]> => (await drawn()).viewBox()

  test('is none for a sheet that was only fitted, as for a picture taken off the screen', async () => {
    const again = await after(() => {})
    expect(again.viewBox()).toEqual(await fresh())
  })

  test('is none for one that was only framed on what was shown', async () => {
    const again = await after(({ stand }) => {
      stand.select(['main/U2'], 'agent')
      stand.select([], 'scene')
    })
    expect(again.viewBox()).toEqual(await fresh())
  })

  test('is none again once the person fits the sheet', async () => {
    const again = await after(({ stage, $ }) => {
      stage().dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 10, clientY: 10, deltaY: -300 }))
      ;($('.pino-sheet-fit') as HTMLElement).click()
    })
    expect(again.viewBox()).toEqual(await fresh())
  })
})

describe('in Compare', () => {
  /** The reference circuit without these parts. */
  const without = (...refs: string[]): string => {
    const circuit = JSON.parse(FILES['circuit.json']) as { parts: Array<{ ref: string }> }
    return JSON.stringify({ ...circuit, parts: circuit.parts.filter((p) => !refs.includes(p.ref)) })
  }
  /** One side of a Compare of #1 with #2: build 1 lacks `onlyNew`, and build 2 lacks `onlyOld`. */
  async function sideOf(side: 'from' | 'to', { onlyOld = [] as string[], onlyNew = [] as string[], over = {} as Record<number, Record<string, string | null>> } = {}) {
    const stand = standIn()
    stand.put(1, { 'circuit.json': without(...onlyNew), ...over[1] })
    stand.put(2, { 'circuit.json': without(...onlyOld), ...over[2] })
    const number = side === 'from' ? 1 : 2
    stand.buildIs(number)
    Object.assign(stand.ctx, { compare: { side, other: 3 - number, data: null } })
    const view = mount(stand)
    await vi.waitFor(() => expect(view.$('.pino-sheet-ink > svg')).not.toBeNull())
    const marked = () => [...view.el.querySelectorAll<SVGElement>('[data-compared]')].map((g) => [g.getAttribute('data-compared'), g.querySelector('text')!.textContent])
    return { stand, ...view, marked }
  }

  test('the newer side marks the parts added, each with the word, and names them', async () => {
    const view = await sideOf('to', { onlyNew: ['D2', 'R7'], onlyOld: ['U2'] })
    await vi.waitFor(() => expect(view.marked()).toEqual([['R7', 'added'], ['D2', 'added']].sort((a, b) => sheetOrder(a[0]!) - sheetOrder(b[0]!))))
    expect(view.$('[data-compared="D2"] rect')).not.toBeNull()
    expect(view.note()).toContain('Added since #1: R7, D2.')
  })

  test('the older side marks the parts removed', async () => {
    const view = await sideOf('from', { onlyNew: ['D2'], onlyOld: ['U2'] })
    await vi.waitFor(() => expect(view.marked()).toEqual([['U2', 'removed']]))
    expect(view.note()).toContain('Removed in #2: U2.')
  })

  test('with no part added or removed nothing is marked, and each side says so', async () => {
    const newer = await sideOf('to')
    await vi.waitFor(() => expect(newer.note()).toContain('No part was added since #1.'))
    const older = await sideOf('from')
    await vi.waitFor(() => expect(older.note()).toContain('No part was removed in #2.'))
    expect([...newer.marked(), ...older.marked()]).toEqual([])
  })

  test('with the other build’s circuit missing, the sheet is drawn and the view says what is not known', async () => {
    const view = await sideOf('to', { over: { 1: { 'circuit.json': null } } })
    await vi.waitFor(() => expect(view.note()).toContain('Which parts were added since #1 is not known. Build #1 has no circuit.json.'))
    expect(view.marked()).toEqual([])
    expect(view.$('.pino-sheet-ink > svg')).not.toBeNull()
  })

  test('with no sheet.json the parts are named and none is outlined', async () => {
    const view = await sideOf('to', { onlyNew: ['D2'], over: { 2: { 'sheet.json': null } } })
    await vi.waitFor(() => expect(view.note()).toContain('Added since #1: D2.'))
    expect(view.marked()).toEqual([])
  })

  test('outside Compare no part is marked and nothing is said of added parts', async () => {
    const view = await drawn()
    expect(view.$('[data-compared]')).toBeNull()
    expect(view.note()).not.toMatch(/added|removed/i)
  })
})

describe('a build of no board yet', () => {
  /** What such a build wrote: result.json alone. */
  const EMPTY = { 'schematic.svg': null, 'sheet.json': null, 'circuit.json': null, 'result.json': JSON.stringify({ verdict: 'ok', empty: true }) }

  test('says that nothing is built, and not that a file is missing', async () => {
    const stand = standIn()
    stand.put(1, EMPTY)
    const view = mount(stand)
    await vi.waitFor(() => expect(view.$('.pino-sheet-words')!.textContent).toBe('Nothing built yet.'))
    expect(view.words()).not.toContain('schematic.svg')
    await expect(schematicView(stand.host).capture!({}, { width: 640, height: 400 }, stand.ctx)).rejects.toThrow(new Error('Nothing built yet.'))
  })

  test('as the other side of Compare, has no part: every part here was added', async () => {
    const stand = standIn()
    stand.put(1, EMPTY)
    stand.put(2)
    stand.buildIs(2)
    Object.assign(stand.ctx, { compare: { side: 'to', other: 1, data: null } })
    const view = mount(stand)
    await vi.waitFor(() => expect(view.note()).toContain('Added since #1: '))
    expect(view.note()).not.toContain('not known')
  })
})

describe('what is missing is said, and the rest is drawn', () => {
  test('with no sheet.json the drawing shows, selection is off, and a line says why', async () => {
    const stand = standIn()
    stand.put(1, { 'sheet.json': null })
    const { $, note, click, viewBox } = mount(stand)
    await vi.waitFor(() => expect($('.pino-sheet-ink > svg')).not.toBeNull())
    expect(note()).toBe('Build #1 has no sheet.json. Nothing on the schematic can be selected.')
    // The whole paper, since nothing says where on it the drawing is.
    expect(viewBox()[2]).toBeGreaterThan(400)
    click(middle)
    expect(stand.set).not.toHaveBeenCalled()
    stand.select(['main/U2'], 'agent')
    expect($('.pino-sheet-selected')).toBeNull()
    expect(note()).toBe('Build #1 has no sheet.json. Nothing on the schematic can be selected.')
  })

  test('so it is with a sheet.json of another format', async () => {
    const stand = standIn()
    stand.put(1, { 'sheet.json': '{"schema":"pino.sheet/9"}' })
    const { $, note } = mount(stand)
    await vi.waitFor(() => expect($('.pino-sheet-ink > svg')).not.toBeNull())
    expect(note()).toBe('sheet.json of build #1 is not a sheet this view reads. Nothing on the schematic can be selected.')
  })

  test('with no circuit.json all is as it was, with fewer words', async () => {
    const stand = standIn()
    stand.put(1, { 'circuit.json': null })
    const { $, note, click } = mount(stand)
    await vi.waitFor(() => expect($('.pino-sheet-ink > svg')).not.toBeNull())
    expect(note()).toBe('')
    click(middle)
    expect(stand.set).toHaveBeenLastCalledWith(['main/U2'])
  })

  test.each<[string, Partial<Record<string, string | null>>, string]>([
    ['no schematic.svg', { 'schematic.svg': null }, 'Build #1 has no schematic.svg.'],
    ['one that is no drawing', { 'schematic.svg': '<svg><g>' }, 'schematic.svg of build #1 could not be drawn: The file is not an SVG drawing.']
  ])('says in words that a build has %s', async (_what, over, said) => {
    const stand = standIn()
    stand.put(1, over)
    const { words, $ } = mount(stand)
    await vi.waitFor(() => expect(words()).toContain(said))
    expect($('.pino-sheet-ink > svg')).toBeNull()
  })

  test('says there is no good build to draw, as after one that failed, and draws the first that comes', async () => {
    const stand = standIn()
    stand.buildIs(null)
    const { words, $ } = mount(stand)
    expect(words()).toContain('There is no good build to draw yet.')
    stand.put(1)
    stand.buildIs(1)
    await vi.waitFor(() => expect($('.pino-sheet-ink > svg')).not.toBeNull())
    stand.buildIs(null)
    expect($('.pino-sheet-ink > svg')).toBeNull()
    expect(words()).toContain('There is no good build to draw yet.')
  })
})

describe('a build that changes under the view', () => {
  const marked = (name: string): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 297"><rect id="${name}" width="1" height="1"/></svg>`

  test('a file that comes late is not drawn over the newer one', async () => {
    const stand = standIn()
    stand.put(1, { 'schematic.svg': marked('old') })
    stand.put(2, { 'schematic.svg': marked('new') })
    const late = stand.hold(1, 'schematic.svg')
    const { el } = mount(stand)
    stand.buildIs(2)
    await vi.waitFor(() => expect(el.querySelector('rect[id$="-new"]')).not.toBeNull())
    late()
    await new Promise((done) => setTimeout(done, 10))
    expect(el.querySelector('rect[id$="-old"]')).toBeNull()
    expect(el.querySelector('rect[id$="-new"]')).not.toBeNull()
  })

  test("nor are an older build's findings, which come late too", async () => {
    const stand = standIn()
    let late = (): void => {}
    vi.mocked(stand.host.builds.problems).mockImplementation(async (_p, _i, number) => {
      if (number === 1) await new Promise<void>((done) => (late = done))
      return [{ message: `of ${number}`, at: { view: 'main/schematic', data: middle } }]
    })
    stand.put(2)
    const { el } = await drawn(stand)
    stand.buildIs(2)
    await vi.waitFor(() => expect(el.querySelector('.pino-pin')?.getAttribute('aria-label')).toBe('Problem 1, an error: of 2'))
    late()
    await new Promise((done) => setTimeout(done, 10))
    expect(el.querySelector('.pino-pin')!.getAttribute('aria-label')).toBe('Problem 1, an error: of 2')
  })

  test('nothing is drawn into a view that was unmounted, which listens to nothing any more', async () => {
    const stand = standIn()
    stand.put(1)
    const late = stand.hold(1, 'schematic.svg')
    const { el, unmount } = mount(stand)
    unmount()
    late()
    await new Promise((done) => setTimeout(done, 10))
    expect(el.childNodes.length).toBe(0)
    for (const listeners of Object.values(stand.heard)) expect(listeners.size).toBe(0)
  })
})

describe('selecting', () => {
  test('a click takes a part, a pin or a net into the selection, and bare paper lets it go', async () => {
    const { stand, click, $ } = await drawn()
    click(middle)
    expect(stand.set).toHaveBeenLastCalledWith(['main/U2'])
    expect($('.pino-sheet-selected')!.getAttribute('data-rest')).toBe('U2')
    click({ x: vin.x + 0.2, y: vin.y })
    expect(stand.set).toHaveBeenLastCalledWith(['main/U2.1'])
    const gnd = sheet.power.find((p) => p.net === 'GND' && sheet.symbols.every((s) => s.pins.every((q) => Math.hypot(q.x - p.x, q.y - p.y) > 2)))!
    click(gnd)
    expect(stand.set).toHaveBeenLastCalledWith(['main/net:GND'])
    expect($('.pino-sheet-selected')!.querySelectorAll('line').length).toBe(sheet.wires.filter((w) => w.net === 'GND').length)
    click(BARE)
    expect(stand.set).toHaveBeenLastCalledWith([])
    expect($('.pino-sheet-selected')).toBeNull()
  })

  test("bare paper leaves another item's selection be", async () => {
    const { stand, click } = await drawn()
    stand.select(['other/U2'], 'scene')
    click(BARE)
    expect(stand.set).not.toHaveBeenCalled()
  })

  test('the thing under the pointer is named, and lit', async () => {
    const { pointer, screen, $, stage } = await drawn()
    pointer('pointermove', screen(middle))
    await vi.waitFor(() => expect($('.pino-sheet-tag')!.textContent).toContain('U2 AP2112K-3.3'))
    expect($('.pino-sheet-tag')!.textContent).toContain('SOT-23-5 · LCSC C51118')
    expect($('.pino-sheet-hover')!.getAttribute('data-rest')).toBe('U2')
    stage().dispatchEvent(new MouseEvent('pointerleave'))
    expect($('.pino-sheet-hover')).toBeNull()
    expect(($('.pino-sheet-tag') as HTMLElement).hidden).toBe(true)
  })

  test('a selection made elsewhere is lit, and its click is not a framing: the sheet stays', async () => {
    const { stand, $, click, viewBox } = await drawn()
    const was = viewBox()
    click(middle)
    expect(viewBox()).toEqual(was)
    stand.select(['main/J1'], 'scene')
    expect($('.pino-sheet-selected')!.getAttribute('data-rest')).toBe('J1')
    expect(viewBox()).toEqual(was)
  })

  test("what Claude shows is framed and marked as Claude's; what the person shows from a panel is framed", async () => {
    const { stand, $, viewBox, sees } = await drawn()
    const was = viewBox()
    stand.select(['main/U2'], 'agent')
    expect($('.pino-sheet-selected')!.getAttribute('data-by')).toBe('agent')
    expect(viewBox()[2]).toBeLessThan(was[2]!)
    expect(sees(middle)).toBe(true)
    stand.select(['main/J1'], 'person')
    expect($('.pino-sheet-selected')!.hasAttribute('data-by')).toBe(false)
    const j1 = sheet.symbols.find((s) => s.ref === 'J1')!
    expect(sees({ x: j1.x0, y: j1.y0 }) && sees({ x: j1.x1, y: j1.y1 })).toBe(true)
  })

  test('a ref shown before the drawing came is framed when it does', async () => {
    const stand = standIn()
    stand.select(['main/U2'], 'agent')
    const { $, sees, viewBox } = await drawn(stand)
    await vi.waitFor(() => expect($('.pino-sheet-selected')).not.toBeNull())
    expect(sees(middle)).toBe(true)
    expect(viewBox()[2]).toBeLessThan(120)
  })

  test.each<[string, string]>([
    ['main/R99', 'R99 is not on the schematic.'],
    ['main/U2.99', 'U2.99 is not on the schematic.'],
    ['main/net:NOPE', 'net NOPE is not on the schematic.'],
    ['main/track:abc', 'track:abc is not on the schematic.']
  ])('a shown ref the sheet lacks is said in words, and nothing is thrown: %s', async (ref, said) => {
    const { stand, note, viewBox, $ } = await drawn()
    const was = viewBox()
    stand.select([ref], 'agent')
    expect(note()).toBe(said)
    expect(viewBox()).toEqual(was)
    expect($('.pino-sheet-selected')).toBeNull()
    stand.select(['main/U2'], 'agent')
    expect(note()).toBe('')
  })

  test('the whole board and the item itself are no thing of the sheet, and nothing is said of them', async () => {
    const { stand, note } = await drawn()
    for (const ref of ['main', 'main/board', 'other/R99']) {
      stand.select([ref], 'agent')
      expect(note()).toBe('')
    }
  })
})

describe("the build's findings", () => {
  const stand3 = () => {
    const stand = standIn()
    stand.problems.set(1, [
      { message: 'on the board', at: { view: 'main/board', data: middle } },
      { message: 'open pin', severity: 'warning', at: { view: 'main/schematic', data: vin } },
      { message: 'no driver', severity: 'error', at: { view: 'main/schematic', data: { x: vin.x + 0.5, y: vin.y } } },
      { message: 'far off', severity: 'info', at: { view: 'main/schematic', data: { x: 20, y: 20 } } }
    ])
    return stand
  }

  test("are pins with the host's numbers, gathered where they would cover one another", async () => {
    const { el, screen } = await drawn(stand3())
    await vi.waitFor(() => expect(el.querySelectorAll('.pino-pin')).toHaveLength(2))
    const [many, one] = [...el.querySelectorAll<HTMLElement>('.pino-pin')]
    expect([many!.textContent, many!.dataset.severity, many!.dataset.many]).toEqual(['2', 'error', 'true'])
    expect(many!.getAttribute('aria-label')).toBe('2 problems here, the first number 2: open pin')
    expect([one!.textContent, one!.dataset.severity, one!.getAttribute('aria-label')]).toEqual(['4', 'info', 'Problem 4, a note: far off'])
    const at = screen({ x: 20, y: 20 })
    expect(one!.style.transform).toBe(`translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`)
  })

  test('say their words when they are pointed at or have the keys', async () => {
    const { el, $ } = await drawn(stand3())
    await vi.waitFor(() => expect(el.querySelector('.pino-pin')).not.toBeNull())
    const pin = el.querySelector<HTMLElement>('.pino-pin')!
    pin.dispatchEvent(new MouseEvent('pointerenter'))
    expect($('.pino-pin-words')!.textContent).toContain('2. open pin')
    expect($('.pino-pin-words')!.textContent).toContain('3. no driver')
    pin.dispatchEvent(new MouseEvent('pointerleave'))
    expect(($('.pino-pin-words') as HTMLElement).hidden).toBe(true)
    pin.dispatchEvent(new FocusEvent('focus'))
    expect($('.pino-pin-words')!.textContent).toContain('no driver')
  })

  test('a pin pressed marks its place and selects the part its problem names, if the sheet has it', async () => {
    const stand = standIn()
    stand.problems.set(1, [
      { message: 'on U2', ref: 'main/U2', at: { view: 'main/schematic', data: { x: 20, y: 20 } } },
      { message: 'of the copper', ref: 'main/track:abc', at: { view: 'main/schematic', data: { x: 200, y: 150 } } }
    ])
    const { el, $, viewBox } = await drawn(stand)
    await vi.waitFor(() => expect(el.querySelectorAll('.pino-pin')).toHaveLength(2))
    const was = viewBox()
    const [first, second] = [...el.querySelectorAll<HTMLElement>('.pino-pin')]
    first!.click()
    expect(stand.set).toHaveBeenLastCalledWith(['main/U2'])
    expect($('.pino-sheet-place')!.getAttribute('cx')).toBe('20')
    second!.click()
    expect(stand.set).toHaveBeenCalledTimes(1)
    expect($('.pino-sheet-place')!.getAttribute('cx')).toBe('200')
    expect(viewBox()).toEqual(was)
  })

  test('that cannot be asked for are said to be missing, and the drawing stays', async () => {
    const stand = standIn()
    vi.mocked(stand.host.builds.problems).mockRejectedValue(new Error('main has no build #1.'))
    const { note, $ } = await drawn(stand)
    await vi.waitFor(() => expect(note()).toBe("The build's findings are not shown: main has no build #1."))
    expect($('.pino-sheet-ink > svg')).not.toBeNull()
  })

  test('the place of one that is shown is framed and marked in yellow, until the person clicks', async () => {
    const { stand, el, $, sees, viewBox, click } = await drawn(stand3())
    await vi.waitFor(() => expect(el.querySelectorAll('.pino-pin')).toHaveLength(2))
    const was = viewBox()
    stand.show({ x: 20, y: 20 })
    expect(sees({ x: 20, y: 20 })).toBe(true)
    expect(viewBox()[2]).toBeLessThan(was[2]!)
    expect([$('.pino-sheet-place')!.getAttribute('cx'), $('.pino-sheet-place')!.getAttribute('cy')]).toEqual(['20', '20'])
    click(BARE)
    expect($('.pino-sheet-place')).toBeNull()
  })

  test('a place shown before the drawing came is framed when it does', async () => {
    const stand = stand3()
    stand.show({ x: 20, y: 20 })
    const { $, viewBox } = await drawn(stand)
    await vi.waitFor(() => expect($('.pino-sheet-place')).not.toBeNull())
    expect(viewBox()[2]).toBeLessThan(120)
  })

  test.each([null, 'x', { x: 'a', y: 1 }, { line: 3 }])('a place that is none is said in words: %j', async (data) => {
    const { stand, note, $ } = await drawn()
    stand.show(data)
    expect(note()).toBe('That place is not on the schematic.')
    expect($('.pino-sheet-place')).toBeNull()
  })
})

describe('marks', () => {
  const mark = (id: string, data: unknown, over: Partial<Mark> = {}): Mark => ({
    id, item: 'main', kind: 'pin', note: `note ${id}`, status: 'draft', by: 'person', madeAt: '', anchor: { in: 'view', view: 'main/schematic', data }, ...over
  })

  test('with the Pin tool a click puts a mark on what is there, and selects nothing', async () => {
    const { stand, click, el, words } = await drawn()
    stand.useTool('pin')
    expect(words()).toContain('Click to put a pin · drag pans · scroll zooms')
    click(middle)
    expect(stand.add).toHaveBeenLastCalledWith({
      item: 'main',
      note: '',
      anchor: { in: 'view', view: 'main/schematic', data: { x: Math.round(middle.x * 1e4) / 1e4, y: Math.round(middle.y * 1e4) / 1e4, ref: 'main/U2' } }
    })
    click(BARE)
    expect(stand.add.mock.calls.at(-1)![0].anchor).toMatchObject({ data: { x: 1, y: 1 } })
    expect(stand.set).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(el.querySelectorAll('.pino-sheet-mark')).toHaveLength(2))
    stand.useTool('none')
    click(middle)
    expect(stand.add).toHaveBeenCalledTimes(2)
  })

  test('a mark that is refused is said in words', async () => {
    const { stand, click, note } = await drawn()
    stand.add.mockRejectedValue(new Error('This project has 500 open marks.'))
    stand.useTool('pin')
    click(middle)
    await vi.waitFor(() => expect(note()).toBe('This project has 500 open marks.'))
  })

  test('open marks of this view are drawn with their numbers, and one pressed selects what it is on', async () => {
    const { stand, el, screen } = await drawn()
    stand.marksAre([
      mark('1', { x: 0, y: 0, ref: 'main/U2' }),
      mark('2', { x: 20, y: 20 }, { by: 'agent', status: 'sent' }),
      mark('3', { x: 30, y: 30 }, { status: 'resolved' }),
      mark('4', { x: 30, y: 30 }, { anchor: { in: 'view', view: 'main/board', data: { x: 30, y: 30 } } })
    ])
    const chips = [...el.querySelectorAll<HTMLElement>('.pino-sheet-mark')]
    expect(chips.map((c) => [c.textContent, c.dataset.by, c.dataset.status])).toEqual([
      ['1', 'person', 'draft'],
      ['2', 'agent', 'sent']
    ])
    expect(chips[0]!.getAttribute('aria-label')).toBe('Mark 1: note 1')
    const at = screen({ x: u2.x1, y: u2.y0 })
    expect(chips[0]!.style.transform).toBe(`translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`)
    chips[0]!.click()
    expect(stand.set).toHaveBeenLastCalledWith(['main/U2'])
  })

  test('a burst of pan and zoom events moves the sheet once, in the next frame, with the same chips', async () => {
    const view = await drawn()
    view.stand.marksAre([mark('1', { x: middle.x, y: middle.y }), mark('2', { x: 20, y: 20 })])
    const chips = (): HTMLElement[] => [...view.el.querySelectorAll<HTMLElement>('.pino-sheet-mark')]
    const held = chips()
    const stood = held[0]!.style.transform
    const was = view.viewBox()

    const queued = new Map<number, FrameRequestCallback>()
    let handles = 0
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => (queued.set(++handles, fn), handles))
    vi.stubGlobal('cancelAnimationFrame', (handle: number) => void queued.delete(handle))
    const wheel = (): void => void view.stage().dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 10, clientY: 10, deltaY: -100 }))
    wheel()
    wheel()
    view.pointer('pointerdown', { x: 100, y: 100 })
    view.pointer('pointermove', { x: 160, y: 100 })
    view.pointer('pointermove', { x: 200, y: 100 })
    view.pointer('pointerup', { x: 200, y: 100 })
    expect(queued.size).toBe(1)
    expect(view.viewBox()).toEqual(was)

    for (const [handle, run] of [...queued]) {
      queued.delete(handle)
      run(0)
    }
    expect(view.viewBox()).not.toEqual(was)
    // Both zooms count, and the drag after them.
    expect(view.viewBox()[2]).toBeCloseTo(was[2]! * 1.0015 ** -200, 3)
    expect(chips()).toHaveLength(2)
    for (const [i, chip] of chips().entries()) expect(chip).toBe(held[i])
    const at = view.screen(middle)
    expect(held[0]!.style.transform).toBe(`translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`)
    expect(held[0]!.style.transform).not.toBe(stood)

    // One that waits goes with the view.
    wheel()
    expect(queued.size).toBe(1)
    view.unmount()
    unmounts = []
    expect(queued.size).toBe(0)
  })

  test("a chip stays the same button as its mark changes, and says and selects what the mark is now", async () => {
    const { stand, el } = await drawn()
    stand.marksAre([mark('1', { x: 0, y: 0, ref: 'main/U2' })])
    const first = el.querySelector<HTMLButtonElement>('.pino-sheet-mark')!
    stand.marksAre([mark('1', { x: 0, y: 0, ref: 'main/J1' }, { status: 'sent', note: 'moved' }), mark('2', { x: 20, y: 20 })])
    const chips = [...el.querySelectorAll<HTMLButtonElement>('.pino-sheet-mark')]
    expect(chips[0]).toBe(first)
    expect([first.dataset.status, first.title, first.getAttribute('aria-label')]).toEqual(['sent', 'moved', 'Mark 1: moved'])
    first.click()
    expect(stand.set).toHaveBeenLastCalledWith(['main/J1'])
    stand.marksAre([mark('2', { x: 20, y: 20 })])
    expect([...el.querySelectorAll('.pino-sheet-mark')]).toEqual([chips[1]])
  })

  test('a press on a pin neither pans nor clicks the sheet under it', async () => {
    const { stand, el, pointer, viewBox } = await drawn()
    stand.marksAre([mark('1', { x: middle.x, y: middle.y })])
    const chip = el.querySelector<HTMLElement>('.pino-sheet-mark')!
    const was = viewBox()
    pointer('pointerdown', { x: 100, y: 100 }, chip)
    pointer('pointermove', { x: 160, y: 100 }, chip)
    pointer('pointerup', { x: 160, y: 100 }, chip)
    expect(viewBox()).toEqual(was)
    expect(stand.set).not.toHaveBeenCalled()
  })
})
