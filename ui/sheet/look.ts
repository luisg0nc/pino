// Ported from pino at 1f9cdc7 (app/src/renderer/sheet/look.ts). The sheet as a picture, for `look`: the cleaned
// drawing drawn through an image on a canvas of its own, with what is not fitted and the open marks over it. A picture
// reads no stylesheet of the page's, so each `var()` is written out as the theme has it now.

import type { Picture, UiHost, ViewContext } from '@molda/sdk/ui'
import { pinoColours } from '../colours'
import { fit, toScreen } from '../viewport'
import { drawingBox, NO_BUILD, NOT_FITTED, NOT_FITTED_LIFT, readDrawing, unfitted, type Drawing } from './drawing'
import { markPlace } from './ink'

const MARGIN = { l: 8, r: 8, t: 8, b: 8 }

/** The drawing as a file an image can be made of: of this size, showing this window of the sheet. */
function written({ svg }: Drawing, window: string, width: number, height: number): string {
  const root = getComputedStyle(document.documentElement)
  const copy = svg.cloneNode(true) as SVGSVGElement
  copy.setAttribute('viewBox', window)
  copy.setAttribute('preserveAspectRatio', 'xMinYMin meet')
  copy.setAttribute('width', String(width))
  copy.setAttribute('height', String(height))
  for (const el of [copy, ...copy.querySelectorAll('[style]')]) {
    const style = el.getAttribute('style')
    if (style) el.setAttribute('style', style.replace(/var\((--[\w-]+)\)/g, (_, name: string) => root.getPropertyValue(name).trim()))
  }
  return new XMLSerializer().serializeToString(copy)
}

async function imageOf(svg: string): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function sheetPicture(host: UiHost, ctx: ViewContext, { width, height }: { width: number; height: number }): Promise<Picture> {
  const reading = await readDrawing(host, ctx)
  if (reading.state === 'none') throw new Error(NO_BUILD)
  if (reading.state === 'stale') throw new Error('The build changed while the picture was taken.')
  if (reading.state === 'missing') throw new Error(reading.why)
  const { drawing } = reading

  const view = fit(drawingBox(drawing), width, height, MARGIN)
  const window = [-view.tx / view.scale, -view.ty / view.scale, width / view.scale, height / view.scale].join(' ')
  const image = await imageOf(written(drawing, window, width, height))

  const colours = pinoColours()
  const name = `${ctx.item.id}/schematic`
  const marks = host.marks.list(ctx.item.id).flatMap((mark) => {
    const at = markPlace(drawing.sheet, name, mark)
    return at ? [{ id: mark.id, by: mark.by, at: toScreen(view, at) }] : []
  })
  const left = unfitted(drawing)
  // A chip's half height, which grows with a large picture.
  const chip = 9 * Math.max(1, width / 1000)
  const labelSize = Math.max(9, 1.8 * view.scale)
  const labelFont = `${labelSize}px ${colours.fontMono}`
  const chipFont = `500 ${chip * 1.2}px ${colours.fontMono}`
  await document.fonts.load(labelFont, NOT_FITTED)
  await document.fonts.load(chipFont, marks.map((m) => m.id).join('') || '0')
  await document.fonts.ready

  const canvas = new OffscreenCanvas(width, height)
  const on = canvas.getContext('2d')!
  on.fillStyle = colours.sheet.paper
  on.fillRect(0, 0, width, height)
  on.drawImage(image, 0, 0, width, height)

  on.strokeStyle = colours.ink
  on.fillStyle = colours.ink
  on.lineWidth = Math.max(1, 0.25 * view.scale)
  on.font = labelFont
  on.textAlign = 'left'
  on.textBaseline = 'alphabetic'
  on.setLineDash([view.scale, 0.7 * view.scale])
  for (const symbol of left) {
    const a = toScreen(view, { x: symbol.x0 - 1, y: symbol.y0 - 1 })
    const b = toScreen(view, { x: symbol.x1 + 1, y: symbol.y1 + 1 })
    on.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y)
    const words = toScreen(view, { x: symbol.x0 - 1, y: symbol.y0 - NOT_FITTED_LIFT })
    on.fillText(NOT_FITTED, words.x, words.y)
  }
  on.setLineDash([])

  // A mark's chip stands over its place, its lower left corner on it, as on the view.
  on.font = chipFont
  on.textAlign = 'center'
  on.textBaseline = 'middle'
  for (const { id, by, at } of marks) {
    const w = chip * 2 + chip * 0.8 * Math.max(0, id.length - 1)
    on.fillStyle = by === 'agent' ? colours.agentMark : colours.userMark
    on.beginPath()
    on.roundRect(at.x, at.y - chip * 2, w, chip * 2, chip / 2)
    on.fill()
    on.fillStyle = colours.onMark
    on.fillText(id, at.x + w / 2, at.y - chip)
  }

  const blob = await canvas.convertToBlob({ type: 'image/png' })
  return { data: new Uint8Array(await blob.arrayBuffer()), mimeType: 'image/png', width, height }
}
