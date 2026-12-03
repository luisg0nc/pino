import { afterEach, expect, test, vi } from 'vitest'
import { DEFAULT_LOOK, viewKey, viewState } from '../viewState'
import { layersPanel } from './layers'
import { button, buttons, panelSetUp, reference } from './testPanels'

afterEach(() => vi.unstubAllGlobals())

const KEY = viewKey({ id: 'p1' }, 'ctl')
const look = () => viewState.get(KEY).look
const setLook = (patch: Parameters<typeof viewState.set>[1]) => viewState.set(KEY, patch)

const pressed = (at: ReturnType<typeof panelSetUp>) => buttons(at.el).map((one) => [one.textContent, one.getAttribute('aria-pressed')])

async function drawn(circuit: string | null = reference('circuit.json')) {
  const at = panelSetUp()
  if (circuit !== null) at.put(1, 'circuit.json', circuit)
  const unmount = at.mount(layersPanel(at.host))
  await vi.waitFor(() => expect(at.el.textContent).not.toContain('Reading'))
  return { ...at, unmount }
}

test('one button for each copper layer of the build, then the four toggles, pressed as the look has them', async () => {
  const at = await drawn()
  expect(pressed(at)).toEqual([
    ['Top copper', 'true'],
    ['Bottom copper', 'false'],
    ['Pours', 'true'],
    ['Ratsnest', 'true'],
    ['Silk', 'true'],
    ['Net colours', 'false']
  ])
  for (const one of buttons(at.el)) {
    expect(one.className.split(' ')).toContain('molda-button')
    expect(one.type).toBe('button')
  }
})

test('a board of four layers has its inner ones between them', async () => {
  const at = await drawn(JSON.stringify({ ...JSON.parse(reference('circuit.json')), layers: 4 }))
  expect(pressed(at).slice(0, 4).map(([words]) => words)).toEqual(['Top copper', 'Inner copper 1', 'Inner copper 2', 'Bottom copper'])
})

test("a press reaches the view's look: a layer is chosen, and a toggle turned", async () => {
  const at = await drawn()
  button(at.el, 'Bottom copper').onclick!()
  expect(look().active).toBe('B.Cu')
  button(at.el, 'Pours').onclick!()
  button(at.el, 'Net colours').onclick!()
  expect(look()).toEqual({ ...DEFAULT_LOOK, active: 'B.Cu', pours: false, netColours: true })
  expect(pressed(at)).toEqual([
    ['Top copper', 'false'],
    ['Bottom copper', 'true'],
    ['Pours', 'false'],
    ['Ratsnest', 'true'],
    ['Silk', 'true'],
    ['Net colours', 'true']
  ])
})

test('a change the view makes shows, and a layer the board does not have leaves the first one chosen', async () => {
  const at = await drawn()
  setLook({ silk: false })
  expect(button(at.el, 'Silk').getAttribute('aria-pressed')).toBe('false')
  setLook({ active: 'In1.Cu' })
  expect(button(at.el, 'Top copper').getAttribute('aria-pressed')).toBe('true')
})

test('says in words that there is no build, or that the build says nothing of its layers', async () => {
  const none = panelSetUp()
  none.toBuild(null)
  none.mount(layersPanel(none.host))
  await vi.waitFor(() => expect(none.lines()).toEqual(['No built board yet.']))

  expect((await drawn(null)).lines()).toEqual(['Build #1 has no circuit.json.'])
  expect((await drawn('{"layers":"two"}')).lines()).toEqual(['circuit.json of build #1 does not say the layers.'])
})

test('without a circuit.json that says them, lists the layers of the board the view has drawn', async () => {
  const at = await drawn(null)
  viewState.setBoard(KEY, { copper: ['F.Cu', 'In1.Cu', 'B.Cu'], thickness: 1.6, copperUm: 35 })
  expect(pressed(at).slice(0, 3).map(([words]) => words)).toEqual(['Top copper', 'Inner copper 1', 'Bottom copper'])
  button(at.el, 'Inner copper 1').onclick!()
  expect(button(at.el, 'Inner copper 1').getAttribute('aria-pressed')).toBe('true')
})

test('draws the layers of the build shown next, and listens no more once unmounted', async () => {
  const at = await drawn()
  at.put(2, 'circuit.json', JSON.stringify({ layers: 4 }))
  at.toBuild(2)
  await vi.waitFor(() => expect(buttons(at.el)).toHaveLength(8))
  at.unmount()
  expect(at.el.children).toEqual([])
  expect(at.listening()).toBe(0)
  setLook({ silk: false })
  expect(at.el.children).toEqual([])
})
