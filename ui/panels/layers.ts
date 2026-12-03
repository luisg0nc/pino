// The Layers panel: what of the board the Board view draws. One button for each copper layer of the build on show, and
// the four switches of the drawing. From pino at 1f9cdc7 (app/src/renderer/board/LayerStack.tsx and the layers' words
// of app/src/shared/board/refs.ts).

import type { UiHost, ViewContext } from '@molda/sdk/ui'
import { builtNothing, loadBuildFile, NOTHING_BUILT } from '../files'
import { type BoardLook, viewKey, viewState } from '../viewState'
import { frame, NO_BUILD, node, pressable, quiet } from './dom'

/** The most copper layers KiCad has. */
const MOST_LAYERS = 32

/** The names KiCad gives the copper layers of a board of `count`, top first. */
const copperNames = (count: number): string[] => [
  'F.Cu',
  ...Array.from({ length: Math.max(0, count - 2) }, (_, i) => `In${i + 1}.Cu`),
  'B.Cu'
]

function layerWords(layer: string): string {
  if (layer === 'F.Cu') return 'Top copper'
  if (layer === 'B.Cu') return 'Bottom copper'
  return `Inner copper ${/\d+/.exec(layer)?.[0] ?? layer}`
}

const SWITCHES: ReadonlyArray<[key: 'pours' | 'ratsnest' | 'silk' | 'netColours', words: string]> = [
  ['pours', 'Pours'],
  ['ratsnest', 'Ratsnest'],
  ['silk', 'Silk'],
  ['netColours', 'Net colours']
]

/** The copper layers a build's circuit.json says the board has; null where it does not say. */
function layersOf(circuit: unknown): string[] | null {
  const count = (circuit as { layers?: unknown } | null)?.layers
  return typeof count === 'number' && Number.isInteger(count) && count >= 2 && count <= MOST_LAYERS ? copperNames(count) : null
}

function mount(host: UiHost, el: HTMLElement, ctx: ViewContext): () => void {
  const panel = frame(el)
  let mounted = true
  const key = viewKey(ctx.project, ctx.item.id)
  /** Why the build's circuit.json gave no layers, while the panel waits for a drawn board to say them. */
  let unsaid: string | null = null
  /** Puts on each button whether it is on in a look: the buttons stay, so that the keyboard's place does. */
  let marks: Array<(look: Readonly<BoardLook>) => void> = []
  const say = (words: string): void => {
    marks = []
    panel.draw(quiet(el, words))
  }

  function buttons(layers: string[]): void {
    marks = []
    const toggle = (words: string, on: (look: Readonly<BoardLook>) => boolean, press: () => void): HTMLElement => {
      const button = pressable(el, 'molda-button', press, words)
      marks.push((look) => button.setAttribute('aria-pressed', String(on(look))))
      return button
    }
    // A look may name a layer this board lacks: the first is the one looked at, as the view takes it.
    const active = (look: Readonly<BoardLook>): string => (layers.includes(look.active) ? look.active : layers[0]!)
    panel.draw(
      node(el, 'div', 'pino-buttons', ...layers.map((layer) => toggle(layerWords(layer), (look) => active(look) === layer, () => viewState.set(key, { active: layer })))),
      node(
        el,
        'div',
        'pino-buttons',
        ...SWITCHES.map(([name, words]) => toggle(words, (look) => look[name], () => viewState.set(key, { [name]: !viewState.get(key).look[name] })))
      )
    )
    for (const mark of marks) mark(viewState.get(key).look)
  }

  /** Where the build's file does not say the layers, the board the view has drawn does. */
  function fromDrawn(why: string): void {
    const copper = viewState.get(key).board?.copper
    unsaid = copper?.length ? null : why
    if (copper?.length) buttons(copper)
    else say(why)
  }

  async function load(): Promise<void> {
    unsaid = null
    say('Reading the layers.')
    const file = await loadBuildFile(host, ctx, 'circuit.json', 'json')
    if (!mounted || file.state === 'stale') return
    if (file.state === 'none') return say(NO_BUILD)
    if (file.state === 'missing') {
      const nothing = await builtNothing(host, ctx)
      if (!mounted || ctx.build?.number !== file.build) return
      // A board the view drew before is not this build's.
      return nothing ? say(NOTHING_BUILT) : fromDrawn(file.why)
    }
    const layers = layersOf(file.value)
    if (!layers) return fromDrawn(`circuit.json of build #${file.build} does not say the layers.`)
    buttons(layers)
  }

  const offLook = viewState.on(key, ({ look }) => {
    if (unsaid !== null) return fromDrawn(unsaid)
    for (const mark of marks) mark(look)
  })
  const offBuild = ctx.onBuild(() => void load())
  void load()
  return () => {
    mounted = false
    offLook()
    offBuild()
    panel.unmount()
  }
}

export const layersPanel = (host: UiHost): Parameters<UiHost['panels']['register']>[2] => ({
  mount: (el, ctx) => mount(host, el, ctx)
})
