// The marks on a view of pino's: which of the item's it draws, where, the anchor of a new one, and their chips, in the
// page and in a picture. A mark's data is `{x, y, layer?, ref?}` in the view's own millimetres. The chips are after
// pino's at 1f9cdc7 (app/src/renderer/board/marks/): in the person's violet or Claude's orange. Both views use this.

import type { Mark, MarkAnchor, Ref } from '@molda/sdk'
import type { PinoColours } from '../colours'
import type { Pt } from './geom'
import { placeOf, type Place } from './pins'

export interface PlacedMark extends Place {
  mark: Mark
}

/** The open marks of the view `view`, `<item>/<view id>`. One whose data is no place, as an older file's, is left out. */
export function viewMarks(marks: readonly Mark[], view: string): PlacedMark[] {
  return marks.flatMap((mark) => {
    if (mark.status === 'resolved' || mark.anchor.in !== 'view' || mark.anchor.view !== view) return []
    const place = placeOf(mark.anchor.data)
    return place ? [{ mark, ...place }] : []
  })
}

const rounded = (v: number): number => Math.round(v * 1e4) / 1e4 || 0

/** The anchor of a new mark at a place, with the ref of what is there, if anything is. */
export function markAnchor(view: string, { x, y, layer }: Place, ref: Ref | null): MarkAnchor {
  return { in: 'view', view, data: { x: rounded(x), y: rounded(y), ...(layer === undefined ? {} : { layer }), ...(ref === null ? {} : { ref }) } }
}

/** A mark and where its place is now, in pixels. */
export interface Chip {
  mark: Mark
  at: Pt
}

const CSS = `
.pino-marks {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}
.pino-mark {
  position: absolute;
  left: 3px;
  top: -20px;
  padding: 0 5px;
  border-radius: 3px 3px 3px 0;
  background: var(--pino-user-mark);
  color: var(--pino-on-mark);
  font: 500 10px/17px var(--font-mono);
  white-space: nowrap;
  pointer-events: auto;
}
.pino-mark[data-by="agent"] {
  background: var(--pino-agent-mark);
}
`

export function markLayer(el: HTMLElement): { update(chips: readonly Chip[]): void; destroy(): void } {
  const doc = el.ownerDocument
  const root = doc.createElement('div')
  root.className = 'pino-marks'
  const style = doc.createElement('style')
  style.textContent = CSS
  root.append(style)
  el.append(root)
  return {
    update(chips) {
      root.replaceChildren(
        style,
        ...chips.map(({ mark, at }) => {
          const chip = doc.createElement('span')
          chip.className = 'pino-mark'
          chip.textContent = mark.id
          chip.title = mark.note
          chip.dataset.by = mark.by
          chip.style.transform = `translate(${Math.round(at.x)}px, ${Math.round(at.y)}px)`
          return chip
        })
      )
    },
    destroy: () => root.remove()
  }
}

/** The chips in a picture, on a context in the pixels of their places. */
export function paintMarks(ctx: CanvasRenderingContext2D, chips: readonly Chip[], colours: PinoColours): void {
  ctx.font = `500 10px ${colours.fontMono}`
  ctx.textBaseline = 'middle'
  for (const { mark, at } of chips) {
    const [x, y, h] = [at.x + 3, at.y - 20, 17]
    ctx.beginPath()
    ctx.roundRect(x, y, ctx.measureText(mark.id).width + 10, h, 3)
    ctx.fillStyle = mark.by === 'agent' ? colours.agentMark : colours.userMark
    ctx.fill()
    ctx.fillStyle = colours.onMark
    ctx.fillText(mark.id, x + 5, y + h / 2 + 0.5)
  }
}
