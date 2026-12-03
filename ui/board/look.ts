// The board as a picture for Claude (`look`): drawn by the view's own rules on a canvas of its own, so that what the
// person looks at does not move. Ported from pino at 1f9cdc7 (app/src/renderer/board/look.ts). Its options are what
// main registers (`main/uiBoard.ts`): the layer on top, a net to mark, a ref to frame and mark, and the ratsnest.

import type { Picture, UiHost, ViewContext } from '@molda/sdk/ui'
import { pinoColours } from '../colours'
import { viewKey, viewState } from '../viewState'
import { fit, toScreen } from '../viewport'
import { activeLayer, bakeHighlight, bakeRats, drawBoard, drawHighlight, frameBox, netColourFor, toBoardSpace, toPaths } from './draw'
import { loadDrawing, NO_BUILD, type Drawing } from './load'
import { paintMarks, viewMarks } from './marks'
import { boxOfTarget, missingWords, readRef, toKicad, type Target } from './refs'

/** The picture's pixels to one pixel of the drawing: a picture is drawn as a screen about this wide would be. */
const DRAWN_AS = 960
/** How often a build that changed under a picture is loaded again. */
const MOST_LOADS = 3

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)

async function drawingNow(host: UiHost, ctx: ViewContext): Promise<Drawing> {
  for (let i = 0; i < MOST_LOADS; i++) {
    const loaded = await loadDrawing(host, ctx)
    if (loaded.state === 'ok') return loaded.drawing
    if (loaded.state === 'missing') throw new Error(loaded.why)
    if (loaded.state === 'none') throw new Error(NO_BUILD)
  }
  throw new Error('The board was built again and again while it was being pictured. Ask once more.')
}

export async function boardPicture(
  host: UiHost,
  ctx: ViewContext,
  options: Record<string, unknown>,
  size: { width: number; height: number }
): Promise<Picture> {
  const { board, rats, nets, build } = await drawingNow(host, ctx)
  const { look } = viewState.get(viewKey(ctx.project, ctx.item.id))

  const layer = text(options.layer)
  if (layer !== undefined && !board.copper.includes(layer)) {
    throw new Error(`This board has no copper layer ${layer}. It has ${board.copper.join(', ')}.`)
  }
  const wanted = (target: Target): Target => {
    const missing = missingWords(board, target)
    if (missing !== null) throw new Error(missing)
    return target
  }
  const marked: Target[] = []
  const net = text(options.net)
  if (net !== undefined) marked.push(wanted({ kind: 'net', name: net }))
  const ref = text(options.ref)
  let framed = board.box
  const dpr = Math.max(1, size.width / DRAWN_AS)
  const [w, h] = [size.width / dpr, size.height / dpr]
  let view = fit(framed, w, h)
  if (ref !== undefined) {
    const target = readRef(ctx.item.id, ref)
    if (target === null) throw new Error(`${ref} is nothing the board view draws.`)
    if (target !== 'board') {
      marked.push(wanted(target))
      framed = boxOfTarget(board, target) ?? board.box
      view = frameBox(framed, w, h)
    }
  }

  const marks = viewMarks(host.marks.list(ctx.item.id), `${ctx.item.id}/board`)
  const colours = pinoColours()
  // A chip's words are drawn: their face is fetched first, if nothing on the page has used it yet.
  if (marks.length) await document.fonts.load(`500 10px ${colours.fontMono}`, marks.map((m) => m.mark.id).join(''))
  if (ctx.build?.number !== build) throw new Error('The board was built again while it was being pictured. Ask once more.')

  const canvas = new OffscreenCanvas(size.width, size.height)
  const ctx2d = canvas.getContext('2d') as unknown as CanvasRenderingContext2D
  const ratsnest = typeof options.ratsnest === 'boolean' ? options.ratsnest : look.ratsnest
  drawBoard(
    ctx2d,
    toPaths(board),
    view,
    dpr,
    { ...look, ratsnest, active: activeLayer(board, layer ?? look.active), layers: board.copper, netColourOf: netColourFor(nets, colours) },
    colours,
    bakeRats(rats)
  )
  if (marked.length) drawHighlight(ctx2d, bakeHighlight(board, marked), 'shown', colours, toBoardSpace(ctx2d, view, dpr))
  if (marks.length) {
    ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0)
    paintMarks(ctx2d, marks.map(({ mark, x, y }) => ({ mark, at: toScreen(view, toKicad({ x, y })) })), colours)
  }
  // The paper under it all: the drawing leaves what lies outside the board clear.
  ctx2d.setTransform(1, 0, 0, 1, 0, 0)
  ctx2d.globalCompositeOperation = 'destination-over'
  ctx2d.fillStyle = colours.paper
  ctx2d.fillRect(0, 0, size.width, size.height)

  const png = await canvas.convertToBlob({ type: 'image/png' })
  return { data: new Uint8Array(await png.arrayBuffer()), mimeType: 'image/png', width: size.width, height: size.height }
}
