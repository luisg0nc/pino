// A board.py with no board in it yet builds to a good build that wrote result.json alone, saying `empty`. Every panel
// says nothing is built, and none that a file is missing. The two views are held to it in their own tests.
import { afterEach, expect, test, vi } from 'vitest'
import { checksPanel } from './panels/checks'
import { layersPanel } from './panels/layers'
import { netPanel } from './panels/net'
import { routingPanel } from './panels/routing'
import { panelSetUp, reference } from './panels/testPanels'
import { viewKey, viewState } from './viewState'

afterEach(() => vi.unstubAllGlobals())

const EMPTY = JSON.stringify({ verdict: 'ok', findings: [], empty: true })

async function drawn(panel: typeof layersPanel, set: (at: ReturnType<typeof panelSetUp>) => void = () => {}) {
  const at = panelSetUp()
  at.put(1, 'result.json', EMPTY)
  at.problems.set(1, [])
  set(at)
  at.mount(panel(at.host))
  await vi.waitFor(() => expect(at.lines()).toEqual(['Nothing built yet.']))
  return at
}

test('the Layers panel says it, and goes on saying it over the layers of a board the view drew before', async () => {
  const at = await drawn(layersPanel)
  viewState.setBoard(viewKey({ id: 'p1' }, 'ctl'), { copper: ['F.Cu', 'B.Cu'], thickness: 1.6, copperUm: 35 })
  viewState.set(viewKey({ id: 'p1' }, 'ctl'), { silk: false })
  expect(at.lines()).toEqual(['Nothing built yet.'])
})

test('the Checks panel says it where there are no problems, and lists those there are', async () => {
  await drawn(checksPanel)
  const at = panelSetUp()
  at.put(1, 'result.json', EMPTY)
  at.problems.set(1, [{ message: 'a note', severity: 'info' }])
  at.mount(checksPanel(at.host))
  await vi.waitFor(() => expect(at.lines()).toEqual(['Notes: 1', '1 a note']))
})

test('the Net panel says it, with a net selected or none', async () => {
  await drawn(netPanel)
  await drawn(netPanel, (at) => at.select('ctl/net:VBUS'))
})

test('the Routing panel says it, and does not ask where a route stands', async () => {
  const at = await drawn(routingPanel)
  expect(at.call).not.toHaveBeenCalled()
})

test('each draws the build shown after an empty one as it is', async () => {
  const at = await drawn(layersPanel)
  at.put(2, 'circuit.json', reference('circuit.json'))
  at.toBuild(2)
  await vi.waitFor(() => expect(at.el.textContent).toContain('Top copper'))
})
