import { afterEach, expect, test, vi } from 'vitest'
import { routingPanel, type RoutingView } from './routing'
import { panelSetUp } from './testPanels'

afterEach(() => vi.unstubAllGlobals())

const board = { width: 52, height: 44.5, layers: 2, parts: 22, nets: 14, copper: null }
const none: RoutingView = { route: { state: 'none', last: null }, board }
const running: RoutingView = { route: { state: 'running', build: 1, step: 'signals', index: 4, of: 14, net: 'GND', seconds: 12 }, board }
const routed: RoutingView = {
  route: { state: 'current', number: 2, open: [], unrouted: 0, drcErrors: 0, share: 0.92, seconds: 34 },
  board: { ...board, copper: { mm: 312.4, vias: 42 } }
}

const BOARD = ['Board', 'Size 52 × 44.5 mm', 'Layers 2', 'Parts 22', 'Nets 14']

async function drawn(view: RoutingView) {
  const at = panelSetUp()
  at.call.mockResolvedValue(view)
  const unmount = at.mount(routingPanel(at.host))
  await vi.waitFor(() => expect(at.el.textContent).not.toContain('Reading'))
  return { ...at, unmount }
}

test("asks main for the routing of the build on show, and says a board with no route", async () => {
  const at = await drawn(none)
  expect(at.call).toHaveBeenCalledExactlyOnceWith('routing', { item: 'ctl', build: 1 })
  expect(at.lines()).toEqual(['Not routed.', ...BOARD])
})

test('says how the last route ended, when it ended in no copper', async () => {
  const at = await drawn({ route: { state: 'none', last: 'Route r1: cancelled after 2 s' }, board })
  expect(at.lines().slice(0, 2)).toEqual(['Not routed.', 'The last route: Route r1: cancelled after 2 s'])
})

test('a running route says its build, its step and net, and how long it has run', async () => {
  const at = await drawn(running)
  expect(at.lines().slice(0, 4)).toEqual(['Routing #1 in the background.', 'Step signals, net 4 of 14: GND', '12 s so far', 'The status line has Cancel.'])
  const bar = at.el.children.flatMap((one) => one.children).find((one) => one.tag === 'progress')
  expect([bar?.value, bar?.max]).toEqual([4, 14])
})

test('a running route with no count yet says its step, and one main knows nothing more of says that it runs', async () => {
  const early = await drawn({ route: { state: 'running', build: 1, step: 'start', index: 0, of: 0, seconds: 0 }, board })
  expect(early.lines().slice(0, 3)).toEqual(['Routing #1 in the background.', 'Step start', '0 s so far'])
  const bare = await drawn({ route: { state: 'running' }, board })
  expect(bare.lines().slice(0, 1)).toEqual(['A route is running.'])
})

test("a finished route says what it left, with the copper's length and the vias", async () => {
  const at = await drawn(routed)
  expect(at.lines()).toEqual([
    'Routed (route r2).',
    'Open nets none',
    'DRC errors 0',
    'The router did 92 % in 34 s',
    ...BOARD,
    'Copper 312 mm',
    'Vias 42'
  ])
})

test('one that left nets open names the first 8, and how many more', async () => {
  const open = Array.from({ length: 10 }, (_, i) => `N${i + 1}`)
  const at = await drawn({ route: { state: 'current', number: 3, open, unrouted: 10, drcErrors: 2, share: null, seconds: null }, board })
  expect(at.lines().slice(0, 3)).toEqual(['Routed (route r3).', 'Open nets 10: N1, N2, N3, N4, N5, N6, N7, N8, and 2 more', 'DRC errors 2'])
  expect(at.lines()[3]).toBe('Board')
})

test('copper that no longer fits says why, and an engine that could not say it says that', async () => {
  const stale = await drawn({ route: { state: 'stale', number: 1, because: ['parts moved', 'the outline'] }, board })
  expect(stale.lines().slice(0, 2)).toEqual(['The copper of r1 no longer fits this board.', 'Because of: parts moved, the outline.'])
  const unknown = await drawn({ route: { state: 'unknown', why: "pino's engine stopped" }, board: null })
  expect(unknown.lines()).toEqual(["Where the route stands is not known: pino's engine stopped"])
})

test('asks again when main says the routing of this item changed, and for no other', async () => {
  const at = await drawn(none)
  at.send('routing', { project: 'p1', item: 'other' })
  at.send('routing', { project: 'p2', item: 'ctl' })
  expect(at.call).toHaveBeenCalledTimes(1)
  at.call.mockResolvedValue(running)
  at.send('routing', { project: 'p1', item: 'ctl' })
  await vi.waitFor(() => expect(at.lines()[0]).toBe('Routing #1 in the background.'))
})

test('has one question out at a time: what changes meanwhile is asked once, after', async () => {
  const at = panelSetUp()
  const answers: Array<(view: RoutingView) => void> = []
  at.call.mockImplementation(() => new Promise((done) => answers.push(done as (view: RoutingView) => void)))
  at.mount(routingPanel(at.host))
  for (let i = 0; i < 20; i++) at.send('routing', { project: 'p1', item: 'ctl' })
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  await new Promise((done) => setTimeout(done))
  expect(answers).toHaveLength(1)
  answers[0]!(running)
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  answers[1]!(routed)
  await vi.waitFor(() => expect(at.lines()[0]).toBe('Routed (route r2).'))
  expect(answers).toHaveLength(2)
})

test('never draws the answer of an older build, and asks for the one now shown', async () => {
  const at = panelSetUp()
  const answers: Array<(view: RoutingView) => void> = []
  at.call.mockImplementation(() => new Promise((done) => answers.push(done as (view: RoutingView) => void)))
  at.mount(routingPanel(at.host))
  await vi.waitFor(() => expect(answers).toHaveLength(1))
  at.toBuild(2)
  answers[0]!(running)
  await vi.waitFor(() => expect(answers).toHaveLength(2))
  expect(at.lines()).toEqual(['Reading the routing.'])
  expect(at.call).toHaveBeenLastCalledWith('routing', { item: 'ctl', build: 2 })
  answers[1]!(routed)
  await vi.waitFor(() => expect(at.lines()[0]).toBe('Routed (route r2).'))
})

test("says in words that there is no build, or why main did not answer, and stops listening as it is unmounted", async () => {
  const none = panelSetUp()
  none.toBuild(null)
  none.mount(routingPanel(none.host))
  expect(none.lines()).toEqual(['No built board yet.'])
  expect(none.call).not.toHaveBeenCalled()

  const at = panelSetUp()
  at.call.mockRejectedValue(new Error('pino did not answer "routing" in 30 s'))
  const unmount = at.mount(routingPanel(at.host))
  await vi.waitFor(() => expect(at.lines()).toEqual(['pino did not answer "routing" in 30 s']))
  unmount()
  expect(at.el.children).toEqual([])
  expect(at.listening()).toBe(0)
})
