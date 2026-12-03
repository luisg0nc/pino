import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { forgetBuildFiles } from '../files'
import { loadDrawing, type Loaded } from './load'
import { browser, fakeApp, fakeContextOfView, gate } from './testHost'

const fixture = (path: string): string => readFileSync(resolve(__dirname, '../../test/fixtures', path), 'utf8')
const tiny = fixture('boards/tiny.kicad_pcb')
const placement = JSON.stringify({ edges: [['A', [0, 0], [1, 1], 'F'], ['GND', [2, 2], [3, 3], 'F'], ['bad', [1], 'x']] })
const circuit = JSON.stringify({ nets: [{ name: 'A', kind: 'signal' }, { name: 'GND', kind: 'gnd' }, { name: 5 }] })

let page: ReturnType<typeof browser>
beforeEach(() => {
  page = browser()
  for (const [name, value] of Object.entries(page.globals)) vi.stubGlobal(name, value)
})
afterEach(() => {
  forgetBuildFiles()
  vi.unstubAllGlobals()
})

const whole = (build = 1) => {
  page.files.set(`build:ctl/${build}/filled/board.kicad_pcb`, tiny)
  page.files.set(`build:ctl/${build}/board.kicad_pcb`, tiny)
  page.files.set(`build:ctl/${build}/placement.json`, placement)
  page.files.set(`build:ctl/${build}/circuit.json`, circuit)
}

const drawingOf = (loaded: Loaded) => {
  if (loaded.state !== 'ok') throw new Error(`not drawn: ${JSON.stringify(loaded)}`)
  return loaded.drawing
}

const load = (app = fakeApp(), view = fakeContextOfView()) => loadDrawing(app.host, view.ctx)

test("draws the build's filled board, with the ratsnest of its placement in the file's frame and the circuit's nets", async () => {
  whole()
  const drawing = drawingOf(await load())
  expect(drawing).toMatchObject({ build: 1, source: 'filled', said: [] })
  expect(drawing.board.footprints.map((f) => f.ref)).toEqual(['R1', 'U1'])
  expect(drawing.rats).toEqual([
    [{ x: 100, y: 100 }, { x: 101, y: 99 }, 'A'],
    [{ x: 102, y: 98 }, { x: 103, y: 97 }, 'GND']
  ])
  expect(drawing.nets).toEqual([{ name: 'A', kind: 'signal' }, { name: 'GND', kind: 'gnd' }])
  expect(page.asked).not.toContain('build:ctl/1/board.kicad_pcb')
})

test('with no filled board it draws the board as placed, and says so', async () => {
  whole()
  page.files.delete('build:ctl/1/filled/board.kicad_pcb')
  const drawing = drawingOf(await load())
  expect(drawing.source).toBe('placed')
  expect(drawing.said).toEqual(['Build #1 has no filled board, so this is the board as placed, without its pours.'])
})

test('of a build of no board yet it says that nothing is built, not that a file is missing', async () => {
  page.files.set('build:ctl/1/result.json', JSON.stringify({ verdict: 'ok', empty: true }))
  expect(await load()).toEqual({ state: 'missing', build: 1, why: 'Nothing built yet.' })
})

test('with no board at all it says what is missing', async () => {
  expect(await load()).toEqual({ state: 'missing', build: 1, why: 'Build #1 has no board.kicad_pcb.' })
})

test('with no build there is nothing to load', async () => {
  expect(await load(fakeApp(), fakeContextOfView(null))).toEqual({ state: 'none' })
})

test('a file that is no board says why it cannot be drawn', async () => {
  page.files.set('build:ctl/1/filled/board.kicad_pcb', 'junk')
  expect(await load()).toMatchObject({ state: 'missing', build: 1, why: expect.stringContaining('This is not a board file that can be read') })
})

test('draws what it can without a placement or a circuit, and says what is not drawn', async () => {
  page.files.set('build:ctl/1/filled/board.kicad_pcb', tiny)
  const drawing = drawingOf(await load())
  expect(drawing.rats).toEqual([])
  expect(drawing.nets).toEqual([])
  expect(drawing.said).toEqual(['Build #1 has no placement.json. No ratsnest is drawn.', 'Build #1 has no circuit.json. The nets have no colours of their own.'])
})

const kept = ['routes', 'ctl', 'abc']
const routedFiles = (open: string[] = []) => {
  page.files.set('store:routes/ctl/abc/filled/board.kicad_pcb', tiny.replace('(net "A")\n\t\t(uuid "00000000-0000-4000-8000-000000000019")', '(net "A")\n\t\t(uuid "routed")'))
  page.files.set('store:routes/ctl/abc/route.json', JSON.stringify({ findings: open.map((net) => ({ code: 'net_unrouted', nets: [net] })).concat([{ code: 'other', nets: ['A'] }]) }))
}

test("a build with a route's copper draws the routed board and says which route, with the ratsnest of what it left open", async () => {
  whole()
  routedFiles(['GND'])
  const app = fakeApp()
  app.routes.set(1, { number: 3, folder: kept })
  const drawing = drawingOf(await load(app))
  expect(drawing.source).toBe('route')
  expect(drawing.said).toEqual(['Showing the copper of route r3.'])
  expect(drawing.board.tracks.map((t) => t.uuid)).toContain('routed')
  expect(drawing.rats.map((rat) => rat[2])).toEqual(['GND'])
  // The build's own filled board is not asked for.
  expect(page.asked).not.toContain('build:ctl/1/filled/board.kicad_pcb')
})

// The engine keeps the newest routes only.
test("when the route's board is gone it draws the build's own, and says so", async () => {
  whole()
  const app = fakeApp()
  app.routes.set(1, { number: 3, folder: kept })
  const drawing = drawingOf(await load(app))
  expect(drawing.source).toBe('filled')
  expect(drawing.said).toEqual(["The board of route r3 is not there any more, so this is build #1's own, without its copper."])
  expect(drawing.rats).toHaveLength(2)
})

test('when main cannot say whether there is a route, it draws the build’s own and says so', async () => {
  whole()
  const app = fakeApp()
  app.host.call = async () => {
    throw new Error('pino is not loaded')
  }
  const drawing = drawingOf(await load(app))
  expect(drawing.said).toEqual(["Whether build #1 has routed copper could not be asked: pino is not loaded. This is the build's own board."])
})

test('brings the problems of the build, and says when they cannot be had', async () => {
  whole()
  const app = fakeApp()
  app.problems.set(1, [{ message: 'a short' }])
  expect(drawingOf(await load(app)).problems).toEqual([{ message: 'a short' }])
  app.host.builds.problems = async () => {
    throw new Error('ctl has no build #1.')
  }
  const drawing = drawingOf(await load(app))
  expect([drawing.problems, drawing.said]).toEqual([[], ['The problems of build #1 could not be read, so no pins are drawn.']])
})

test('a late file for an older build is not drawn, whether it is the build’s or a route’s', async () => {
  for (const url of ['build:ctl/1/filled/board.kicad_pcb', 'store:routes/ctl/abc/filled/board.kicad_pcb']) {
    forgetBuildFiles()
    whole()
    routedFiles()
    const app = fakeApp()
    if (url.startsWith('store:')) app.routes.set(1, { number: 3, folder: kept })
    const view = fakeContextOfView()
    const held = gate()
    page.holds.set(url, held.held)
    const loading = load(app, view)
    view.buildIs(2)
    held.open()
    expect(await loading).toEqual({ state: 'stale' })
    page.holds.delete(url)
  }
})
