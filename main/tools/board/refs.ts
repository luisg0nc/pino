// The things of a board by their stable names, so that one can be found in any build: pino's `refs`, as far as the
// tools need it. Places are in the board frame.

import type { Circuit } from '../circuit'
import type { Board, Footprint, Pad, Track, Via, Zone } from './board'
import { toBoard } from './coords'
import { boxOf, type Pt } from './geom'
import type { HitItem } from './hit'

/** A thing on the board, by what stays the same from build to build. `at` (a zone's) is in the board frame. */
export type Target =
  | { kind: 'part'; ref: string }
  | { kind: 'pad'; ref: string; number: string }
  | { kind: 'net'; name: string }
  | { kind: 'track'; uuid: string }
  | { kind: 'via'; uuid: string }
  | { kind: 'zone'; uuid: string; at: Pt }

export function layerWords(layer: string): string {
  if (layer === 'F.Cu') return 'top copper'
  if (layer === 'B.Cu') return 'bottom copper'
  const inner = /^In(\d+)\.Cu$/.exec(layer)
  return inner ? `inner copper ${inner[1]}` : layer
}

const partOf = (board: Board, ref: string): Footprint | undefined => board.footprints.find((f) => f.ref === ref)

/** The pad of a part by its number: of several with one number (shields, thermal pads), the first with copper. */
function padOf(board: Board, ref: string, number: string): Pad | undefined {
  const same = partOf(board, ref)?.pads.filter((p) => p.number === number) ?? []
  return same.find((p) => p.copper.length > 0 && p.kind !== 'np_thru_hole') ?? same[0]
}

const netPads = (board: Board, name: string): Pad[] => board.footprints.flatMap((f) => f.pads.filter((p) => p.net === name))

/** The item on the board, or null: when it is gone, and for a net, which is no one item. */
export function findTarget(board: Board, t: Target): HitItem | null {
  switch (t.kind) {
    case 'part':
      return partOf(board, t.ref) ?? null
    case 'pad':
      return padOf(board, t.ref, t.number) ?? null
    case 'track':
      return board.tracks.find((x) => x.uuid === t.uuid) ?? null
    case 'via':
      return board.vias.find((x) => x.uuid === t.uuid) ?? null
    case 'zone':
      return board.zones.find((x) => x.uuid === t.uuid) ?? null
    case 'net':
      return null
  }
}

/** Whether the board still has what the target names. */
export const hasTarget = (board: Board, t: Target): boolean => (t.kind === 'net' ? board.nets.includes(t.name) : findTarget(board, t) !== null)

/** The item's place in the board frame: a part's own origin, the middle of a track, a net's pads. Null when it is gone. */
export function centreOf(board: Board, t: Target): Pt | null {
  if (t.kind === 'net') {
    const pads = netPads(board, t.name)
    if (!pads.length) return null
    const box = boxOf(pads.map((p) => p.center))
    return toBoard({ x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 })
  }
  const item = findTarget(board, t)
  if (!item) return null
  switch (item.type) {
    case 'footprint':
    case 'via':
      return toBoard(item.pos)
    case 'pad':
      return toBoard(item.center)
    case 'track':
      return toBoard(item.mid ?? { x: (item.a.x + item.b.x) / 2, y: (item.a.y + item.b.y) / 2 })
    case 'zone':
      return (t as Extract<Target, { kind: 'zone' }>).at
  }
}

/** A pin's name where the symbol gives one: not `~`, and not its number again. */
function pinName(circuit: Circuit | null, ref: string, number: string, fromFile = ''): string {
  const named = circuit?.parts.find((p) => p.ref === ref)?.pins.find((p) => p.number === number)?.name ?? fromFile
  return named === '~' || named === number ? '' : named
}

/** The pins of a net as [ref, number], in the circuit's order, else as the board file has them. */
export function netMembers(board: Board, circuit: Circuit | null, name: string): Array<{ ref: string; number: string; pin: string }> {
  const listed = circuit?.nets.find((n) => n.name === name)?.pins
  if (listed) return listed.map(([ref, number]) => ({ ref, number, pin: pinName(circuit, ref, number) }))
  const seen = new Set<string>()
  return netPads(board, name)
    .filter((p) => p.copper.length > 0 && !seen.has(`${p.fp.ref}.${p.number}`) && seen.add(`${p.fp.ref}.${p.number}`))
    .map((p) => ({ ref: p.fp.ref, number: p.number, pin: pinName(circuit, p.fp.ref, p.number, p.pinName) }))
}

/** The few words a chip or a tab shows for a target. */
export function shortLabel(board: Board, t: Target): string {
  switch (t.kind) {
    case 'part':
      return t.ref
    case 'pad':
      return `${t.ref}.${t.number}`
    case 'net':
      return t.name
    default: {
      const item = findTarget(board, t) as Track | Via | Zone | null
      return item?.net ? `${t.kind} ${item.net}` : t.kind
    }
  }
}
