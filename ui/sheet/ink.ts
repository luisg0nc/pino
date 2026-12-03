// Ported from pino at 1f9cdc7 (app/src/renderer/sheet/ink.ts and `sheetPlace` of app/src/shared/sheet.ts). What is
// where on the schematic: the hit test over sheet.json, the refs of what it finds, the words said of it and where a
// mark stands. Pure: no page. All places are sheet millimetres, y down.

import type { Mark } from '@molda/sdk'
import { distToSeg, type BBox, type Pt } from '../board/geom'
import { placeOf } from '../board/pins'
import { netShapes, type Sheet, type SheetSpot, type SheetSymbol } from './types'

/** A thing on the schematic: a part, a pin of one, or a net. */
export type Target = { kind: 'part'; ref: string } | { kind: 'pin'; ref: string; number: string } | { kind: 'net'; name: string }

// Refs, as pino's main side writes them (main/refs.ts, which a UI module may not import; a test holds the two alike).

const PART = /^[A-Z][A-Z_]*\d+$/
const PIN = /^([A-Z][A-Z_]*\d+)\.([^\s./%]+)$/
const NET = 'net:'

/** The rest of the ref of the net of this name, with white space, `/` and `%` percent-encoded and nothing else. */
export const netRef = (name: string): string => NET + name.replace(/[\s/%]/g, (one) => encodeURIComponent(one))

/** The part of a target's ref after `<item>/`. */
export const restOf = (target: Target): string =>
  target.kind === 'part' ? target.ref : target.kind === 'pin' ? `${target.ref}.${target.number}` : netRef(target.name)

/** What a ref's rest names; null for what the schematic has no thing for, such as the board or a track. */
export function targetOf(rest: string): Target | null {
  if (PART.test(rest)) return { kind: 'part', ref: rest }
  const pin = PIN.exec(rest)
  if (pin) return { kind: 'pin', ref: pin[1]!, number: pin[2]! }
  if (!rest.startsWith(NET) || rest === NET) return null
  try {
    const name = decodeURIComponent(rest.slice(NET.length))
    return netRef(name) === rest ? { kind: 'net', name } : null
  } catch {
    return null
  }
}

const MARGIN = 3 // sheet mm kept round the blocks

/** The part of the paper that holds the drawing: the blocks' frames, or the whole paper without any. */
export function contentBox(sheet: Sheet): BBox {
  if (!sheet.frames.length) return { x0: 0, y0: 0, x1: sheet.paper.width, y1: sheet.paper.height }
  return {
    x0: Math.min(...sheet.frames.map((f) => f.x0)) - MARGIN,
    y0: Math.min(...sheet.frames.map((f) => f.y0)) - MARGIN,
    x1: Math.max(...sheet.frames.map((f) => f.x1)) + MARGIN,
    y1: Math.max(...sheet.frames.map((f) => f.y1)) + MARGIN
  }
}

const PIN_REACH = 1.0 // mm
const NET_REACH = 0.6

function nearest<T>(items: T[], away: (item: T) => number, within: number): T | null {
  let best: T | null = null
  let least = within
  for (const item of items) {
    const d = away(item)
    if (d <= least) {
      least = d
      best = item
    }
  }
  return best
}

const from = (p: Pt) => (q: Pt) => Math.hypot(p.x - q.x, p.y - q.y)

/** What a click at `p` takes: a pin first, then a net by its wire, name or power symbol, then a symbol. */
export function targetAt(sheet: Sheet, p: Pt): Target | null {
  const pins = sheet.symbols.flatMap((s) => s.pins.map((pin) => ({ ref: s.ref, ...pin })))
  const pin = nearest(pins, from(p), PIN_REACH)
  if (pin) return { kind: 'pin', ref: pin.ref, number: pin.number }
  const wire = nearest(sheet.wires, (w) => distToSeg(p, { x: w.a[0], y: w.a[1] }, { x: w.b[0], y: w.b[1] }), NET_REACH)
  const spot = wire ?? nearest<SheetSpot>([...sheet.labels, ...sheet.power], from(p), NET_REACH)
  if (spot) return { kind: 'net', name: spot.net }
  const inside = sheet.symbols.filter((s) => p.x >= s.x0 && p.x <= s.x1 && p.y >= s.y0 && p.y <= s.y1)
  const smallest = inside.sort((a, b) => (a.x1 - a.x0) * (a.y1 - a.y0) - (b.x1 - b.x0) * (b.y1 - b.y0))[0]
  return smallest ? { kind: 'part', ref: smallest.ref } : null
}

const symbolOf = (sheet: Sheet, ref: string): SheetSymbol | undefined => sheet.symbols.find((s) => s.ref === ref)

/** The box round what the sheet draws of a target; null for what it does not draw. */
export function targetBox(sheet: Sheet, target: Target): BBox | null {
  if (target.kind === 'net') {
    const { wires, spots, pins } = netShapes(sheet, target.name)
    const points = [...wires.flatMap((w) => [w.a, w.b]), ...[...spots, ...pins].map((p) => [p.x, p.y] as const)]
    if (!points.length) return null
    const xs = points.map((p) => p[0])
    const ys = points.map((p) => p[1])
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
  }
  const symbol = symbolOf(sheet, target.ref)
  if (!symbol) return null
  if (target.kind === 'part') return { x0: symbol.x0, y0: symbol.y0, x1: symbol.x1, y1: symbol.y1 }
  const pin = symbol.pins.find((p) => p.number === target.number)
  return pin ? { x0: pin.x, y0: pin.y, x1: pin.x, y1: pin.y } : null
}

/** What is read here of a build's circuit.json (engine/src/pino_kernel/circuit.py), for the words and what is fitted. */
export interface Circuit {
  parts: Array<{ ref: string; value?: string; footprint?: string; lcsc?: string; dnp?: boolean; pins: Array<{ number: string; name?: string }> }>
  nets: Array<{ name: string; pins: Array<[string, string]> }>
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const listOf = (v: unknown, each: (one: unknown) => boolean): boolean => Array.isArray(v) && v.every(each)
const optional = (v: unknown): boolean => v === undefined || v === null || typeof v === 'string'

/** What a build's circuit.json holds, as far as it is read here; null for anything else. */
export function checkCircuit(json: unknown): Circuit | null {
  const isPart = (v: unknown): boolean =>
    isRecord(v) && typeof v.ref === 'string' && optional(v.value) && optional(v.footprint) && optional(v.lcsc) &&
    listOf(v.pins, (p) => isRecord(p) && typeof p.number === 'string' && optional(p.name))
  const isNet = (v: unknown): boolean => isRecord(v) && typeof v.name === 'string' && listOf(v.pins, (p) => Array.isArray(p) && p.length === 2)
  return isRecord(json) && listOf(json.parts, isPart) && listOf(json.nets, isNet) ? (json as unknown as Circuit) : null
}

const MOST_NETS = 5
const MOST_PINS = 12

/** The words of a thing on the sheet: a first line, and what adds to it. The circuit says more, where there is one. */
export function words(sheet: Sheet, circuit: Circuit | null, target: Target): { head: string; lines: string[] } {
  if (target.kind === 'net') {
    const listed = circuit?.nets.find((n) => n.name === target.name)?.pins.map(([ref, number]) => `${ref}.${number}`)
    const members = listed ?? sheet.symbols.flatMap((s) => s.pins.filter((p) => p.net === target.name).map((p) => `${s.ref}.${p.number}`))
    const said = members.slice(0, MOST_PINS)
    if (members.length > MOST_PINS) said.push(`and ${members.length - MOST_PINS} more`)
    return { head: `net ${target.name}`, lines: [`${members.length} pin${members.length === 1 ? '' : 's'}: ${said.join(', ')}`] }
  }
  const part = circuit?.parts.find((p) => p.ref === target.ref)
  const symbol = symbolOf(sheet, target.ref)
  if (target.kind === 'pin') {
    const pin = symbol?.pins.find((p) => p.number === target.number)
    const named = part?.pins.find((p) => p.number === target.number)?.name ?? pin?.name ?? ''
    const name = named === '~' || named === target.number || !named ? '' : ` ${named}`
    return { head: `${target.ref}.${target.number}${name}`, lines: [pin?.net ? `net ${pin.net}` : 'not connected'] }
  }
  const pins = symbol?.pins ?? []
  const nets = pins.flatMap((p) => (p.net === null ? [] : [p.net]))
  const named = [...new Set(nets)]
  const list = named.slice(0, MOST_NETS).join(', ') + (named.length > MOST_NETS ? `, +${named.length - MOST_NETS}` : '')
  const footprint = part?.footprint?.slice(part.footprint.indexOf(':') + 1)
  const first = [footprint, part?.lcsc && `LCSC ${part.lcsc}`, part?.dnp && 'not fitted'].filter(Boolean).join(' · ')
  const count = part?.pins.length ?? pins.length
  const used = `${count} pins, ${nets.length} used${list && ` · ${list}`}`
  return { head: part?.value ? `${target.ref} ${part.value}` : target.ref, lines: first ? [first, used] : [used] }
}

const rounded = (v: number): number => Math.round(v * 1e4) / 1e4

/** What a mark of the schematic keeps, as one of the board does: where it was pointed, and the ref of what is there. */
export function markData(item: string, at: Pt, target: Target | null): { x: number; y: number; ref?: string } {
  return { x: rounded(at.x), y: rounded(at.y), ...(target ? { ref: `${item}/${restOf(target)}` } : {}) }
}

/** What the sheet may draw of a ref of the item's, as it stands in a mark's data or a problem; null for anything else. */
export function targetOfRef(item: string, ref: unknown): Target | null {
  return typeof ref === 'string' && ref.startsWith(`${item}/`) ? targetOf(ref.slice(item.length + 1)) : null
}

/**
 * Where a mark stands on the sheet, if it is an open one of this view: a part's at its top right corner and a pin's on
 * the pin, wherever this build draws them; any other, and one whose part is gone, where it was pointed.
 */
export function markPlace(sheet: Sheet | null, view: string, { anchor, status }: Mark): Pt | null {
  if (status === 'resolved' || anchor.in !== 'view' || anchor.view !== view) return null
  const place = placeOf(anchor.data)
  if (!place) return null
  const target = targetOfRef(view.slice(0, view.indexOf('/')), (anchor.data as { ref?: unknown }).ref)
  const box = sheet && target && target.kind !== 'net' ? targetBox(sheet, target) : null
  return box ? { x: box.x1, y: box.y0 } : { x: place.x, y: place.y }
}
