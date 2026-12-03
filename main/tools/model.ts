// What the tools read of a build: the files of its folder (engine/README.md, "The build folder"), and the route its
// record says the copper is current for, which is in pino's storage.

import { readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import type { BuildRecord } from '@molda/sdk'
import type { BoardData, Finding } from '../kind'
import { readBoard, type Board } from './board/board'
import { type Circuit, circuitOf, type Placement, placementOf } from './circuit'

export interface Result {
  verdict: 'ok' | 'errors' | 'failed'
  findings: Finding[]
  /** How many findings the engine left out. */
  truncated: number
  placement: { score: number; crossings: number; length_mm: number } | null
}

export interface Routing {
  state: 'none' | 'running' | 'current' | 'stale'
  number: number | null
  /** The route's folder, from pino's storage. */
  route: string | null
  /** Of the route's copper on this build; null without one. */
  complete: boolean | null
  unrouted: number | null
  drc_errors: number | null
  copper_errors: number | null
}

export const dataOf = (record: BuildRecord): BoardData | undefined => record.data as BoardData | undefined
export const routingOf = (record: BuildRecord): Routing | null => (dataOf(record)?.routing as Routing | undefined | null) ?? null

const json = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'))
const orNull = <T>(value: Promise<T>): Promise<T | null> => value.catch(() => null)

/** The result as the build left it: without routing and the parts check, which the record keeps. Null when unread. */
export async function resultOf(out: string): Promise<Result | null> {
  const result = (await orNull(json(join(out, 'result.json')))) as Result | null
  return result && Array.isArray(result.findings) ? result : null
}

export const circuitIn = (out: string): Promise<Circuit | null> => orNull(json(join(out, 'circuit.json')).then(circuitOf))
export const placementIn = (out: string): Promise<Placement | null> => orNull(json(join(out, 'placement.json')).then(placementOf))

/** The folder of the route whose copper is current for this build; null for none. */
function currentRoute(store: string, record: BuildRecord): string | null {
  const routing = routingOf(record)
  if (routing?.state !== 'current' || typeof routing.route !== 'string') return null
  const folder = resolve(store, routing.route)
  return folder.startsWith(`${resolve(store)}${sep}`) ? folder : null
}

const boardAt = (folder: string): Promise<Board> => readFile(join(folder, 'board.kicad_pcb'), 'utf8').then(readBoard)

/** The board the tools measure: the routed one while its route is current, and the build's own otherwise. */
export async function boardOf(store: string, record: BuildRecord, out: string): Promise<{ board: Board; routed: boolean }> {
  const route = currentRoute(store, record)
  const routed = route === null ? null : await orNull(boardAt(join(route, 'filled')))
  if (routed) return { board: routed, routed: true }
  // The zones are filled when kicad-cli could fill them.
  return { board: (await orNull(boardAt(join(out, 'filled')))) ?? (await boardAt(out)), routed: false }
}

/** What the router and its checks said of the route that is current for this build. */
export async function routeFindings(store: string, record: BuildRecord): Promise<Finding[]> {
  const route = currentRoute(store, record)
  const said = route === null ? null : ((await orNull(json(join(route, 'route.json')))) as { findings?: Finding[] } | null)
  return Array.isArray(said?.findings) ? said.findings : []
}
