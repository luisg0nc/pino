// Ported from pino at 1f9cdc7 (app/src/shared/board/hit.ts). Hit testing on the exact geometry, in the board file's
// frame, behind a uniform grid, so that a pointer that moves asks only about what lies under it.

import { padDistance, trackDistance } from './distance'
import { dist, emptyBox, grow, inPoly, type BBox, type Pt } from './geom'
import type { Board, Footprint, Pad, Track, Via, Zone } from './parse'

/** What can be hit. */
export type HitItem = Pad | Track | Via | Zone | Footprint
export type Hit = { target: HitItem; layer: string; d: number; fill?: number }

const CELL = 1 // mm
type Entry = { box: BBox; target: HitItem; fill?: number }

export class Index {
  private cells = new Map<number, Entry[]>()
  /** Zones and all that spans many cells. */
  private big: Entry[] = []

  constructor(board: Board) {
    for (const f of board.footprints) {
      this.insert({ box: f.box, target: f })
      for (const p of f.pads) if (p.copper.length && p.kind !== 'np_thru_hole') this.insert({ box: p.box, target: p })
    }
    for (const t of board.tracks) this.insert({ box: t.box, target: t })
    for (const v of board.vias) this.insert({ box: v.box, target: v })
    // A teardrop is never hit: a click there is its pad or its track.
    for (const z of board.zones) if (!z.teardrop) z.fills.forEach((f, i) => this.insert({ box: f.box, target: z, fill: i }))
  }

  private key = (i: number, j: number): number => (i + 20000) * 100000 + (j + 20000)

  private insert(entry: Entry): void {
    const b = entry.box
    const [i0, i1, j0, j1] = [b.x0, b.x1, b.y0, b.y1].map((v) => Math.floor(v / CELL)) as [number, number, number, number]
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > 64) {
      this.big.push(entry)
      return
    }
    for (let i = i0; i <= i1; i++) {
      for (let j = j0; j <= j1; j++) {
        const key = this.key(i, j)
        const list = this.cells.get(key)
        if (list) list.push(entry)
        else this.cells.set(key, [entry])
      }
    }
  }

  query(box: BBox): Entry[] {
    const out = new Set<Entry>()
    for (let i = Math.floor(box.x0 / CELL); i <= Math.floor(box.x1 / CELL); i++) {
      for (let j = Math.floor(box.y0 / CELL); j <= Math.floor(box.y1 / CELL); j++) {
        for (const e of this.cells.get(this.key(i, j)) ?? []) out.add(e)
      }
    }
    for (const e of this.big) out.add(e)
    return [...out].filter((e) => e.box.x0 <= box.x1 && e.box.x1 >= box.x0 && e.box.y0 <= box.y1 && e.box.y1 >= box.y0)
  }
}

const KIND_RANK = { pad: 0, via: 1, track: 2, footprint: 3, zone: 4 } as const

export type HitOpts = { visible: Set<string>; active: string; tol: number }

/**
 * All that is under the point, best first. An exact hit beats a near miss; then copper on the layer looked at beats
 * copper hidden under it; then a pad, a via, a track, a part and a pour.
 */
export function hitTest(index: Index, p: Pt, o: HitOpts): Hit[] {
  const box = emptyBox()
  grow(box, p, o.tol)
  const pick = (layers: string[]): string | undefined =>
    layers.includes(o.active) && o.visible.has(o.active) ? o.active : layers.find((l) => o.visible.has(l))
  const hits: Hit[] = []
  for (const e of index.query(box)) {
    const t = e.target
    if (t.type === 'pad') {
      const layer = pick(t.copper)
      if (!layer) continue
      const d = padDistance(t, p)
      if (d <= o.tol) hits.push({ target: t, layer, d })
    } else if (t.type === 'via') {
      const layer = pick(t.span)
      if (!layer) continue
      const d = dist(p, t.pos) - t.size / 2
      if (d <= o.tol) hits.push({ target: t, layer, d })
    } else if (t.type === 'track') {
      if (!o.visible.has(t.layer)) continue
      const d = trackDistance(t, p)
      if (d <= o.tol) hits.push({ target: t, layer: t.layer, d })
    } else if (t.type === 'zone') {
      const f = t.fills[e.fill!]!
      if (o.visible.has(f.layer) && inPoly(p, f.pts)) hits.push({ target: t, layer: f.layer, d: 0, fill: e.fill })
    } else if (t.outline.length && o.visible.has(`${t.side}.Cu`) && inPoly(p, t.outline)) {
      hits.push({ target: t, layer: `${t.side}.Cu`, d: 0 })
    }
  }
  const rank = (h: Hit): number => KIND_RANK[h.target.type]
  const area = (h: Hit): number => (h.target.box.x1 - h.target.box.x0) * (h.target.box.y1 - h.target.box.y0)
  const hidden = (h: Hit): number => Number(h.layer !== o.active && h.target.type !== 'footprint')
  return hits.sort((a, b) => Number(a.d > 0) - Number(b.d > 0) || hidden(a) - hidden(b) || rank(a) - rank(b) || a.d - b.d || area(a) - area(b))
}

/** What a click takes: the best hit, or, when the same place is clicked again, the one after what was taken. */
export function nextHit(hits: Hit[], previous: HitItem | null): Hit | null {
  const i = previous ? hits.findIndex((h) => h.target === previous) : -1
  return hits[(i + 1) % hits.length] ?? null
}
