// What the board view names things by: the refs of pino's main (`main/refs.ts`), `<item>/<designator>`,
// `<item>/<designator>.<pin>` and `<item>/net:<name>`, and the board's own frame, which every place a person, a mark or
// a finding says is in. Ported in part from pino at 1f9cdc7 (app/src/shared/board/refs.ts and coords.ts). Where main
// has the same rule, it is said again here, as the UI imports no file outside its folder; `test/fixtures/net-refs.json`
// holds both.

import { boxOf, emptyBox, grow, type BBox, type Pt } from './geom'
import type { Hit } from './hit'
import { shapePoints, type Board, type Footprint, type Pad } from './parse'

/** The board file is in KiCad's page millimetres, y down. pino's frame has its origin at the outline's centre, y up. */
const ORIGIN = { x: 100, y: 100 }
const exact = (v: number): number => Math.round(v * 1e6) / 1e6 || 0
export const toBoard = (p: Pt): Pt => ({ x: exact(p.x - ORIGIN.x), y: exact(ORIGIN.y - p.y) })
export const toKicad = (p: Pt): Pt => ({ x: exact(p.x + ORIGIN.x), y: exact(ORIGIN.y - p.y) })

/** The most characters of a whole ref: the app's rule. */
const MAX_REF = 200
const NET = 'net:'
const DESIGNATOR = /^[A-Z][A-Z_]*\d+$/
const PIN = /^([A-Z][A-Z_]*\d+)\.([^\s./%]+)$/

/** `net:<name>`, with white space, `/` and `%` percent-encoded and nothing else changed. */
export const netRef = (name: string): string => NET + name.replace(/[\s/%]/g, (one) => encodeURIComponent(one))

/** The name of the net whose ref has this rest; null for a rest `netRef` does not write. */
export function netOf(rest: string): string | null {
  if (!rest.startsWith(NET) || rest === NET) return null
  try {
    const name = decodeURIComponent(rest.slice(NET.length))
    return netRef(name) === rest ? name : null
  } catch {
    return null
  }
}

/** What of a board a ref can name. */
export type Target = { kind: 'part'; ref: string } | { kind: 'pad'; ref: string; number: string } | { kind: 'net'; name: string }

const restOf = (target: Target): string | null => {
  if (target.kind === 'net') return netRef(target.name)
  const rest = target.kind === 'part' ? target.ref : `${target.ref}.${target.number}`
  return (target.kind === 'part' ? DESIGNATOR : PIN).test(rest) ? rest : null
}

/** The ref of a target of the item's; null for one no ref can say: a footprint with no designator, or a name too long. */
export function refOf(item: string, target: Target): string | null {
  const rest = restOf(target)
  const ref = rest === null ? null : `${item}/${rest}`
  return ref !== null && ref.length <= MAX_REF ? ref : null
}

/** What a ref names on the item's board: `board` for the whole of it, null for another item's or what is not drawn. */
export function readRef(item: string, ref: string): Target | 'board' | null {
  if (ref === item || ref === `${item}/board`) return 'board'
  if (!ref.startsWith(`${item}/`)) return null
  const rest = ref.slice(item.length + 1)
  if (DESIGNATOR.test(rest)) return { kind: 'part', ref: rest }
  const [, part, number] = PIN.exec(rest) ?? []
  if (part !== undefined && number !== undefined) return { kind: 'pad', ref: part, number }
  const name = netOf(rest)
  return name === null ? null : { kind: 'net', name }
}

/** What a click on a hit takes: copper that is no pad is its net, and copper on no net is nothing. */
export function targetOfHit({ target }: Hit): Target | null {
  if (target.type === 'footprint') return { kind: 'part', ref: target.ref }
  if (target.type === 'pad') return { kind: 'pad', ref: target.fp.ref, number: target.number }
  return target.net ? { kind: 'net', name: target.net } : null
}

export const partOf = (board: Board, ref: string): Footprint | undefined => board.footprints.find((f) => f.ref === ref)

/** The pads of a part with this number: several are one pin (a shield, a thermal pad). */
export const padsOf = (board: Board, ref: string, number: string): Pad[] => partOf(board, ref)?.pads.filter((p) => p.number === number) ?? []

/** Whether any of the net's copper is on the board: a pad with copper, a track, a via or a pour's fill. */
const hasCopper = (board: Board, name: string): boolean =>
  board.tracks.some((t) => t.net === name) ||
  board.vias.some((v) => v.net === name) ||
  board.zones.some((z) => z.net === name && z.fills.length > 0) ||
  board.footprints.some((f) => f.pads.some((p) => p.net === name && p.copper.length > 0))

/** Why the board cannot mark the target, in words; null when it can. */
export function missingWords(board: Board, target: Target): string | null {
  if (target.kind === 'net') return hasCopper(board, target.name) ? null : `Net ${target.name} has no copper on this board.`
  const there = target.kind === 'part' ? partOf(board, target.ref) !== undefined : padsOf(board, target.ref, target.number).length > 0
  return there ? null : `${target.kind === 'part' ? target.ref : `${target.ref}.${target.number}`} is not on this board.`
}

/** The box of the target, in the file's frame; null for what the board lacks. */
export function boxOfTarget(board: Board, target: Target): BBox | null {
  const boxes: BBox[] = []
  if (target.kind === 'part') {
    const part = partOf(board, target.ref)
    if (part) boxes.push(part.box, ...part.pads.map((p) => p.box), ...(part.graphics.length ? [boxOf(part.graphics.flatMap((g) => shapePoints(g.shape)))] : []))
  } else if (target.kind === 'pad') {
    boxes.push(...padsOf(board, target.ref, target.number).map((p) => p.box))
  } else {
    boxes.push(
      ...board.tracks.filter((t) => t.net === target.name).map((t) => t.box),
      ...board.vias.filter((v) => v.net === target.name).map((v) => v.box),
      ...board.zones.filter((z) => z.net === target.name).flatMap((z) => z.fills.map((f) => f.box)),
      ...board.footprints.flatMap((f) => f.pads.filter((p) => p.net === target.name && p.copper.length > 0).map((p) => p.box))
    )
  }
  const all = emptyBox()
  for (const box of boxes) {
    if (!Number.isFinite(box.x0)) continue
    grow(all, { x: box.x0, y: box.y0 })
    grow(all, { x: box.x1, y: box.y1 })
  }
  return Number.isFinite(all.x0) ? all : null
}

export function layerWords(layer: string): string {
  if (layer === 'F.Cu') return 'top copper'
  if (layer === 'B.Cu') return 'bottom copper'
  const inner = /^In(\d+)\.Cu$/.exec(layer)
  return inner ? `inner copper ${inner[1]}` : layer
}

const netWords = (net: string): string => (net ? `net ${net}` : 'no net')

/** The few words that name the thing under the pointer. */
export function wordsOf({ target, layer }: Hit): string {
  switch (target.type) {
    case 'footprint':
      return [target.ref, target.value].filter(Boolean).join(' · ')
    case 'pad': {
      const name = target.pinName === '~' || target.pinName === target.number ? '' : target.pinName
      return `${target.fp.ref}.${target.number}${name ? ` ${name}` : ''} · ${netWords(target.net)}`
    }
    case 'via':
      return `via · ${netWords(target.net)}`
    case 'track':
      return `track on ${layerWords(layer)} · ${netWords(target.net)}`
    case 'zone':
      return `pour on ${layerWords(layer)} · ${netWords(target.net)}`
  }
}
