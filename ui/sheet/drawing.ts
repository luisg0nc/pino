// Ported from pino at 1f9cdc7 (app/src/renderer/sheet/drawing.ts). A build's schematic as the view and `capture` read
// it: KiCad's picture, cleaned and in pino's ink, what is where on it, and the circuit that says more of each thing.
// Only the picture has to be there; what else is missing is said, and the rest is drawn.

import type { UiHost, ViewContext } from '@molda/sdk/ui'
import type { BBox } from '../board/geom'
import { builtNothing, loadBuildFile, NOTHING_BUILT } from '../files'
import { clean } from './clean'
import { checkCircuit, contentBox, type Circuit } from './ink'
import { checkSheet, type Sheet, type SheetSymbol } from './types'

export const NO_BUILD = 'There is no good build to draw yet.'
const NO_SELECTION = 'Nothing on the schematic can be selected.'
/** What the dashed outline of a part that is not fitted says, since a grey alone would not. */
export const NOT_FITTED = 'not fitted'
/** How far over a symbol's box those words stand, in sheet mm: clear of the line where KiCad writes its reference. */
export const NOT_FITTED_LIFT = 3.4

export interface Drawing {
  build: number
  /** Nodes of its own for each reading: whoever reads it may change them. */
  svg: SVGSVGElement
  /** Null where there is none to read, and `unselectable` says why. */
  sheet: Sheet | null
  unselectable: string
  circuit: Circuit | null
}

export type Reading = { state: 'ok'; drawing: Drawing } | { state: 'missing'; why: string } | { state: 'none' } | { state: 'stale' }

/** The schematic of the build the context shows now. `stale` when it shows another by the time it is read. */
export async function readDrawing(host: UiHost, ctx: ViewContext): Promise<Reading> {
  const [picture, data, circuit] = await Promise.all([
    loadBuildFile(host, ctx, 'schematic.svg', 'text'),
    loadBuildFile(host, ctx, 'sheet.json', 'json'),
    loadBuildFile(host, ctx, 'circuit.json', 'json')
  ])
  if (picture.state === 'none' || data.state === 'none' || circuit.state === 'none') return { state: 'none' }
  if (picture.state === 'stale' || data.state === 'stale' || circuit.state === 'stale') return { state: 'stale' }
  if (picture.state === 'missing') return { state: 'missing', why: (await builtNothing(host, ctx)) ? NOTHING_BUILT : picture.why }
  const { build } = picture
  let svg: SVGSVGElement
  try {
    svg = clean(picture.value)
  } catch (e) {
    return { state: 'missing', why: `schematic.svg of build #${build} could not be drawn: ${e instanceof Error ? e.message : String(e)}.` }
  }
  const sheet = data.state === 'ok' ? checkSheet(data.value) : null
  const why = data.state === 'missing' ? data.why : `sheet.json of build #${build} is not a sheet this view reads.`
  return {
    state: 'ok',
    drawing: { build, svg, sheet, unselectable: sheet ? '' : `${why} ${NO_SELECTION}`, circuit: circuit.state === 'ok' ? checkCircuit(circuit.value) : null }
  }
}

/** The part of the paper a drawing is fitted by: what the sheet says holds the drawing, else the whole picture. */
export function drawingBox({ sheet, svg }: Drawing): BBox {
  if (sheet) return contentBox(sheet)
  const values = svg.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number)
  const [x, y, w, h] = values?.length === 4 && values.every(Number.isFinite) ? values : [0, 0, 297, 210]
  return { x0: x!, y0: y!, x1: x! + w!, y1: y! + h! }
}

/** The symbols of the sheet whose parts are not fitted. */
export function unfitted({ sheet, circuit }: Drawing): SheetSymbol[] {
  const left = new Set(circuit?.parts.filter((p) => p.dnp).map((p) => p.ref))
  return sheet?.symbols.filter((s) => left.has(s.ref)) ?? []
}
