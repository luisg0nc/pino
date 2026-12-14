// What a board needs to be made (`KindDef.needs`): the bare board to order, and one line to buy for each distinct
// component, read from the folder of the build the app hands over and no other. A part is bought unless board.py leaves
// it unfitted (`dnp`) or its footprint on the built board is one KiCad keeps out of the BOM, as KiCad's test points,
// mounting holes, fiducials, solder jumpers and net ties are. A part soldered by hand is bought like any other.

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Need } from '@molda/sdk'
import { kid, kids, type Node, parseSexpr, str } from '../ui/board/sexpr'
import { type BoardCircuit, type CircuitPart, itemRef, lasts, readCircuit } from './refs'

const UNREAD = 'the build’s folder has no board that can be read'
/** The most characters of a line's words the app keeps. */
const MOST_WORDS = 2000
const LCSC = /^C\d+$/
/** A chip footprint of KiCad's, such as `R_0402_1005Metric`: what it is, and its size. */
const CHIP = /^(R|C|L|D|LED|Fuse)_(\d{4,5})_\d+Metric/
const CHIPS: Record<string, string> = { R: 'resistor', C: 'capacitor', L: 'inductor', D: 'diode', LED: 'LED', Fuse: 'fuse' }

/** What the built board's file says that circuit.json does not. */
interface BoardFile {
  thickness: number
  /** The designators of the footprints KiCad keeps out of the BOM. */
  outOfBom: Set<string>
}

/** The file's one list. Throws, in words, for a text that is no whole board file. */
function boardRoot(text: string): Node {
  try {
    const root = parseSexpr(text)
    if (root?.[0] === 'kicad_pcb') return root
  } catch {
    // Said below, in the same words.
  }
  throw new Error(UNREAD)
}

function readBoardFile(text: string): BoardFile {
  const root = boardRoot(text)
  const thickness = Number(str(kid(root, 'general') ?? [], 'thickness'))
  if (!Number.isFinite(thickness)) throw new Error(UNREAD)
  const outOfBom = new Set<string>()
  for (const footprint of kids(root, 'footprint')) {
    const attr = kid(footprint, 'attr') ?? []
    // A mounting hole is no component of the circuit: the engine names an unnamed one H1, as a component may be.
    if (attr.includes('board_only')) continue
    if (!attr.includes('exclude_from_bom') && kid(footprint, 'exclude_from_bom')?.[1] !== 'yes') continue
    const ref = kids(footprint, 'property').find((property) => property[1] === 'Reference')?.[2]
    if (typeof ref === 'string') outOfBom.add(ref)
  }
  return { thickness, outOfBom }
}

const mm = (value: number): string => String(Number(value.toFixed(3)))

function boardLine(item: string, { layers, outline }: BoardCircuit, thickness: number): Need {
  const { width, height } = outline ?? {}
  if (!Number.isFinite(width) || !Number.isFinite(height)) throw new Error(UNREAD)
  const words = `${layers} layers, ${mm(width!)} x ${mm(height!)} mm, ${mm(thickness)} mm thick`
  return { key: 'board', group: 'order', count: 1, name: `Circuit board ${item}`, words }
}

/** Designators in the order a person counts them: R2 before R10. */
const byDesignator = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true })

const distinct = (words: string[]): string => [...new Set(words.filter(Boolean))].join(' / ')

/** A component's value and package in plain words. `parts` are the ones bought as it. */
function nameOf(parts: CircuitPart[]): string {
  const footprints = parts.map(({ footprint = '' }) => footprint.slice(footprint.indexOf(':') + 1))
  const chips = footprints.map((footprint) => CHIP.exec(footprint))
  const value = distinct(parts.map((part) => part.value ?? ''))
  const kind = distinct(chips.map((chip) => (chip ? CHIPS[chip[1]!]! : '')))
  const size = distinct(footprints.map((footprint, at) => chips[at]?.[2] ?? footprint.replaceAll('_', ' ')))
  const what = [value, kind].filter(Boolean).join(' ')
  // A module's or a chip's value is often its package's name too: said once.
  return what === size || value.replaceAll('_', ' ') === size ? what : [what, size].filter(Boolean).join(', ')
}

/** The designators, cut after a whole one where they are too many, with how many more there are. */
function designatorWords(refs: string[]): string {
  const all = refs.join(', ')
  if (all.length <= MOST_WORDS) return all
  const room = MOST_WORDS - ` and ${refs.length} more`.length
  const named = all.slice(0, all.lastIndexOf(', ', room))
  return `${named} and ${refs.length - named.split(', ').length} more`
}

/** What a part is bought as: its LCSC number, or without one everything that says what it is. */
function keyOf({ lcsc = '', symbol = '', footprint = '', value = '' }: CircuitPart): string {
  if (LCSC.test(lcsc)) return `lcsc:${lcsc}`
  return `part:${createHash('sha256').update(JSON.stringify([symbol, footprint, value])).digest('hex').slice(0, 24)}`
}

function buyLine(item: string, key: string, parts: CircuitPart[]): Need {
  const [first] = parts
  const id = first!.lcsc ?? ''
  const ref = parts.length === 1 && lasts(first!.ref) ? itemRef(item, first!.ref) : undefined
  return {
    key,
    ...(LCSC.test(id) ? { same: `lcsc:${id}`, supplier: { name: 'LCSC', id, url: `https://www.lcsc.com/product-detail/${id}.html` } } : {}),
    ...(ref === undefined ? {} : { ref }),
    group: 'buy',
    count: parts.length,
    name: nameOf(parts) || first!.ref,
    words: designatorWords(parts.map((part) => part.ref))
  }
}

function buyLines(item: string, { parts }: BoardCircuit, outOfBom: Set<string>): Need[] {
  const bought = parts.filter((part) => !part.dnp && !outOfBom.has(part.ref)).sort((a, b) => byDesignator(a.ref, b.ref))
  const alike = new Map<string, CircuitPart[]>()
  for (const part of bought) {
    const key = keyOf(part)
    const before = alike.get(key)
    if (before) before.push(part)
    else alike.set(key, [part])
  }
  return [...alike].map(([key, same]) => buyLine(item, key, same))
}

/** Whether the build is of a `board.py` with no board in it yet, which writes its result and nothing else. */
async function isEmpty(out: string, signal: AbortSignal): Promise<boolean> {
  try {
    return (JSON.parse(await readFile(join(out, 'result.json'), { encoding: 'utf8', signal })) as { empty?: unknown }).empty === true
  } catch {
    return false
  }
}

/**
 * The needs of the build in the folder `out`. Throws, in words, where the build cannot be read: the app keeps an answer
 * for good, and "needs nothing" would be a wrong one.
 */
export async function boardNeeds(item: string, out: string, signal: AbortSignal): Promise<Need[]> {
  signal.throwIfAborted()
  const circuit = await readCircuit(out)
  if (!circuit) {
    if (await isEmpty(out, signal)) return []
    throw new Error(UNREAD)
  }
  const text = await readFile(join(out, 'board.kicad_pcb'), { encoding: 'utf8', signal }).catch(() => '')
  signal.throwIfAborted()
  const { thickness, outOfBom } = readBoardFile(text)
  // The board first, so that it is never among the lines the app leaves out of a very long answer.
  return [boardLine(item, circuit, thickness), ...buyLines(item, circuit, outOfBom)]
}
