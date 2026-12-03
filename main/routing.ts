// Routing as the agent asks for it: the engine's route of a board's newest good build, run as the app's job of the item,
// and where the copper stands. The words come from pino's app/src/main/routing.ts and mcp/routeTools.ts. The app builds
// the board again when a route ends well, so that its record says so. What the trials need of the same things is here
// too.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BuildRecord, ItemInfo, JobEnd, MainHost, ProjectRef, ToolDef, ToolReply } from '@molda/sdk'
import { z } from 'zod'
import type { BoardNumbers, RouteState, RoutingView } from '../ui/panels/routing'
import { type EngineClient, EngineError } from './client'
import { type Finding, problemOf } from './kind'
import { ROUTER_CHECK } from './ready'
import { newestGood } from './refs'
import { trackLength } from './tools/board/nets'
import { type BoardsHost, type Picked, pickBoard } from './tools/boards'
import { boardOf, dataOf } from './tools/model'
import type { ItemWork } from './work'

const LABEL = 'Routing'
export const NO_BOARD_TO_ROUTE = 'No built board yet: routing works on a built board. Save board.py and wait for it to build.'
const NO_RESULT = "pino's engine gave no route result"
/** The most findings a job's end carries, as a build's. */
const MOST_PROBLEMS = 200
const MOST_OPEN_NETS = 20

export interface RoutingDeps {
  host: BoardsHost & {
    builds: Pick<MainHost['builds'], 'latest' | 'out' | 'state' | 'request'>
    jobs: Pick<MainHost['jobs'], 'run'>
    storage: MainHost['storage']
    cache: MainHost['cache']
    /** The toolkit's UI is told when a route's state changes. */
    ui: Pick<MainHost['ui'], 'send'>
  }
  /** The engine that runs routes and the trials that route. Nothing ordered is asked of it: a late one would end it. */
  routes: Pick<EngineClient, 'job'>
  /** The engine that is asked the rest: where a route stands, and the trials that route nothing. */
  asks: Pick<EngineClient, 'request'>
  /** What the kind's `forget` cancels, shared with it. */
  work: ItemWork
}

/** Said to the agent instead of an answer. */
export class Refusal extends Error {}

const words = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const count = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/** Answers what `run` answers, or its refusal, in the engine's words when it is the engine that could not. */
export async function answered(run: () => Promise<ToolReply>): Promise<ToolReply> {
  try {
    return await run()
  } catch (e) {
    if (e instanceof Refusal || e instanceof EngineError) return { text: e.message, refused: true }
    throw e
  }
}

/** The board a call names, or its refusal. */
export function boardNamed(deps: RoutingDeps, project: ProjectRef, id: string, written: string[] = []): Extract<Picked, { board: ItemInfo }> {
  const picked = pickBoard(deps.host, project, id, written)
  if ('error' in picked) throw new Refusal(picked.error)
  return picked
}

export interface RoutedBuild {
  number: number
  /** What the engine is told of the board and its build, in any request on them. */
  folders: { project: string; out: string; store: string; cache: string }
}

/** The newest build of the board that was made, whose folder is there. */
export async function goodBuild(deps: RoutingDeps, project: ProjectRef, item: ItemInfo): Promise<RoutedBuild> {
  const folders = { store: await deps.host.storage.dir(project), cache: await deps.host.cache.dir() }
  const good = newestGood(deps.host.builds, project, item.id)
  if (!good) throw new Refusal(NO_BOARD_TO_ROUTE)
  return { number: good.number, folders: { project: item.dir, out: good.out, ...folders } }
}

/** What the engine ends a route with, as far as it is read here (`pino.route/2`). */
interface RouteResult {
  state: string
  headline: string
  findings: Finding[]
}

const isRouteResult = (value: unknown): value is RouteResult =>
  isRecord(value) && typeof value.state === 'string' && typeof value.headline === 'string' && Array.isArray(value.findings)

interface Progress {
  step: string
  index: number
  of: number
  net?: string
}

/** The line of one of the engine's events, and the progress after it; null for one that says nothing of it. */
function heard(was: Progress, event: Record<string, unknown>): { line: string; progress: Progress } | null {
  const step = typeof event.step === 'string' ? event.step : was.step
  const index = typeof event.index === 'number' ? event.index : 0
  const of = typeof event.of === 'number' ? event.of : 0
  if (event.event === 'step') return { line: of ? `step ${step} (${index} of ${of})` : `step ${step}`, progress: { step, index: 0, of: 0 } }
  if (event.event !== 'net') return null
  const net = typeof event.net === 'string' ? event.net : undefined
  return { line: `net ${index} of ${of}${net === undefined ? '' : `: ${net}`} (${step})`, progress: { step, index, of, net } }
}

interface Route {
  build: number
  startedAt: number
  progress: Progress
  stop: AbortController
  /** The app's job: settles once it has ended. */
  job(): Promise<JobEnd>
  /** The engine said it was done: its copper is kept. */
  done: boolean
}

function progressWords(item: string, { build, startedAt, progress: { step, index, of, net } }: Route): string {
  const how = of ? `net ${index} of ${of}${net === undefined ? '' : ` (${net})`}, step ${step}` : `step ${step}`
  return `Routing ${item} #${build} in the background: ${how}, ${Math.round((Date.now() - startedAt) / 1000)} s so far.`
}

/** The nets the current route left open, from the route's own record of its findings. */
async function openNets(store: string, route: unknown): Promise<string[]> {
  if (typeof route !== 'string') return []
  try {
    const { findings } = JSON.parse(await readFile(join(store, route, 'route.json'), 'utf8')) as { findings: Finding[] }
    return [...new Set(findings.filter((finding) => finding.code === 'net_unrouted').flatMap((finding) => finding.nets ?? []))]
  } catch {
    return []
  }
}

/** Where the copper stands on a build, from the engine's `routing` of it. */
function stateWords(item: string, build: number, routing: Record<string, unknown>, open: string[], last: string | undefined): string {
  const { state, number, unrouted, drc_errors: drc, router_share: share, router_seconds: seconds } = routing
  if (state === 'stale') {
    const why = Array.isArray(routing.stale_because) ? routing.stale_because.join(', ') : 'the board changed'
    return `The copper of r${number} no longer fits ${item} #${build}: ${why}. Call route_start.`
  }
  if (state === 'running') return `A route of ${item} is running.`
  if (state !== 'current') {
    return `${item} #${build} is not routed. ${last === undefined ? '' : `The last route: ${last.replace(/\.$/, '')}. `}Call route_start.`
  }
  const left = unrouted ? `${count(Number(unrouted), 'net')} left open` : 'every connection made'
  const did =
    typeof share === 'number' ? `, the router did ${Math.round(share * 100)} %${typeof seconds === 'number' ? ` in ${seconds} s` : ''}` : ''
  const said = `${item} #${build} is routed (route r${number}): ${left}, ${count(Number(drc ?? 0), 'DRC error')}${did}.`
  const named = open.slice(0, MOST_OPEN_NETS)
  return named.length ? `${said} Open: ${named.join(', ')}${open.length > named.length ? `, and ${open.length - named.length} more` : ''}.` : said
}

const hundredths = (v: number): number => Math.round(v * 100) / 100

/** What the board of a build holds, in numbers; null where it cannot be read. */
async function boardNumbers(store: string, record: BuildRecord, out: string): Promise<BoardNumbers | null> {
  try {
    const { board } = await boardOf(store, record, out)
    const { x0, y0, x1, y1 } = board.box
    const counts = dataOf(record)?.counts
    return {
      width: hundredths(x1 - x0),
      height: hundredths(y1 - y0),
      layers: board.copper.length,
      parts: counts?.parts ?? board.footprints.length,
      nets: counts?.nets ?? board.nets.length,
      copper: board.tracks.length ? { mm: board.tracks.reduce((sum, track) => sum + trackLength(track), 0), vias: board.vias.length } : null
    }
  } catch {
    return null
  }
}

/** The engine's `routing` of a build as the Routing panel takes it. */
async function routeState(store: string, routing: Record<string, unknown>, last: string | undefined): Promise<RouteState> {
  const number = typeof routing.number === 'number' ? routing.number : null
  if (routing.state === 'running') return { state: 'running' }
  if (routing.state === 'stale') {
    return { state: 'stale', number, because: Array.isArray(routing.stale_because) ? routing.stale_because.map(String) : ['the board changed'] }
  }
  if (routing.state !== 'current') return { state: 'none', last: last ?? null }
  return {
    state: 'current',
    number,
    open: await openNets(store, routing.route),
    unrouted: Number(routing.unrouted ?? 0),
    drcErrors: Number(routing.drc_errors ?? 0),
    share: typeof routing.router_share === 'number' ? routing.router_share : null,
    seconds: typeof routing.router_seconds === 'number' ? routing.router_seconds : null
  }
}

const START_DESCRIPTION =
  "Start the autorouter, in the background, on a board's newest good build. It takes minutes: the status line shows it, and the next prompt says how it ended. A route that ends well has the board built again."

const DESCRIPTION =
  "A board's routing. status says how far a running route is, or where the copper stands and which nets are open; cancel stops a running route. route_start starts one."

const startInput = { item: z.string().max(40).describe("The board's item id.") }

const input = {
  ...startInput,
  action: z.enum(['status', 'cancel'])
}

/**
 * `route_start` and `route`, which share the routes that run. They are two tools so that only starting a route needs the
 * router: how one stands and cancelling it work without. The third is what the Routing panel asks of a build, which
 * says the same of the route as `route` with status.
 */
export function routeTools(
  deps: RoutingDeps
): [ToolDef<typeof startInput>, ToolDef<typeof input>, (project: ProjectRef, item: string, build: number) => Promise<RoutingView>] {
  /** The routes that run, and the verdict of each board's last one, by the board's folder. */
  const running = new Map<string, Route>()
  const lastWords = new Map<string, string>()

  /** Has the Routing panels of the item ask again. */
  function changed(project: ProjectRef, item: ItemInfo): void {
    try {
      deps.host.ui.send('routing', { project: project.id, item: item.id })
    } catch {
      // The app takes nothing from a toolkit it has released: there is no panel to tell, and the route ends as it does.
    }
  }

  async function route(project: ProjectRef, item: ItemInfo, build: RoutedBuild, mine: Route, say: (line: string) => void, signal: AbortSignal): Promise<JobEnd> {
    const onEvent = (event: Record<string, unknown>): void => {
      const next = heard(mine.progress, event)
      if (!next) return
      mine.progress = next.progress
      say(next.line)
      changed(project, item)
    }
    try {
      const result = await deps.work.run(item.dir, signal, (ends) =>
        // `install: false`: nothing fetches the router but the person's action.
        deps.routes.job('route', { ...build.folders, options: { install: false } }, { signal: ends, onEvent })
      )
      if (!isRouteResult(result)) return stopped(NO_RESULT)
      if (result.state === 'done') {
        mine.done = true
        // The engine builds nothing by itself: the board's next build says where the copper stands.
        if (!signal.aborted) deps.host.builds.request(project, item.id)
      }
      return { verdict: result.headline, problems: result.findings.slice(0, MOST_PROBLEMS).map((finding) => problemOf(item.id, finding)) }
    } catch (e) {
      if (!(e instanceof EngineError)) throw e
      return e.kind === 'cancelled' ? { verdict: `The route of ${item.id} #${build.number} was cancelled.` } : stopped(e.message)
    }
  }

  const stopped = (why: string): JobEnd => {
    const verdict = `Routing stopped: ${why}`
    return { verdict, problems: [{ message: verdict }] }
  }

  async function start(project: ProjectRef, item: ItemInfo): Promise<ToolReply> {
    const build = await goodBuild(deps, project, item)
    const newer = ['pending', 'building'].includes(deps.host.builds.state(project, item.id).status)
    const stop = new AbortController()
    let done!: Promise<JobEnd>
    const work = async (say: (line: string) => void, signal: AbortSignal): Promise<JobEnd> => {
      const mine: Route = { build: build.number, startedAt: Date.now(), progress: { step: 'start', index: 0, of: 0 }, stop, job: () => done, done: false }
      running.set(item.dir, mine)
      lastWords.delete(item.dir)
      changed(project, item)
      try {
        const end = await route(project, item, build, mine, say, AbortSignal.any([signal, stop.signal]))
        lastWords.set(item.dir, end.verdict)
        return end
      } finally {
        running.delete(item.dir)
        changed(project, item)
      }
    }
    // A job the app will not run, as a second one of an item, is refused here, in its words. How one that runs ends,
    // the app tells the agent itself.
    try {
      ;({ done } = await deps.host.jobs.run(project, { item: item.id, label: LABEL }, work))
    } catch (e) {
      throw new Refusal(words(e))
    }
    const said = `Routing ${item.id} #${build.number} started. It takes minutes; the status line shows it, with Cancel. The next prompt says how it ended, and route with status says how it stands.`
    return { text: newer ? `${said} A newer build of ${item.id} is on its way: this routes #${build.number}.` : said }
  }

  /** Where the copper stands on a build: asked of the engine and not read from the record, since a route may have ended since that build was made. */
  async function standing(folders: RoutedBuild['folders']): Promise<Record<string, unknown>> {
    const { status: routing } = await deps.asks.request<{ status?: unknown }>('route_status', folders)
    if (!isRecord(routing)) throw new Refusal("pino's engine did not say where the route stands")
    return routing
  }

  async function status(project: ProjectRef, item: ItemInfo): Promise<ToolReply> {
    const mine = running.get(item.dir)
    if (mine) return { text: progressWords(item.id, mine) }
    const { number, folders } = await goodBuild(deps, project, item)
    const routing = await standing(folders)
    const open = routing.state === 'current' ? await openNets(folders.store, routing.route) : []
    return { text: stateWords(item.id, number, routing, open, lastWords.get(item.dir)) }
  }

  async function cancel(item: ItemInfo): Promise<ToolReply> {
    const mine = running.get(item.dir)
    if (!mine) return { text: 'No route is running.' }
    mine.stop.abort()
    // How it ends is the job's to tell.
    await mine.job().catch(() => {})
    return { text: mine.done ? `The route had ended before it could be cancelled: ${lastWords.get(item.dir)}` : 'The route is cancelled.' }
  }

  async function view(project: ProjectRef, id: string, number: number): Promise<RoutingView> {
    const item = boardNamed(deps, project, id).board
    const record = deps.host.builds.latest(project, id, Number.MAX_SAFE_INTEGER).find((one) => one.number === number)
    const out = record ? deps.host.builds.out(project, id, number) : null
    if (!record || out === null) throw new Refusal(`${id} #${number} has no build folder to read.`)
    const store = await deps.host.storage.dir(project)

    const route = async (): Promise<RouteState> => {
      const mine = running.get(item.dir)
      if (mine) {
        const seconds = Math.round((Date.now() - mine.startedAt) / 1000)
        return { state: 'running', build: mine.build, ...mine.progress, seconds }
      }
      try {
        const routing = await standing({ project: item.dir, out, store, cache: await deps.host.cache.dir() })
        return await routeState(store, routing, lastWords.get(item.dir))
      } catch (e) {
        return { state: 'unknown', why: words(e) }
      }
    }

    const [stands, board] = await Promise.all([route(), boardNumbers(store, record, out)])
    return { route: stands, board }
  }

  /** A call on a board of the project, or its refusal. */
  const onBoard = (project: ProjectRef, id: string, run: (item: ItemInfo) => Promise<ToolReply>): Promise<ToolReply> =>
    answered(() => run(boardNamed(deps, project, id).board))

  return [
    {
      name: 'route_start',
      description: START_DESCRIPTION,
      alwaysLoad: true,
      needs: [ROUTER_CHECK],
      input: startInput,
      run: ({ item }, { project }) => onBoard(project, item, (board) => start(project, board))
    },
    {
      name: 'route',
      description: DESCRIPTION,
      alwaysLoad: true,
      input,
      run: ({ item, action }, { project }) => onBoard(project, item, (board) => (action === 'status' ? status(project, board) : cancel(board)))
    },
    view
  ]
}
