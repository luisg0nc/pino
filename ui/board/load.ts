// What the board view draws of the build its context shows: the board, which is the route's while the build's copper is
// a route's, else the build's filled one, else the one as placed; the ratsnest; the kinds of the nets; and the build's
// problems. What is missing is said in words and the rest is drawn. Nothing of an answer for a build the view no longer
// shows is handed on.

import type { BuildProblem } from '@molda/sdk'
import type { UiHost, ViewContext } from '@molda/sdk/ui'
import { builtNothing, loadBuildFile, NOTHING_BUILT, type BuildFile } from '../files'
import type { Rat } from './draw'
import { readBoard, type Board } from './parse'
import { toKicad } from './refs'

/** What main answers `board.route` with (`main/uiBoard.ts`): the route's number, and its folder in pino's storage. */
interface BuildRoute {
  number: number
  folder: string[]
}

export interface Drawing {
  build: number
  board: Board
  /** Where the board came from. */
  source: 'route' | 'filled' | 'placed'
  /** The ratsnest, in the board file's frame. */
  rats: Rat[]
  /** The circuit's nets, by whose kinds net colours are given. */
  nets: Array<{ name: string; kind: string }>
  problems: BuildProblem[]
  /** What a person should know of the drawing, a sentence each. */
  said: string[]
}

export type Loaded =
  | { state: 'ok'; drawing: Drawing }
  /** There is no build to draw. */
  | { state: 'none' }
  /** The view shows another build by now: draw nothing of this. */
  | { state: 'stale' }
  | { state: 'missing'; build: number; why: string }

export const NO_BUILD = 'Nothing to draw yet: this board has no good build.'

const words = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/\.$/, '')
const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {})
const listed = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** The text of a file of pino's storage; null where it is not had. A route's files change as it is made again. */
async function stored(url: string): Promise<string | null> {
  try {
    const answer = await fetch(url)
    return answer.ok ? await answer.text() : null
  } catch {
    return null
  }
}

/** A board the file's text holds, or why it holds nothing to draw. */
function boardIn(text: string): { board: Board } | { why: string } {
  const board = readBoard(text)
  const empty = !board.footprints.length && !board.tracks.length && !board.graphics.length
  return empty && board.warnings.length ? { why: board.warnings[0]! } : { board }
}

/** The nets a route left open, by its own findings; none where its record cannot be read. */
function openNets(text: string | null): Set<string> {
  try {
    const findings = listed(record(JSON.parse(text ?? 'null')).findings).map(record)
    return new Set(findings.filter((f) => f.code === 'net_unrouted').flatMap((f) => listed(f.nets).filter((n) => typeof n === 'string')))
  } catch {
    return new Set()
  }
}

/** The lines of placement.json's `edges`, in the board file's frame. */
function ratsIn(placement: unknown): Rat[] {
  const point = (value: unknown): { x: number; y: number } | null => {
    const [x, y] = listed(value)
    return typeof x === 'number' && typeof y === 'number' ? toKicad({ x, y }) : null
  }
  return listed(record(placement).edges).flatMap((edge): Rat[] => {
    const [net, from, to] = listed(edge)
    const a = point(from)
    const b = point(to)
    return typeof net === 'string' && a && b ? [[a, b, net]] : []
  })
}

const netsIn = (circuit: unknown): Drawing['nets'] =>
  listed(record(circuit).nets).flatMap((net) => {
    const { name, kind } = record(net)
    return typeof name === 'string' && typeof kind === 'string' ? [{ name, kind }] : []
  })

export async function loadDrawing(host: UiHost, ctx: ViewContext): Promise<Loaded> {
  const build = ctx.build?.number
  if (build === undefined) return { state: 'none' }
  const gone = (): boolean => ctx.build?.number !== build
  const said: string[] = []

  let route: BuildRoute | null = null
  try {
    route = await host.call<BuildRoute | null>('board.route', { item: ctx.item.id, build })
  } catch (e) {
    said.push(`Whether build #${build} has routed copper could not be asked: ${words(e)}. This is the build's own board.`)
  }
  if (gone()) return { state: 'stale' }

  let found: { board: Board; source: Drawing['source'] } | null = null
  let open: Set<string> | null = null
  if (route) {
    const url = (...inside: string[]): string => host.storage.url(ctx.project, ...route.folder, ...inside)
    const [text, result] = await Promise.all([stored(url('filled', 'board.kicad_pcb')), stored(url('route.json'))])
    if (gone()) return { state: 'stale' }
    const read = text === null ? null : boardIn(text)
    if (read && 'board' in read) {
      found = { board: read.board, source: 'route' }
      open = openNets(result)
      said.push(`Showing the copper of route r${route.number}.`)
    } else said.push(`The board of route r${route.number} is not there any more, so this is build #${build}'s own, without its copper.`)
  }

  if (!found) {
    const filled = await loadBuildFile(host, ctx, 'filled/board.kicad_pcb', 'text')
    if (filled.state === 'stale') return { state: 'stale' }
    let file: BuildFile<string> = filled
    let source: Drawing['source'] = 'filled'
    if (filled.state !== 'ok') {
      file = await loadBuildFile(host, ctx, 'board.kicad_pcb', 'text')
      source = 'placed'
      if (file.state === 'stale') return { state: 'stale' }
      if (file.state === 'ok') said.push(`Build #${build} has no filled board, so this is the board as placed, without its pours.`)
    }
    if (file.state === 'missing') {
      const why = (await builtNothing(host, ctx)) ? NOTHING_BUILT : file.why
      return gone() ? { state: 'stale' } : { state: 'missing', build, why }
    }
    if (file.state !== 'ok') return { state: 'none' }
    const read = boardIn(file.value)
    if ('why' in read) return { state: 'missing', build, why: read.why }
    found = { board: read.board, source }
  }
  const [first, ...others] = found.board.warnings
  if (first !== undefined) said.push(others.length ? `${first} And ${others.length} more of the board file could not be read.` : first)

  const [placement, circuit, problems] = await Promise.all([
    loadBuildFile(host, ctx, 'placement.json', 'json'),
    loadBuildFile(host, ctx, 'circuit.json', 'json'),
    host.builds.problems(ctx.project, ctx.item.id, build).catch(() => null)
  ])
  if (gone() || placement.state === 'stale' || circuit.state === 'stale') return { state: 'stale' }
  if (placement.state === 'missing') said.push(`${placement.why} No ratsnest is drawn.`)
  if (circuit.state === 'missing') said.push(`${circuit.why} The nets have no colours of their own.`)
  if (!problems) said.push(`The problems of build #${build} could not be read, so no pins are drawn.`)

  const rats = placement.state === 'ok' ? ratsIn(placement.value) : []
  return {
    state: 'ok',
    drawing: {
      build,
      ...found,
      // Over a route's copper, only what it left open is still to be joined.
      rats: open ? rats.filter(([, , net]) => open.has(net)) : rats,
      nets: circuit.state === 'ok' ? netsIn(circuit.value) : [],
      problems: problems ?? [],
      said
    }
  }
}
