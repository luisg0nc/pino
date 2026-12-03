// The board sorted into what is drawn in one go: batches by layer, net, kind and width, with no DOM, so that a frame is
// a transform and a few hundred fills and strokes (draw.ts). Ported from pino at 1f9cdc7
// (app/src/renderer/board/scene.ts), without its stale copper and the order a route's copper arrived in; keep-outs are
// batched here too, which pino did not draw.

import { dist, type Pt } from './geom'
import { shapePoints, type Board, type Pad, type Shape, type Track } from './parse'

export type Prim =
  | { p: 'pad'; pad: Pad }
  | { p: 'track'; track: Track }
  | { p: 'circle'; c: Pt; r: number }
  | { p: 'poly'; pts: Pt[] }
  | { p: 'shape'; shape: Shape }
  | { p: 'hole'; pad: Pad }

export interface Batch {
  layer: string
  net: string
  kind: 'pad' | 'track' | 'via' | 'zone' | 'keepout' | 'silk' | 'edge' | 'hole'
  /** The stroke's width in mm, or 0 for what is filled. */
  width: number
  /** A pad that goes through the board: drawn once, over the layers. */
  through: boolean
  items: Prim[]
}

export function bakeBatches(board: Board): Batch[] {
  const batches = new Map<string, Batch>()
  const add = (item: Prim, at: Pick<Batch, 'layer' | 'kind'> & Partial<Batch>): void => {
    const batch = { net: '', width: 0, through: false, ...at }
    const key = `${batch.layer}|${batch.net}|${batch.kind}|${batch.width}|${batch.through}`
    const held = batches.get(key)
    if (held) held.items.push(item)
    else batches.set(key, { ...batch, items: [item] })
  }

  for (const zone of board.zones) {
    if (zone.keepout) {
      for (const layer of zone.layers) add({ p: 'poly', pts: zone.outline }, { layer, kind: 'keepout' })
      continue
    }
    // A teardrop is copper like the track it eases into its pad, not a pour to hatch.
    const kind = zone.teardrop ? 'track' : 'zone'
    for (const fill of zone.fills) add({ p: 'poly', pts: fill.pts }, { layer: fill.layer, net: zone.net, kind })
  }
  for (const track of board.tracks) {
    add({ p: 'track', track }, { layer: track.layer, net: track.net, kind: 'track', width: track.w })
  }
  for (const footprint of board.footprints) {
    for (const pad of footprint.pads) {
      if (pad.drill) add({ p: 'hole', pad }, { layer: 'Edge.Cuts', kind: 'hole', through: pad.kind !== 'np_thru_hole' })
      if (pad.kind === 'np_thru_hole' || !pad.copper.length) continue
      add({ p: 'pad', pad }, { layer: pad.copper[0]!, net: pad.net, kind: 'pad', through: pad.copper.length > 1 })
      for (const shape of pad.prims) {
        if (shape.w > 0) add({ p: 'shape', shape }, { layer: pad.copper[0]!, net: pad.net, kind: 'track', width: shape.w })
      }
    }
  }
  for (const via of board.vias) {
    add({ p: 'circle', c: via.pos, r: via.size / 2 }, { layer: via.span[0] ?? 'F.Cu', net: via.net, kind: 'via' })
    // A via's hole carries the via's size as its batch's width, to tell it from a pad's.
    add({ p: 'circle', c: via.pos, r: via.drill / 2 }, { layer: 'Edge.Cuts', kind: 'hole', width: via.size })
  }
  for (const { layer, shape } of [...board.graphics, ...board.footprints.flatMap((f) => f.graphics)]) {
    const filled = (shape.k === 'poly' || shape.k === 'circle') && shape.fill
    if (layer.endsWith('.SilkS')) {
      if (filled) add({ p: 'shape', shape }, { layer, kind: 'silk' })
      if (shape.w > 0) add({ p: 'shape', shape }, { layer, kind: 'silk', width: shape.w })
    } else if (layer === 'Edge.Cuts') {
      add({ p: 'shape', shape }, { layer, kind: 'edge', width: shape.w || 0.1 })
    }
  }
  return [...batches.values()]
}

/**
 * The edges of a fill that are its outline. KiCad keeps a pour with holes as one polygon, joined to each hole by a slit
 * that is walked out and back: filled, a slit is nothing, but stroked it would be a line across the pour.
 */
export function outlineEdges(pts: readonly Pt[]): Array<[Pt, Pt]> {
  const key = (a: Pt, b: Pt): string => `${a.x},${a.y} ${b.x},${b.y}`
  const edges = pts.map((p, i): [Pt, Pt] => [p, pts[(i + 1) % pts.length]!])
  const walked = new Set(edges.map(([a, b]) => key(a, b)))
  return edges.filter(([a, b]) => !walked.has(key(b, a)))
}

/** The edge cuts chained into closed loops: the outline, and any slot cut inside it. */
export function edgeLoops(board: Board): Pt[][] {
  const runs: Pt[][] = []
  const loops: Pt[][] = []
  for (const { layer, shape } of [...board.graphics, ...board.footprints.flatMap((f) => f.graphics)]) {
    if (layer !== 'Edge.Cuts') continue
    if (shape.k === 'poly') loops.push(shape.pts)
    else if (shape.k === 'circle') {
      loops.push(Array.from({ length: 64 }, (_, i) => ({ x: shape.c.x + shape.r * Math.cos((i * Math.PI) / 32), y: shape.c.y + shape.r * Math.sin((i * Math.PI) / 32) })))
    } else runs.push(shapePoints(shape))
  }
  while (runs.length) {
    const loop = [...runs.shift()!]
    while (runs.length) {
      const end = loop[loop.length - 1]!
      if (dist(end, loop[0]!) < 0.005) break
      let best = { i: 0, d: Infinity, reversed: false }
      runs.forEach((run, i) => {
        const head = dist(run[0]!, end)
        const tail = dist(run[run.length - 1]!, end)
        if (head < best.d) best = { i, d: head, reversed: false }
        if (tail < best.d) best = { i, d: tail, reversed: true }
      })
      const [run] = runs.splice(best.i, 1)
      loop.push(...(best.reversed ? [...run!].reverse() : run!).slice(best.d < 0.005 ? 1 : 0))
    }
    if (loop.length > 2 && dist(loop[0]!, loop[loop.length - 1]!) < 0.005) loop.pop()
    loops.push(loop)
  }
  return loops
}
