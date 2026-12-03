// The board on a canvas, as a technical drawing: the paper, the pours as section hatching, copper layer by layer with
// the one looked at on top, through pads and vias, holes, the silk of the side in front, the keep-outs, the edge, and
// the ratsnest over all of it. And, on the canvas over it, what is picked out. Ported from pino at 1f9cdc7
// (app/src/renderer/board/draw.ts, drawTarget.ts, style.ts and netColours.ts), without its stale copper and the route
// drawn in as it lands. All of a board's paths are baked once, so that a frame builds none.

import type { PinoColours } from '../colours'
import type { BoardLook } from '../viewState'
import { fit } from '../viewport'
import { bakeBatches, edgeLoops, outlineEdges, type Batch, type Prim } from './batches'
import type { BBox, Pt } from './geom'
import { naturalCompare } from './nets'
import { padPolygons } from './outlines'
import type { Board, Pad, Shape, Track } from './parse'
import { padsOf, partOf, type Target } from './refs'

/** Screen CSS px = scale * (board file mm) + t. */
export interface Transform {
  scale: number
  tx: number
  ty: number
}

export interface DrawOpts extends BoardLook {
  /** The copper layers on show. */
  layers: string[]
  /** The colour a net takes while net colours are on. */
  netColourOf?: (net: string) => string | null
}

export interface BoardScene {
  board: Board
  batches: Batch[]
  paths: Map<Batch, Path2D>
  outline: Path2D
  /** The board has edge cuts, so what is drawn is clipped to them. */
  edged: boolean
  /** The outline of each batch of pours, without the slits their fills are cut with. */
  rims: Map<Batch, Path2D>
}

/** A ratsnest's line, in the board file's frame, with its net. */
export type Rat = [Pt, Pt, string]

export interface Rats {
  lines: Path2D
  ends: Path2D
}

function addPoly(path: Path2D, pts: readonly Pt[]): void {
  pts.forEach((p, i) => (i ? path.lineTo(p.x, p.y) : path.moveTo(p.x, p.y)))
  path.closePath()
}

function addCircle(path: Path2D, c: Pt, r: number): void {
  path.moveTo(c.x + r, c.y)
  path.arc(c.x, c.y, r, 0, 2 * Math.PI)
}

function addShape(path: Path2D, shape: Shape): void {
  if (shape.k === 'line') {
    path.moveTo(shape.a.x, shape.a.y)
    path.lineTo(shape.b.x, shape.b.y)
  } else if (shape.k === 'arc') {
    path.moveTo(shape.s.x, shape.s.y)
    path.arc(shape.arc.c.x, shape.arc.c.y, shape.arc.r, shape.arc.a0, shape.arc.a0 + shape.arc.sweep, shape.arc.sweep < 0)
  } else if (shape.k === 'circle') addCircle(path, shape.c, shape.r)
  else addPoly(path, shape.pts)
}

function addTrack(path: Path2D, t: Track): void {
  path.moveTo(t.a.x, t.a.y)
  if (t.arc) path.arc(t.arc.c.x, t.arc.c.y, t.arc.r, t.arc.a0, t.arc.a0 + t.arc.sweep, t.arc.sweep < 0)
  else path.lineTo(t.b.x, t.b.y)
}

const addPad = (path: Path2D, pad: Pad): void => {
  for (const pts of padPolygons(pad)) addPoly(path, pts)
}

function addPrim(path: Path2D, prim: Prim): void {
  if (prim.p === 'pad') addPad(path, prim.pad)
  else if (prim.p === 'track') addTrack(path, prim.track)
  else if (prim.p === 'shape') addShape(path, prim.shape)
  else if (prim.p === 'poly') addPoly(path, prim.pts)
  else if (prim.p === 'circle') addCircle(path, prim.c, prim.r)
  else {
    const { pos, angle, drill } = prim.pad
    const hole = new Path2D()
    hole.roundRect(-drill!.w / 2, -drill!.h / 2, drill!.w, drill!.h, Math.min(drill!.w, drill!.h) / 2)
    path.addPath(hole, new DOMMatrix().translate(pos.x, pos.y).rotate(-angle))
  }
}

/** The board's batches as paths, baked once for a build. */
export function toPaths(board: Board): BoardScene {
  const batches = bakeBatches(board)
  const paths = new Map<Batch, Path2D>()
  const rims = new Map<Batch, Path2D>()
  for (const batch of batches) {
    const path = new Path2D()
    for (const item of batch.items) addPrim(path, item)
    paths.set(batch, path)
    if (batch.kind !== 'zone') continue
    const rim = new Path2D()
    for (const item of batch.items) {
      if (item.p !== 'poly') continue
      for (const [a, b] of outlineEdges(item.pts)) {
        rim.moveTo(a.x, a.y)
        rim.lineTo(b.x, b.y)
      }
    }
    rims.set(batch, rim)
  }
  const outline = new Path2D()
  const loops = edgeLoops(board)
  for (const loop of loops) addPoly(outline, loop)
  return { board, batches, paths, outline, edged: loops.length > 0, rims }
}

/** The ratsnest as two paths: its lines, and a dot at each end of each. */
export function bakeRats(rats: readonly Rat[]): Rats {
  const lines = new Path2D()
  const ends = new Path2D()
  for (const [a, b] of rats) {
    lines.moveTo(a.x, a.y)
    lines.lineTo(b.x, b.y)
    for (const end of [a, b]) {
      // A line of next to no length with round caps is a dot. One of none at all is not drawn.
      ends.moveTo(end.x, end.y)
      ends.lineTo(end.x + 1e-4, end.y)
    }
  }
  return { lines, ends }
}

/** `keep` of the colour, the rest the other. */
export const mix = (colour: string, other: string, keep: number): string => `color-mix(in srgb, ${colour} ${Math.round(keep * 100)}%, ${other})`

export interface CopperAt {
  /** On the layer being looked at. */
  active: boolean
  /** A pad through the board. */
  through: boolean
  net: string
  netColours: boolean
}

/**
 * Graphite on the layer looked at, a pencil tone on the others; a pad through the board is always graphite; a net's
 * own colour replaces the graphite only while net colours are on.
 */
export function copperColour(o: CopperAt, c: PinoColours, netColourOf: (net: string) => string | null): string {
  return o.through ? c.cu : !o.active ? c.cuFar : (o.netColours && netColourOf(o.net)) || c.cu
}

/**
 * A net's colour while net colours are on, by its kind in the circuit: each signal and each supply takes the colour of
 * its place among its kind's in natural order, and ground the ratsnest's. Null for a net the circuit does not have.
 */
export function netColourFor(nets: ReadonlyArray<{ name: string; kind: string }>, colours: PinoColours): (net: string) => string | null {
  const given = new Map<string, string>()
  const share = (kind: string, from: readonly string[]): void => {
    nets
      .filter((n) => n.kind === kind)
      .map((n) => n.name)
      .sort(naturalCompare)
      .forEach((name, i) => given.set(name, from[i % from.length]!))
  }
  share('signal', colours.signals)
  share('supply', colours.supplies)
  for (const net of nets) if (net.kind === 'gnd') given.set(net.name, colours.rat)
  return (net) => given.get(net) ?? null
}

const HATCH_GAP = 6 // px on screen, whatever the zoom
const patterns = new Map<string, CanvasPattern>()

/** Section hatching: 1 px lines at 45 degrees, 6 px apart on the screen. */
function hatching(ctx: CanvasRenderingContext2D, colour: string, view: Transform, dpr: number): CanvasPattern | string {
  const key = `${colour}|${dpr}`
  let pattern = patterns.get(key)
  if (!pattern) {
    const gap = Math.round(HATCH_GAP * dpr)
    const size = gap * 4
    const tile = new OffscreenCanvas(size, size)
    const g = tile.getContext('2d')!
    g.strokeStyle = colour
    g.lineWidth = dpr
    for (let k = -size; k <= 2 * size; k += gap) {
      g.beginPath()
      g.moveTo(k, size)
      g.lineTo(k + size, 0)
      g.stroke()
    }
    const made = ctx.createPattern(tile, 'repeat')
    if (!made) return 'transparent'
    patterns.set(key, (pattern = made))
  }
  pattern.setTransform(new DOMMatrix().scale(1 / (view.scale * dpr)))
  return pattern
}

/** The copper layer looked at: the one chosen, or the board's first where it does not have that one. */
export const activeLayer = (board: Board, chosen: string): string => (board.copper.includes(chosen) ? chosen : (board.copper[0] ?? chosen))

/** The least a framed box spans, mm, so that one pad or point is seen with what is round it. */
const LEAST_FRAMED = 8

/** The transform that frames what was shown: the box, with room round it. */
export function frameBox(box: BBox, w: number, h: number): Transform {
  const grow = (a: number, b: number): [number, number] => {
    const more = Math.max(0, LEAST_FRAMED - (b - a)) / 2
    return [a - more, b + more]
  }
  const [x0, x1] = grow(box.x0, box.x1)
  const [y0, y1] = grow(box.y0, box.y1)
  const roomy = { x0: x0 - (x1 - x0) * 0.1, x1: x1 + (x1 - x0) * 0.1, y0: y0 - (y1 - y0) * 0.1, y1: y1 + (y1 - y0) * 0.1 }
  return fit(roomy, w, h)
}

/** Sets the canvas to the board file's own millimetres, and returns one CSS px in them. */
export function toBoardSpace(ctx: CanvasRenderingContext2D, view: Transform, dpr: number): number {
  ctx.setTransform(view.scale * dpr, 0, 0, view.scale * dpr, view.tx * dpr, view.ty * dpr)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  return 1 / view.scale
}

/** One frame of the board. What lies outside it is left clear. */
export function drawBoard(
  ctx: CanvasRenderingContext2D,
  scene: BoardScene,
  view: Transform,
  dpr: number,
  opts: DrawOpts,
  colours: PinoColours,
  rats: Rats | null
): void {
  const netColourOf = opts.netColourOf ?? (() => null)
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
  const px = toBoardSpace(ctx, view, dpr)

  ctx.fillStyle = colours.paper
  ctx.fill(scene.outline, 'evenodd')
  ctx.save()
  // A board with no edge has nothing to clip by.
  if (scene.edged) ctx.clip(scene.outline, 'evenodd')

  const toneOf = (batch: Batch, active: boolean): string =>
    copperColour({ active, through: batch.through, net: batch.net, netColours: opts.netColours }, colours, netColourOf)
  const paint = (batch: Batch, colour: string, least = 0): void => {
    const path = scene.paths.get(batch)!
    if (batch.width > 0) {
      ctx.strokeStyle = colour
      ctx.lineWidth = Math.max(batch.width, least)
      ctx.stroke(path)
    } else {
      ctx.fillStyle = colour
      ctx.fill(path, 'nonzero')
    }
  }

  // Bottom-most first, the layer looked at last.
  const order = [...scene.board.copper].reverse().filter((l) => opts.layers.includes(l) && l !== opts.active)
  if (opts.layers.includes(opts.active)) order.push(opts.active)
  for (const layer of order) {
    const active = layer === opts.active
    if (opts.pours) {
      for (const batch of scene.batches) {
        if (batch.kind !== 'zone' || batch.layer !== layer) continue
        ctx.fillStyle = hatching(ctx, active ? colours.hatch : colours.hatchFar, view, dpr)
        ctx.fill(scene.paths.get(batch)!, 'nonzero')
        if (active) {
          ctx.strokeStyle = mix(colours.cu, colours.paper, 0.35)
          ctx.lineWidth = px
          ctx.stroke(scene.rims.get(batch)!)
        }
      }
    }
    for (const batch of scene.batches) {
      if (batch.layer === layer && !batch.through && batch.kind === 'track') paint(batch, toneOf(batch, active), 0.8 * px)
    }
    // Pads over the tracks of their layer.
    for (const batch of scene.batches) {
      if (batch.layer === layer && !batch.through && batch.kind === 'pad') paint(batch, toneOf(batch, active))
    }
  }
  for (const batch of scene.batches) {
    if (batch.kind === 'pad' && batch.through) paint(batch, toneOf(batch, true))
  }
  // A via is a paper disc with a ring, and its hole a dot of ink.
  for (const batch of scene.batches) {
    if (batch.kind !== 'via') continue
    const path = scene.paths.get(batch)!
    ctx.fillStyle = colours.paper
    ctx.fill(path)
    ctx.strokeStyle = toneOf(batch, true)
    ctx.lineWidth = 1.3 * px
    ctx.stroke(path)
  }
  for (const batch of scene.batches) {
    if (batch.kind !== 'hole') continue
    const path = scene.paths.get(batch)!
    ctx.fillStyle = batch.width > 0 ? colours.cu : colours.paper
    ctx.fill(path)
    if (batch.width === 0 && !batch.through) {
      ctx.strokeStyle = colours.cu
      ctx.lineWidth = px
      ctx.stroke(path)
    }
  }
  // The silk of the side in front: the top's while a layer other than the bottom is looked at.
  if (opts.silk) {
    const side = opts.active === 'B.Cu' ? 'B.SilkS' : 'F.SilkS'
    for (const batch of scene.batches) {
      if (batch.kind === 'silk' && batch.layer === side) paint(batch, colours.silk, px)
    }
  }
  ctx.restore()

  // A keep-out of the layer looked at: a dashed edge. It may reach past the board, as an antenna's does.
  for (const batch of scene.batches) {
    if (batch.kind !== 'keepout' || batch.layer !== opts.active) continue
    ctx.setLineDash([5 * px, 3 * px])
    ctx.strokeStyle = colours.rat
    ctx.lineWidth = px
    ctx.stroke(scene.paths.get(batch)!)
    ctx.setLineDash([])
  }

  ctx.strokeStyle = colours.cu
  ctx.lineWidth = 1.4 * px
  ctx.stroke(scene.outline)

  if (opts.ratsnest && rats) {
    ctx.strokeStyle = colours.rat
    ctx.setLineDash([4 * px, 3 * px])
    ctx.lineWidth = 1.3 * px
    ctx.stroke(rats.lines)
    ctx.setLineDash([])
    ctx.lineWidth = 4 * px
    ctx.stroke(rats.ends)
  }
}

/** What is picked out, as paths baked once for what is picked. */
export interface Highlight {
  /** The outlines of parts. */
  areas: Path2D | null
  pads: Path2D | null
  /** Tracks and vias, one path to a width, in mm. */
  lines: Array<{ width: number; path: Path2D }>
}

export function bakeHighlight(board: Board, targets: readonly Target[]): Highlight {
  const out: Highlight = { areas: null, pads: null, lines: [] }
  const pad = (one: Pad): void => addPad((out.pads ??= new Path2D()), one)
  const lines = new Map<number, Path2D>()
  const line = (width: number): Path2D => {
    let path = lines.get(width)
    if (!path) {
      lines.set(width, (path = new Path2D()))
      out.lines.push({ width, path })
    }
    return path
  }
  for (const target of targets) {
    if (target.kind === 'part') {
      const part = partOf(board, target.ref)
      if (part?.outline.length) addPoly((out.areas ??= new Path2D()), part.outline)
    } else if (target.kind === 'pad') {
      padsOf(board, target.ref, target.number).forEach(pad)
    } else {
      for (const t of board.tracks) if (t.net === target.name) addTrack(line(t.w), t)
      for (const v of board.vias) {
        if (v.net !== target.name) continue
        const path = line(v.size)
        path.moveTo(v.pos.x, v.pos.y)
        path.lineTo(v.pos.x + 1e-4, v.pos.y)
      }
      for (const f of board.footprints) for (const p of f.pads) if (p.net === target.name && p.copper.length) pad(p)
    }
  }
  return out
}

/**
 * Draws what is picked out, on the board's space (`toBoardSpace`). What is shown is the accent's: bands and areas
 * filled with it, an ink edge round them, as the yellow reads only as a fill. What the person picked is in their
 * violet, cased in the paper. All of one edge is drawn before all of what it is round, so that they do not cross.
 */
export function drawHighlight(ctx: CanvasRenderingContext2D, marked: Highlight, tone: 'shown' | 'selected', colours: PinoColours, px: number): void {
  const shown = tone === 'shown'
  const colour = shown ? colours.accent : colours.userMark
  const edge = shown ? colours.ink : colours.paper
  /** How much wider than the copper a track's band is, and its edge. */
  const [band, rim] = shown ? [5 * px, 7 * px] : [0, 2.4 * px]
  const wide = (width: number): number => Math.max(width, 2 * px)
  const ring = shown ? 4 * px : 2 * px
  const stroke = (path: Path2D, style: string, width: number): void => {
    ctx.strokeStyle = style
    ctx.lineWidth = width
    ctx.stroke(path)
  }
  const shapes = [marked.areas, marked.pads].filter((path): path is Path2D => path !== null)
  for (const path of shapes) stroke(path, edge, ring + 2.4 * px)
  for (const { width, path } of marked.lines) stroke(path, edge, wide(width) + rim)
  for (const { width, path } of marked.lines) stroke(path, colour, wide(width) + band)
  for (const path of shapes) {
    stroke(path, colour, ring)
    ctx.globalAlpha = path === marked.areas ? (shown ? 0.3 : 0.12) : shown ? 0.75 : 0.35
    ctx.fillStyle = colour
    ctx.fill(path, 'nonzero')
    ctx.globalAlpha = 1
  }
}

/** How far outside a part's box the frame of one that Compare marks stands, mm. */
const COMPARED_ROOM = 0.6

/** The frames round the parts Compare marks, as one path. */
export function bakeFrames(boxes: readonly BBox[]): Path2D | null {
  if (!boxes.length) return null
  const path = new Path2D()
  for (const { x0, y0, x1, y1 } of boxes) {
    const [l, t, r, b] = [x0 - COMPARED_ROOM, y0 - COMPARED_ROOM, x1 + COMPARED_ROOM, y1 + COMPARED_ROOM]
    addPoly(path, [{ x: l, y: t }, { x: r, y: t }, { x: r, y: b }, { x: l, y: b }])
  }
  return path
}

/**
 * What Compare marks: a dashed frame of ink, cased in the paper so that it reads over copper. Not the accent, which is
 * for what Claude shows, nor the violet of what the person picked.
 */
export function drawCompared(ctx: CanvasRenderingContext2D, frames: Path2D, colours: PinoColours, px: number): void {
  ctx.strokeStyle = colours.paper
  ctx.lineWidth = 5 * px
  ctx.stroke(frames)
  ctx.setLineDash([6 * px, 3 * px])
  ctx.strokeStyle = colours.ink
  ctx.lineWidth = 2 * px
  ctx.stroke(frames)
  ctx.setLineDash([])
}

/** A place that was shown, such as a problem's: a ring of the accent with ink round it. */
export function drawPlace(ctx: CanvasRenderingContext2D, at: Pt, colours: PinoColours, px: number): void {
  const path = new Path2D()
  addCircle(path, at, 12 * px)
  ctx.strokeStyle = colours.ink
  ctx.lineWidth = 8 * px
  ctx.stroke(path)
  ctx.strokeStyle = colours.accent
  ctx.lineWidth = 5 * px
  ctx.stroke(path)
}
