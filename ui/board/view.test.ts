import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Mark } from '@molda/sdk'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { forgetBuildFiles } from '../files'
import { FakeElement } from '../testDom'
import { forgetViewState, viewKey, viewState } from '../viewState'
import { fit, toScreen } from '../viewport'
import type { Pt } from './geom'
import { readBoard } from './parse'
import { toKicad } from './refs'
import { browser, fakeApp, fakeContextOfView, gate, PROJECT, settle } from './testHost'
import { boardView, forgetBoardViews } from './view'

const tiny = readFileSync(resolve(__dirname, '../../test/fixtures/boards/tiny.kicad_pcb'), 'utf8')
const box = readBoard(tiny).box
const KEY = viewKey(PROJECT, 'ctl')

let page: ReturnType<typeof browser>
const unmounts: Array<() => void> = []
beforeEach(() => {
  page = browser()
  for (const [name, value] of Object.entries(page.globals)) vi.stubGlobal(name, value)
  for (const build of [1, 2]) {
    page.files.set(`build:ctl/${build}/filled/board.kicad_pcb`, tiny)
    page.files.set(`build:ctl/${build}/placement.json`, JSON.stringify({ edges: [['A', [0, 0], [1, 1], 'F']] }))
    page.files.set(`build:ctl/${build}/circuit.json`, JSON.stringify({ nets: [] }))
  }
})
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount()
  forgetBuildFiles()
  forgetViewState()
  forgetBoardViews()
  vi.unstubAllGlobals()
})

async function mounted(options: { app?: ReturnType<typeof fakeApp>; view?: ReturnType<typeof fakeContextOfView>; size?: [number, number] } = {}) {
  const app = options.app ?? fakeApp()
  const view = options.view ?? fakeContextOfView()
  const el = new FakeElement('div')
  const [w, h] = options.size ?? [800, 600]
  // The view's own root takes the size of the element it fills.
  const make = el.ownerDocument.createElement
  Object.assign(el, {
    ownerDocument: {
      createElement: (tag: string) => {
        const made = make(tag)
        made.clientWidth = w
        made.clientHeight = h
        Object.assign(made, { ownerDocument: el.ownerDocument })
        return made
      }
    }
  })
  const unmount = boardView(app.host).mount(el as unknown as HTMLElement, view.ctx)
  unmounts.push(unmount)
  await settle()

  const one = (className: string): FakeElement => el.of(className)[0]!
  const root = () => one('pino-board')
  const surface = () => one('pino-board-over')
  const transform = () => {
    const [scale, tx, ty] = root().dataset.view!.split(' ').map(Number) as [number, number, number]
    return { scale, tx, ty }
  }
  /** Where a point of the file stands on the screen now. */
  const screen = (p: Pt) => {
    const at = toScreen(transform(), p)
    return { clientX: at.x, clientY: at.y }
  }
  const click = async (p: Pt) => {
    surface().fire('pointerdown', screen(p))
    surface().fire('pointerup', screen(p))
    await settle()
  }
  const notes = () => one('pino-board-notes').shown()
  /** What was drawn over the board in the last frame. */
  const over = () => {
    const calls = surface().drawn
    return calls.slice(calls.map((c) => c.name).lastIndexOf('clearRect'))
  }
  const yellow = () => over().some((c) => (c.name === 'stroke' && c.strokeStyle === 'accent') || (c.name === 'fill' && c.fillStyle === 'accent'))
  const violet = () => over().some((c) => c.name === 'stroke' && c.strokeStyle === 'userMark')
  return { app, view, el, root, surface, one, transform, screen, click, notes, over, yellow, violet, unmount }
}

const R1_PAD = { x: 99.52, y: 100 }
const EMPTY = { x: 93, y: 97 }

test('draws the newest build, fitted as it opens, and tells the panels its layers', async () => {
  const { root, transform } = await mounted()
  expect(root().dataset).toMatchObject({ build: '1', source: 'filled', parts: '2' })
  const fitted = fit(box, 800, 600)
  expect(transform().scale).toBeCloseTo(fitted.scale, 3)
  expect(transform().tx).toBeCloseTo(fitted.tx, 1)
  expect(viewState.get(KEY).board).toEqual({ copper: ['F.Cu', 'B.Cu'], thickness: 1.6, copperUm: 35 })
})

test('fits once the element has a size, and keeps where the person left the board for the next time', async () => {
  const first = await mounted({ size: [0, 0] })
  expect(first.root().dataset.view).toBeUndefined()
  first.root().clientWidth = 800
  first.root().clientHeight = 600
  page.resize()
  await settle()
  expect(first.transform().scale).toBeCloseTo(fit(box, 800, 600).scale, 3)
  first.root().fire('wheel', { deltaY: -400, ...first.screen(R1_PAD) })
  await settle()
  const left = first.transform()
  first.unmount()
  expect((await mounted()).transform()).toEqual(left)
})

test('the wheel zooms with what is under the pointer held where it is', async () => {
  const { root, transform, screen } = await mounted()
  const before = screen(R1_PAD)
  const scale = transform().scale
  root().fire('wheel', { deltaY: -400, ...before })
  await settle()
  expect(transform().scale).toBeGreaterThan(scale * 1.5)
  expect(screen(R1_PAD).clientX).toBeCloseTo(before.clientX, 0)
  expect(screen(R1_PAD).clientY).toBeCloseTo(before.clientY, 0)
})

test('a drag pans with no tool, and with the Pin tool only the middle button does; a drag selects nothing', async () => {
  const board = await mounted()
  const drag = async (button: number) => {
    const from = board.transform().tx
    board.surface().fire('pointerdown', { button, clientX: 100, clientY: 100 })
    board.surface().fire('pointermove', { button, clientX: 160, clientY: 100 })
    board.surface().fire('pointerup', { button, clientX: 160, clientY: 100 })
    await settle()
    return board.transform().tx - from
  }
  expect(await drag(0)).toBeCloseTo(60, 1)
  expect(await drag(1)).toBeCloseTo(60, 1)
  board.view.holdTool('pin')
  expect(await drag(0)).toBeCloseTo(0, 1)
  expect(await drag(1)).toBeCloseTo(60, 1)
  expect(board.app.selected).toEqual([])
  expect(board.app.added).toEqual([])
})

test('a click selects the pad, the same place again what is under it, and a click on nothing clears', async () => {
  const { app, click, violet, yellow } = await mounted()
  await click(R1_PAD)
  await click(R1_PAD)
  await click(R1_PAD)
  expect(app.selected).toEqual([['ctl/R1.1'], ['ctl/net:A'], ['ctl/R1']])
  expect(violet()).toBe(true)
  expect(yellow()).toBe(false)
  await click(EMPTY)
  expect(app.selected.at(-1)).toEqual([])
  expect(violet()).toBe(false)
})

test('names the thing under the pointer, and nothing over the bare board', async () => {
  const { surface, screen, one } = await mounted()
  const tip = () => one('pino-board-tip')
  surface().fire('pointermove', screen(R1_PAD))
  expect([tip().hidden, tip().textContent]).toEqual([false, 'R1.1 · net A'])
  surface().fire('pointermove', screen(EMPTY))
  expect(tip().hidden).toBe(true)
  surface().fire('pointermove', screen(R1_PAD))
  surface().fire('pointerleave')
  expect(tip().hidden).toBe(true)
})

test('with the Pin tool a click adds a mark where it was, with the layer and what is there', async () => {
  const board = await mounted()
  board.view.holdTool('pin')
  expect(board.root().dataset.tool).toBe('pin')
  await board.click(R1_PAD)
  await board.click(EMPTY)
  expect(board.app.selected).toEqual([])
  expect(board.app.added).toEqual([
    { item: 'ctl', note: '', anchor: { in: 'view', view: 'ctl/board', data: { x: -0.48, y: 0, layer: 'F.Cu', ref: 'ctl/R1.1' } } },
    { item: 'ctl', note: '', anchor: { in: 'view', view: 'ctl/board', data: { x: -7, y: 3, layer: 'F.Cu' } } }
  ])
})

test('says in words why a mark was refused', async () => {
  const board = await mounted()
  board.app.state.refuseMark = 'A project holds at most 500 open marks.'
  board.view.holdTool('pin')
  await board.click(R1_PAD)
  expect(board.notes()).toContain('A project holds at most 500 open marks.')
})

test('draws the open marks of this view where they were put', async () => {
  const app = fakeApp()
  const mark = (id: string, status: Mark['status']): Mark => ({
    id, item: 'ctl', kind: 'pin', note: 'here', status, by: 'person', madeAt: '2026-11-29T10:00:00.000Z',
    anchor: { in: 'view', view: 'ctl/board', data: { x: -0.48, y: 0 } }
  })
  const { el, screen } = await mounted({ app })
  app.setMarks([mark('m1', 'draft'), mark('m2', 'resolved')])
  await settle()
  const chips = el.of('pino-mark')
  expect(chips.map((c) => c.textContent)).toEqual(['m1'])
  const at = screen(R1_PAD)
  expect(chips[0]!.style.transform).toBe(`translate(${Math.round(at.clientX)}px, ${Math.round(at.clientY)}px)`)
})

test("pins the build's problems that have a place on the board, numbered as the host numbers them and gathered", async () => {
  const app = fakeApp()
  const at = (x: number, y: number, view = 'ctl/board') => ({ at: { view, data: { x, y } } })
  app.problems.set(1, [
    { message: 'no place' },
    { message: 'one', ...at(-5, 0) },
    { message: 'two, next to one', severity: 'warning', ...at(-5.01, 0) },
    { message: 'on the sheet', ...at(0, 0, 'ctl/schematic') },
    { message: 'far', severity: 'info', ...at(8, 3) }
  ])
  const { el } = await mounted({ app })
  expect(el.of('pino-pin').map((p) => [p.textContent, p.dataset.severity])).toEqual([
    ['2', 'error'],
    ['5', 'info']
  ])
})

test('a click on a pin marks its place in yellow and selects what the problem names', async () => {
  const app = fakeApp()
  app.problems.set(1, [{ message: 'one', ref: 'ctl/R1', at: { view: 'ctl/board', data: { x: -0.48, y: 0 } } }])
  const { el, yellow } = await mounted({ app })
  el.of('pino-pin')[0]!.fire('click')
  await settle()
  expect(app.selected).toEqual([['ctl/R1']])
  expect(yellow()).toBe(true)
})

test('what Claude shows is framed and marked in yellow; what a view of pino selects stays where it is, in violet', async () => {
  const board = await mounted()
  const opened = board.transform()
  board.app.select('view:pino', 'ctl/U1')
  await settle()
  expect(board.transform()).toEqual(opened)
  expect([board.violet(), board.yellow()]).toEqual([true, false])
  board.app.select('agent', 'ctl/U1')
  await settle()
  expect(board.transform().scale).toBeGreaterThan(opened.scale * 1.5)
  const centre = board.screen({ x: 105, y: 100 })
  expect(centre.clientX).toBeCloseTo(400, -1)
  expect(centre.clientY).toBeCloseTo(300, -1)
  expect(board.yellow()).toBe(true)
})

test('what was shown before the view was mounted is framed as the board arrives', async () => {
  const app = fakeApp()
  app.select('agent', 'ctl/U1')
  const board = await mounted({ app })
  expect(board.transform().scale).toBeGreaterThan(fit(box, 800, 600).scale * 1.5)
  expect(board.yellow()).toBe(true)
})

test('a shown ref that is not on the board gives words, not a throw', async () => {
  const board = await mounted()
  const opened = board.transform()
  for (const [ref, words] of [
    ['ctl/U9', 'U9 is not on this board.'],
    ['ctl/U1.9', 'U1.9 is not on this board.'],
    ['ctl/net:VBUS', 'Net VBUS has no copper on this board.'],
    ['ctl/track:abc', 'ctl/track:abc is nothing the board view draws.']
  ] as const) {
    board.app.select('agent', ref)
    await settle()
    expect(board.notes()).toContain(words)
    expect(board.transform()).toEqual(opened)
  }
  board.app.select('agent', 'ctl/U1')
  await settle()
  expect(board.notes()).toBe('')
})

test("another item's refs are none of this board's: no words and nothing marked", async () => {
  const board = await mounted()
  board.app.select('agent', 'psu/U9')
  await settle()
  expect(board.notes()).toBe('')
  expect(board.yellow()).toBe(false)
})

test("a problem's place that is shown is framed, ringed in yellow, with its layer looked at", async () => {
  const board = await mounted()
  const opened = board.transform()
  board.view.show({ x: 4.0625, y: 0.95, layer: 'B.Cu' })
  await settle()
  expect(board.transform().scale).toBeGreaterThan(opened.scale * 1.5)
  const at = board.screen(toKicad({ x: 4.0625, y: 0.95 }))
  expect(at.clientX).toBeCloseTo(400, 0)
  expect(at.clientY).toBeCloseTo(300, 0)
  expect(board.yellow()).toBe(true)
  expect(viewState.get(KEY).look.active).toBe('B.Cu')
  // The person's next click lets it go.
  await board.click(EMPTY)
  expect(board.yellow()).toBe(false)
})

// The place was a problem's of the build on show: on another build's board there may be nothing there.
test('the ring of a place shown goes when another build is drawn, one that has no board between them too', async () => {
  for (const between of [[], [9]]) {
    const board = await mounted()
    board.view.show({ x: 4.0625, y: 0.95 })
    await settle()
    expect(board.yellow()).toBe(true)
    for (const number of [...between, 2]) {
      board.view.buildIs(number)
      await settle()
    }
    expect(board.root().dataset.build).toBe('2')
    expect(board.yellow()).toBe(false)
    board.unmount()
  }
})

test('a place shown while there is no build yet is ringed on the first board there is', async () => {
  const board = await mounted({ view: fakeContextOfView(null) })
  board.view.show({ x: 4.0625, y: 0.95 })
  board.view.buildIs(1)
  await settle()
  expect(board.yellow()).toBe(true)
})

test('a place that is none is passed over', async () => {
  const board = await mounted()
  const opened = board.transform()
  for (const data of [null, 'x', { x: 'one', y: 2 }]) board.view.show(data)
  await settle()
  expect(board.transform()).toEqual(opened)
})

test('draws again by the look as it is changed, and as the theme changes', async () => {
  const board = await mounted()
  const copper = board.one('pino-board-copper')
  const frames = () => copper.drawn.filter((c) => c.name === 'clearRect').length
  const before = frames()
  viewState.set(KEY, { active: 'B.Cu', ratsnest: false })
  await settle()
  expect(frames()).toBe(before + 1)
  for (const heard of page.themes) heard()
  await settle()
  expect(frames()).toBe(before + 2)
})

test('selecting draws over the board and leaves the board itself as it was drawn', async () => {
  const board = await mounted()
  const copper = board.one('pino-board-copper')
  const before = copper.drawn.length
  await board.click(R1_PAD)
  expect(copper.drawn.length).toBe(before)
})

test('says why there is nothing to draw', async () => {
  const none = await mounted({ view: fakeContextOfView(null) })
  expect(none.notes()).toBe('Nothing to draw yet: this board has no good build.')
  none.view.buildIs(9)
  await settle()
  expect(none.notes()).toBe('Build #9 has no board.kicad_pcb.')
})

test('the lines of the drawing are at its foot: the fallback of a missing filled board among them', async () => {
  page.files.delete('build:ctl/1/filled/board.kicad_pcb')
  page.files.set('build:ctl/1/board.kicad_pcb', tiny)
  const board = await mounted()
  expect(board.root().dataset.source).toBe('placed')
  expect(board.notes()).toContain('Build #1 has no filled board')
})

test('a late file for an older build is not drawn over the newer one', async () => {
  const held = gate()
  page.holds.set('build:ctl/1/filled/board.kicad_pcb', held.held)
  page.files.delete('build:ctl/1/placement.json')
  const board = await mounted()
  board.view.buildIs(2)
  await settle()
  expect(board.root().dataset.build).toBe('2')
  held.open()
  await settle()
  expect(board.root().dataset.build).toBe('2')
  expect(board.notes()).toBe('')
})

test('a newer build is drawn in the place the person left the board', async () => {
  const board = await mounted()
  board.root().fire('wheel', { deltaY: -300, clientX: 10, clientY: 10 })
  await settle()
  const left = board.transform()
  board.view.buildIs(2)
  await settle()
  expect(board.root().dataset.build).toBe('2')
  expect(board.transform()).toEqual(left)
})

/** A board the person has zoomed into, and the button that fits it again. */
async function zoomed() {
  const board = await mounted()
  const button = () => board.one('pino-board-fit')
  board.root().fire('wheel', { deltaY: -600, clientX: 10, clientY: 10 })
  await settle()
  const fitted = fit(box, 800, 600)
  const isFitted = () => Math.abs(board.transform().scale - fitted.scale) < 1e-3 && Math.abs(board.transform().tx - fitted.tx) < 0.1
  expect(isFitted()).toBe(false)
  return { ...board, button, isFitted }
}

test('the Fit button fits the board again, and the next open is fitted too', async () => {
  const board = await zoomed()
  expect([board.button().textContent, board.button().hidden, board.button().attributes['aria-keyshortcuts']]).toEqual(['Fit', false, 'F'])
  expect(board.button().className.split(' ')).toContain('molda-button')
  board.button().fire('click')
  await settle()
  expect(board.isFitted()).toBe(true)
  board.unmount()
  const again = await mounted({ size: [400, 300] })
  expect(again.transform().scale).toBeCloseTo(fit(box, 400, 300).scale, 3)
})

test('the F key fits the board, as the button does', async () => {
  for (const key of ['f', 'F']) {
    const board = await zoomed()
    expect(page.press(key)).toBe(true)
    await settle()
    expect(board.isFitted()).toBe(true)
    board.unmount()
    forgetBoardViews()
  }
})

test('F is left alone in a field, with a modifier, when another took it, and when it is another key', async () => {
  const board = await zoomed()
  const left = board.transform()
  for (const target of [{ tagName: 'INPUT' }, { tagName: 'TEXTAREA' }, { tagName: 'SELECT' }, { tagName: 'DIV', isContentEditable: true }]) {
    expect(page.press('f', { target })).toBe(false)
  }
  for (const more of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { defaultPrevented: true }]) expect(page.press('f', more)).toBe(false)
  expect(page.press('g')).toBe(false)
  await settle()
  expect(board.transform()).toEqual(left)
})

const pose = { x: 0, y: 0, rot: 0, back: false }
const moved = (...parts: string[]) => ({ moved: parts.map((part) => ({ part, ref: `ctl/${part}`, from: pose, to: pose })), nets: [], truncated: false })
const side = (data: unknown, which: 'from' | 'to' = 'to') =>
  fakeContextOfView(which === 'to' ? 2 : 1, { side: which, other: which === 'to' ? 1 : 2, data })

/** The dashed ink edges drawn over the board in the last frame: what Compare marks with. */
const dashedInk = (board: Awaited<ReturnType<typeof mounted>>): number => {
  let dashed = false
  let found = 0
  for (const call of board.over()) {
    if (call.name === 'setLineDash') dashed = (call.args[0] as number[]).length > 0
    if (call.name === 'stroke' && dashed && call.strokeStyle === 'ink') found++
  }
  return found
}

test('in Compare, each side marks the parts the diff says moved, and names them', async () => {
  for (const which of ['from', 'to'] as const) {
    const board = await mounted({ view: side(moved('R1'), which) })
    expect(board.root().dataset.moved).toBe('R1')
    expect(dashedInk(board)).toBe(1)
    expect(board.notes()).toContain('Marked as moved between #1 and #2: R1.')
  }
})

test('in Compare, a moved part this side’s board lacks is left out of the marks and said', async () => {
  const board = await mounted({ view: side(moved('R1', 'Z9')) })
  expect(board.root().dataset.moved).toBe('R1')
  expect(board.notes()).toContain('Z9 is not on this board.')
})

test('in Compare with nothing moved nothing is marked, and the view says so', async () => {
  const board = await mounted({ view: side(moved()) })
  expect(board.root().dataset.moved).toBe('')
  expect(dashedInk(board)).toBe(0)
  expect(board.notes()).toContain('No part moved between #1 and #2.')
})

test('in Compare with no data of the diff, the board is drawn and the view says what is not known', async () => {
  for (const data of [null, { moved: 'R1' }]) {
    const board = await mounted({ view: side(data) })
    expect(board.root().dataset.build).toBe('2')
    expect(dashedInk(board)).toBe(0)
    expect(board.notes()).toContain('Which parts moved between #1 and #2 is not known.')
  }
})

test('in Compare, a list the engine cut says so', async () => {
  const board = await mounted({ view: side({ ...moved('R1'), truncated: true }) })
  expect(board.notes()).toContain('The list of changes was cut, so more may have moved.')
})

test('outside Compare nothing is marked as moved', async () => {
  const board = await mounted()
  expect(board.root().dataset.moved).toBeUndefined()
  expect(dashedInk(board)).toBe(0)
  expect(board.notes()).not.toContain('moved')
})

test('a side of Compare neither takes the place the person left the board at, nor leaves one', async () => {
  const first = await mounted()
  first.root().fire('wheel', { deltaY: -400, ...first.screen(R1_PAD) })
  await settle()
  const left = first.transform()
  first.unmount()
  const compared = await mounted({ view: side(moved('R1')) })
  expect(compared.transform().scale).toBeCloseTo(fit(box, 800, 600).scale, 3)
  compared.root().fire('wheel', { deltaY: 900, ...compared.screen(R1_PAD) })
  await settle()
  compared.one('pino-board-fit').fire('click')
  await settle()
  compared.unmount()
  expect((await mounted()).transform()).toEqual(left)
})

// The Layers panel lists the layers of the board the view of the item drew. Two sides of Compare draw two builds.
test('a side of Compare tells the panels nothing of the board it draws', async () => {
  await mounted({ view: side(moved('R1'), 'from') })
  expect(viewState.get(KEY).board).toBeNull()
  const six = { copper: ['F.Cu', 'In1.Cu', 'B.Cu'], thickness: 1, copperUm: 18 }
  viewState.setBoard(KEY, six)
  const newer = await mounted({ view: side(moved('R1')) })
  expect(newer.root().dataset.build).toBe('2')
  expect(viewState.get(KEY).board).toEqual(six)
})

test('there is no Fit while there is no board', async () => {
  const board = await mounted({ view: fakeContextOfView(null) })
  expect(board.one('pino-board-fit').hidden).toBe(true)
  expect(page.press('f')).toBe(false)
})

// `look` mounts a view off the screen, at the picture's size, when the person does not have it on.
test('a view the person never moved leaves no place behind: the next open fits its own size', async () => {
  const first = await mounted({ size: [1280, 800] })
  first.unmount()
  const second = await mounted()
  expect(second.transform().scale).toBeCloseTo(fit(box, 800, 600).scale, 3)
})

test('F does nothing to a view that is off the screen to be pictured', async () => {
  const board = await mounted()
  board.el.setAttribute('inert', '')
  expect(page.press('f')).toBe(false)
})

test('unmounting stops all it listens to and empties its element', async () => {
  const board = await mounted()
  expect(board.app.listeners() + board.view.listeners()).toBeGreaterThan(3)
  board.unmount()
  unmounts.length = 0
  expect([board.app.listeners(), board.view.listeners(), page.observers.size, page.themes.size, page.keys.size]).toEqual([0, 0, 0, 0, 0])
  expect(board.el.children).toEqual([])
  viewState.set(KEY, { silk: false })
  await settle()
})
