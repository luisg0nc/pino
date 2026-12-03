// The Routing panel: where the route stands, which the toolkit's main side says, and what the board holds in numbers.
// From pino at 1f9cdc7 (app/src/renderer/ui/route/RoutingBlock.tsx and BoardBlock.tsx).

import type { UiHost, ViewContext } from '@molda/sdk/ui'
import { builtNothing, NOTHING_BUILT } from '../files'
import { frame, NO_BUILD, node, quiet, row } from './dom'

const MOST_OPEN = 8

/** Where the copper stands, as `route` with status says it. */
export type RouteState =
  /** Only a route this toolkit runs has more than its state. `of` is 0 while there is nothing to count. */
  | { state: 'running'; build?: number; step?: string; index?: number; of?: number; net?: string; seconds?: number }
  | { state: 'current'; number: number | null; open: string[]; unrouted: number; drcErrors: number; share: number | null; seconds: number | null }
  | { state: 'stale'; number: number | null; because: string[] }
  | { state: 'none'; last: string | null }
  | { state: 'unknown'; why: string }

/** The board in numbers: its size in mm, and its copper once there is some. */
export interface BoardNumbers {
  width: number
  height: number
  layers: number
  parts: number
  nets: number
  copper: { mm: number; vias: number } | null
}

/** What main answers `routing` of a build with. `board` is null where the build's board cannot be read. */
export interface RoutingView {
  route: RouteState
  board: BoardNumbers | null
}

const words = (e: unknown): string => (e instanceof Error ? e.message : String(e))

function openWords(open: string[], unrouted: number): string {
  if (!unrouted && !open.length) return 'none'
  if (!open.length) return String(unrouted)
  const more = open.length - MOST_OPEN
  return `${open.length}: ${open.slice(0, MOST_OPEN).join(', ')}${more > 0 ? `, and ${more} more` : ''}`
}

function routeLines(el: HTMLElement, route: RouteState): HTMLElement[] {
  const line = (text: string, classes = ''): HTMLElement => node(el, 'p', classes, text)
  switch (route.state) {
    case 'running': {
      if (route.build === undefined) return [line('A route is running.')]
      const { build, step = '', index = 0, of = 0, net, seconds = 0 } = route
      const bar = el.ownerDocument.createElement('progress')
      bar.max = of
      bar.value = index
      bar.setAttribute('aria-label', 'Nets routed')
      return [
        line(`Routing #${build} in the background.`),
        line(of ? `Step ${step}, net ${index} of ${of}${net === undefined ? '' : `: ${net}`}` : `Step ${step}`),
        ...(of ? [bar] : []),
        line(`${seconds} s so far`),
        quiet(el, 'The status line has Cancel.')
      ]
    }
    case 'current': {
      const { number, open, unrouted, drcErrors, share, seconds } = route
      const did = share === null ? [] : [line(`The router did ${Math.round(share * 100)} %${seconds === null ? '' : ` in ${seconds} s`}`)]
      return [
        line(`Routed${number === null ? '' : ` (route r${number})`}.`),
        row(el, 'Open nets', openWords(open, unrouted), unrouted ? 'pino-warning' : ''),
        row(el, 'DRC errors', String(drcErrors), drcErrors ? 'pino-error' : ''),
        ...did
      ]
    }
    case 'stale':
      return [
        line(`The copper${route.number === null ? '' : ` of r${route.number}`} no longer fits this board.`, 'pino-warning'),
        line(`Because of: ${route.because.join(', ')}.`)
      ]
    case 'none':
      return [line('Not routed.'), ...(route.last === null ? [] : [line(`The last route: ${route.last}`)])]
    case 'unknown':
      return [line(`Where the route stands is not known: ${route.why}`, 'pino-warning')]
  }
}

function boardLines(el: HTMLElement, board: BoardNumbers | null): HTMLElement[] {
  if (!board) return []
  const { width, height, layers, parts, nets, copper } = board
  return [
    node(el, 'h4', 'pino-heading', 'Board'),
    row(el, 'Size', `${width} × ${height} mm`),
    row(el, 'Layers', String(layers)),
    row(el, 'Parts', String(parts)),
    row(el, 'Nets', String(nets)),
    ...(copper ? [row(el, 'Copper', `${Math.round(copper.mm)} mm`), row(el, 'Vias', String(copper.vias))] : [])
  ]
}

function mount(host: UiHost, el: HTMLElement, ctx: ViewContext): () => void {
  const panel = frame(el)
  let mounted = true
  /** One question is out at a time. What changes while it is asks one more, once it is answered. */
  let asking = false
  let again = false

  async function ask(): Promise<void> {
    if (asking) {
      again = true
      return
    }
    const build = ctx.build?.number
    if (build === undefined) return panel.draw(quiet(el, NO_BUILD))
    asking = true
    again = false
    let drawn: () => void
    try {
      // A build of no board has no route to ask of.
      if (await builtNothing(host, ctx)) drawn = () => panel.draw(quiet(el, NOTHING_BUILT))
      else {
        const view = await host.call<RoutingView>('routing', { item: ctx.item.id, build })
        drawn = () => panel.draw(...routeLines(el, view.route), ...boardLines(el, view.board))
      }
    } catch (e) {
      drawn = () => panel.draw(quiet(el, words(e)))
    }
    asking = false
    if (!mounted) return
    const current = ctx.build?.number === build
    if (current) drawn()
    if (again || !current) void ask()
  }

  /** The numbers on show are of another build: they go at once. */
  const offBuild = ctx.onBuild(() => {
    panel.draw(quiet(el, ctx.build ? 'Reading the routing.' : NO_BUILD))
    void ask()
  })
  const offRouting = host.on('routing', (body) => {
    const of = body as { project?: unknown; item?: unknown } | null
    if (of?.project === ctx.project.id && of.item === ctx.item.id) void ask()
  })
  panel.draw(quiet(el, 'Reading the routing.'))
  void ask()
  return () => {
    mounted = false
    offBuild()
    offRouting()
    panel.unmount()
  }
}

export const routingPanel = (host: UiHost): Parameters<UiHost['panels']['register']>[2] => ({
  mount: (el, ctx) => mount(host, el, ctx)
})
