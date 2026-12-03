// Ported from pino at 1f9cdc7 (the distances of app/src/shared/board/hit.ts): how far a point is from a thing's copper,
// on its exact geometry, in the board file's frame. The nets and the hit test both measure with these.

import { dist, distToArc, distToPoly, distToSeg, inPoly, rotate, sub, type Pt } from './geom'
import type { Pad, Shape, Track } from './parse'

/** The signed distance to a rounded box, negative inside. */
function sdRoundBox(p: Pt, hw: number, hh: number, r: number): number {
  const qx = Math.abs(p.x) - hw + r
  const qy = Math.abs(p.y) - hh + r
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r
}

export function shapeDistance(p: Pt, s: Shape): number {
  if (s.k === 'line') return distToSeg(p, s.a, s.b) - s.w / 2
  if (s.k === 'arc') return distToArc(p, s.arc, s.s, s.e) - s.w / 2
  if (s.k === 'circle') {
    const d = dist(p, s.c)
    return s.fill ? d - s.r - s.w / 2 : Math.abs(d - s.r) - s.w / 2
  }
  const edge = distToPoly(p, s.pts)
  return s.fill && inPoly(p, s.pts) ? -edge : edge - s.w / 2
}

/** At most 0: the point is on the pad's copper. More: how far from it. */
export function padDistance(pad: Pad, p: Pt): number {
  const q = rotate(sub(p, pad.center), -pad.angle)
  const { w, h } = pad
  const shape = pad.shape === 'custom' ? pad.anchor : pad.shape
  let d: number
  if (shape === 'circle') d = Math.hypot(q.x, q.y) - w / 2
  else if (shape === 'oval') d = sdRoundBox(q, w / 2, h / 2, Math.min(w, h) / 2)
  else if (shape === 'roundrect') {
    d = sdRoundBox(q, w / 2, h / 2, pad.rratio * Math.min(w, h))
    // A listed corner is chamfered instead of rounded; a ratio of 0 leaves it square.
    const c = pad.chamfer * Math.min(w, h)
    for (const name of pad.chamferCorners) {
      const sx = name.endsWith('left') ? -1 : 1
      const sy = name.startsWith('top') ? -1 : 1
      if (q.x * sx <= 0 || q.y * sy <= 0) continue
      const cut = (q.x * sx - w / 2 + (q.y * sy - h / 2) + c) / Math.SQRT2
      d = Math.max(sdRoundBox(q, w / 2, h / 2, 0), c > 0 ? cut : -Infinity)
    }
  } else if (shape === 'trapezoid') {
    const dx = pad.delta.y / 2
    const dy = pad.delta.x / 2
    const poly = [
      { x: -w / 2 - dx, y: h / 2 + dy },
      { x: -w / 2 + dx, y: -h / 2 - dy },
      { x: w / 2 - dx, y: -h / 2 + dy },
      { x: w / 2 + dx, y: h / 2 - dy }
    ]
    d = (inPoly(q, poly) ? -1 : 1) * distToPoly(q, poly)
  } else d = sdRoundBox(q, w / 2, h / 2, 0)
  for (const s of pad.prims) d = Math.min(d, shapeDistance(p, s))
  return d
}

export const trackDistance = (t: Track, p: Pt): number => (t.arc ? distToArc(p, t.arc, t.a, t.b) : distToSeg(p, t.a, t.b)) - t.w / 2
