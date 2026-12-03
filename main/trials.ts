// pino's finishing tools: one net again with the router, a part somewhere else, and routed copper kept. Each is a trial
// of the engine's on a board's newest good build, in `store/trials/`: it changes nothing, and answers with the lines to
// write into board.py. The words come from pino's app/src/main/mcp/routeTools.ts.

import type { ItemInfo, ProjectRef, ToolDef, ToolReply } from '@molda/sdk'
import { z } from 'zod'
import { EngineError } from './client'
import type { Finding } from './kind'
import { ROUTER_CHECK } from './ready'
import type { Name } from './refs'
import { answered, boardNamed, goodBuild, NO_BOARD_TO_ROUTE, Refusal, type RoutedBuild, type RoutingDeps } from './routing'
import { drawn } from './tools/boards'
import { findingLine } from './tools/findings'
import { boardOf, circuitIn } from './tools/model'
import { netNamed, targetNamed } from './tools/target'

/** The most characters of a tool's text, and the most findings said before the rest are counted. */
const TEXT_LIMIT = 8000
const MOST_FINDINGS = 40
const NOT_A_TRIAL = "pino's engine answered with something that is not a trial."
const NO_ROUTER = 'Nothing was tried: the router is not installed. pino needs it to route: press Install the router in the Toolkits room.'

/** The engine's answer to a trial it did not make for want of the router: no number, and the finding `router_missing`. */
function lacksRouter(trial: unknown): boolean {
  const said = trial as { number?: unknown; findings?: unknown } | null
  return said?.number === 0 && Array.isArray(said.findings) && (said.findings as Finding[]).some((finding) => finding.code === 'router_missing')
}

const valueWords = (value: unknown): string =>
  typeof value === 'boolean' ? (value ? 'yes' : 'no') : typeof value === 'object' ? JSON.stringify(value) : String(value)
const facts = (of: unknown): string =>
  typeof of === 'object' && of !== null ? Object.entries(of).map(([name, value]) => `${name} ${valueWords(value)}`).join(', ') : ''

/** A `pino.trial/2` as the agent reads it: what it would do, what was found, and the lines to write. */
function trialWords(item: string, trial: unknown): string {
  const said = trial as { headline?: unknown; findings?: unknown; truncated?: unknown; snippet?: unknown; replaces_line?: unknown; before?: unknown; after?: unknown } | null
  if (typeof said?.headline !== 'string') throw new Refusal(NOT_A_TRIAL)
  const findings = Array.isArray(said.findings) ? (said.findings as Finding[]) : []
  const snippet = typeof said.snippet === 'string' ? said.snippet : ''
  const head = [said.headline, facts(said.before) && `before: ${facts(said.before)}`, facts(said.after) && `after: ${facts(said.after)}`].filter(Boolean)
  const tail = snippet
    ? [`Write this into ${item}/board.py:`, snippet, ...(typeof said.replaces_line === 'number' ? [`It replaces line ${said.replaces_line}.`] : [])]
    : []
  // The lines for board.py come last and are never cut: the findings give way to them. Room is kept for their count.
  let room = TEXT_LIMIT - [...head, ...tail].join('\n').length - 60
  const listed: string[] = []
  for (const finding of findings.slice(0, MOST_FINDINGS)) {
    const line = findingLine(item, finding)
    if (line.length + 1 > room) break
    room -= line.length + 1
    listed.push(line)
  }
  const left = findings.length - listed.length + (typeof said.truncated === 'number' ? said.truncated : 0)
  return [...head, ...listed, ...(left ? [`and ${left} more findings`] : []), ...tail].join('\n')
}

type Op = 'route_net' | 'nudge' | 'keep'

/** What the names a call writes mean on the board's newest good build, by their place in what was written. */
interface Names {
  net(at: number): string
  /** A net the router may move, where it takes a pattern such as `USB_*` too, which is its to read. */
  moved(at: number): string
  part(at: number): string
}

async function namesOn(deps: RoutingDeps, project: ProjectRef, item: ItemInfo, written: Array<Name | undefined>): Promise<Names> {
  const shown = drawn(deps.host, project, item.id)
  if (!shown) throw new Refusal(NO_BOARD_TO_ROUTE)
  const { board } = await boardOf(await deps.host.storage.dir(project), shown.good, shown.out)
  const circuit = await circuitIn(shown.out)
  const net = (at: number): string => {
    const found = netNamed(board, circuit, written[at]!)
    if (typeof found !== 'string') throw new Refusal(found.error)
    return found
  }
  return {
    net,
    moved: (at) => {
      const found = netNamed(board, circuit, written[at]!)
      if (typeof found === 'string') return found
      const { rest } = written[at]!
      if (/[*?[]/.test(rest)) return rest.replace(/^net:/, '')
      throw new Refusal(found.error)
    },
    part: (at) => {
      const found = targetNamed(board, circuit, written[at]!)
      if ('error' in found) throw new Refusal(found.error)
      if (found.kind !== 'part') throw new Refusal('nudge moves a part: write it as U1.')
      return found.ref
    }
  }
}

/** A trial as the engine is asked it. */
interface Asked {
  /** It runs the router. */
  routes: boolean
  body: Record<string, unknown>
}

/**
 * Runs one trial and answers it. One that routes is a job of the engine's, which runs beside what else is asked; the
 * others are ordered. Either is cancelled with the item's work, and when the call's signal aborts.
 */
async function trial(deps: RoutingDeps, item: ItemInfo, op: Op, { routes, body }: Asked, { folders }: RoutedBuild, signal: AbortSignal): Promise<ToolReply> {
  // `install: false`: nothing fetches the router but the person's action, and a trial of the engine's would.
  const asked = { ...body, ...folders, ...(routes ? { options: { install: false } } : {}) }
  let answer: unknown
  try {
    answer = await deps.work.run(item.dir, signal, async (ends) =>
      routes ? deps.routes.job(op, asked, { signal: ends }) : (await deps.asks.request<{ result?: unknown }>(op, asked, { signal: ends })).result
    )
  } catch (e) {
    if (e instanceof EngineError && e.kind === 'cancelled') throw new Refusal('The trial was cancelled.')
    throw e
  }
  if (lacksRouter(answer)) throw new Refusal(NO_ROUTER)
  return { text: trialWords(item.id, answer) }
}

const item = z.string().max(40).describe("The board's item id.")
const net = z.string().min(1).max(200).describe('A net, as VBUS, net:VBUS or the ref <item>/net:VBUS.')
const mm = z.number().min(-1e6).max(1e6)

const routeNetInput = {
  item,
  net,
  region: z.array(mm).length(4).optional().describe('x0, y0, x1, y1 in board millimetres: where the router may work.'),
  layers: z.array(z.string().max(40)).max(8).optional(),
  corridor: z.array(z.array(mm).length(2)).max(64).optional().describe('Points [x, y] in board millimetres to route along.'),
  rip: z.array(net).max(64).optional().describe('Nets the router may move to make room.')
}

const nudgeInput = {
  item,
  part: z.string().min(1).max(200).describe('A part, as U1 or the ref <item>/U1.'),
  by: z.array(mm).length(2).optional().describe('How far to move it, [dx, dy] in board millimetres, y up.'),
  rot: z.number().min(-360).max(360).optional().describe('Its new rotation, degrees.'),
  back: z.boolean().optional().describe('true puts it on the bottom side, false on the top.'),
  route: z.boolean().optional().describe('Also route the whole board with the part there.')
}

const keepInput = { item, net }

const DESCRIPTIONS = {
  route_net:
    "Try routing one net on the routed board (or the unrouted one), with a region, layers, a corridor or nets to rip up. Changes nothing: the answer says what it would do, and gives the line to write into the board's board.py when you want it.",
  nudge:
    "Try one part moved or turned: what it does to the courtyards, the fit and the ratsnest (and, with route, to the router's share). Changes nothing: the answer gives the line to write into the board's board.py.",
  keep: "A routed net's copper as keep_route lines for board.py, so that the next route keeps it as it is. Changes nothing until you write them."
}

/**
 * A trial tool: its board is looked up, and what it names is read on the board's newest good build, as the tools that
 * read a board read it. What is refused is said in words.
 */
function trialTool<S extends z.ZodRawShape>(
  deps: RoutingDeps,
  name: Op,
  input: S,
  written: (args: z.infer<z.ZodObject<S>>) => string[],
  asked: (names: Names, args: z.infer<z.ZodObject<S>>) => Asked,
  needs?: string[]
): ToolDef<S> {
  return {
    name,
    description: DESCRIPTIONS[name],
    input,
    ...(needs ? { needs } : {}),
    run: (args, { project, signal }) =>
      answered(async () => {
        const { board, names } = boardNamed(deps, project, (args as { item: string }).item, written(args))
        const build = await goodBuild(deps, project, board)
        return trial(deps, board, name, asked(await namesOn(deps, project, board, names), args), build, signal)
      })
  }
}

export function trialTools(deps: RoutingDeps): [ToolDef<typeof routeNetInput>, ToolDef<typeof nudgeInput>, ToolDef<typeof keepInput>] {
  return [
    trialTool(
      deps,
      'route_net',
      routeNetInput,
      (args) => [args.net, ...(args.rip ?? [])],
      (names, { item: _, net: _net, rip, ...how }) => ({
        routes: true,
        body: { ...how, net: names.net(0), ...(rip ? { rip: rip.map((_one, i) => names.moved(i + 1)) } : {}) }
      }),
      [ROUTER_CHECK]
    ),
    // No `needs`: only with `route` does it run the router, and then the engine says when there is none, which is
    // answered as a refusal.
    trialTool(
      deps,
      'nudge',
      nudgeInput,
      (args) => [args.part],
      (names, { item: _, part: _part, route, ...how }) => ({ routes: route === true, body: { ...how, part: names.part(0), ...(route ? { route } : {}) } })
    ),
    trialTool(deps, 'keep', keepInput, (args) => [args.net], (names) => ({ routes: false, body: { net: names.net(0) } }))
  ]
}
