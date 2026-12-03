// Ported from pino at 1f9cdc7 (app/src/shared/sheet.ts). The schematic as data (`pino.sheet/1`,
// engine/schema/sheet-1.schema.json): sheet millimetres, origin top left, y down, which are the units of the
// schematic's SVG. It is the views' hit-test layer over that picture.

export interface SheetPin {
  number: string
  name: string
  /** Null for a pin left open. */
  net: string | null
  x: number
  y: number
}

export interface SheetSymbol {
  ref: string
  x0: number
  y0: number
  x1: number
  y1: number
  pins: SheetPin[]
}

export interface SheetSpot {
  net: string
  x: number
  y: number
}

export interface SheetFrame {
  key: string
  title: string
  x0: number
  y0: number
  x1: number
  y1: number
}

export interface Sheet {
  schema: 'pino.sheet/1'
  paper: { name: string; width: number; height: number }
  symbols: SheetSymbol[]
  power: SheetSpot[]
  wires: Array<{ net: string; a: [number, number]; b: [number, number] }>
  labels: Array<SheetSpot & { global: boolean }>
  frames: SheetFrame[]
}

type Fields = Record<string, unknown>

const isRecord = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v)
/** A record whose `numbers` are numbers and whose `words` are strings. */
const has = (v: unknown, numbers: string[], words: string[] = []): v is Fields =>
  isRecord(v) && numbers.every((k) => Number.isFinite(v[k])) && words.every((k) => typeof v[k] === 'string')
const listOf = (v: unknown, each: (one: unknown) => boolean): boolean => Array.isArray(v) && v.every(each)
const isPoint = (v: unknown): boolean => Array.isArray(v) && v.length === 2 && v.every((one) => Number.isFinite(one))

const BOX = ['x0', 'y0', 'x1', 'y1']

const isPin = (v: unknown): boolean => has(v, ['x', 'y'], ['number', 'name']) && (v.net === null || typeof v.net === 'string')
const isSymbol = (v: unknown): boolean => has(v, BOX, ['ref']) && listOf(v.pins, isPin)
const isSpot = (v: unknown): boolean => has(v, ['x', 'y'], ['net'])
const isWire = (v: unknown): boolean => has(v, [], ['net']) && isPoint(v.a) && isPoint(v.b)
const isFrame = (v: unknown): boolean => has(v, BOX, ['key', 'title'])

/**
 * What a build's sheet.json holds, if it is a `pino.sheet/1` the views can draw over; null for anything else. It is a
 * file read in the window, so every part a view goes by is looked at. What it holds beside these is let be.
 */
export function checkSheet(json: unknown): Sheet | null {
  if (!isRecord(json) || json.schema !== 'pino.sheet/1' || !has(json.paper, ['width', 'height'], ['name'])) return null
  const ok =
    listOf(json.symbols, isSymbol) && listOf(json.power, isSpot) && listOf(json.wires, isWire) && listOf(json.labels, isSpot) && listOf(json.frames, isFrame)
  return ok ? (json as unknown as Sheet) : null
}

/** Everything a net is drawn with on the sheet. */
export function netShapes(sheet: Sheet, net: string): { wires: Sheet['wires']; spots: SheetSpot[]; pins: SheetPin[] } {
  return {
    wires: sheet.wires.filter((w) => w.net === net),
    spots: [...sheet.labels, ...sheet.power].filter((s) => s.net === net),
    pins: sheet.symbols.flatMap((s) => s.pins.filter((p) => p.net === net))
  }
}
