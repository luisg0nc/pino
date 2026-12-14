// What a ref of a board names, and how. The rest of a ref is `board`, a designator (`U1`), a pin (`U1.3`) or a net
// (`net:VBUS`), and `describe` answers for each from the circuit.json of the newest good build.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Description, MainHost, ProjectRef } from '@molda/sdk'

/** The most characters of a whole ref: the app's rule. */
const MAX_REF = 200
/** The rest of the ref of the board itself. */
export const BOARD = 'board'
const NET = 'net:'
/** The most pins a net's line names. */
const MOST_NET_PINS = 12

// As board.py takes them (engine/src/pino/board.py, REF_RE).
export const DESIGNATOR = /^[A-Z][A-Z_]*\d+$/
const PIN = /^[A-Z][A-Z_]*\d+\.[^\s./%]+$/

/**
 * The rest of the ref of the net of this name: `net:<name>`, with white space, `/` and `%` percent-encoded and nothing
 * else changed. The engine's `net_rest` (engine/src/pino_kernel/refs.py) says it too, and both are held to
 * test/fixtures/net-refs.json.
 */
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

/** A name as it was written, without the item it may have been written with. */
export interface Name {
  rest: string
  /** It was written as a ref, `<item>/<rest>`. */
  asRef: boolean
}

// An item's id, as the app makes them.
const WRITTEN_REF = /^([a-z][a-z0-9-]{0,39})\/(.*)$/s

/**
 * A name a person or the agent wrote, with the item before its first `/` where that could be one's id. Whether it is
 * one is the caller's to say: a net's own name may have a `/` in it.
 */
export function splitRef(said: string): { item?: string; rest: string } {
  const [, item, rest] = WRITTEN_REF.exec(said) ?? []
  return item === undefined ? { rest: said } : { item, rest }
}

/** What a name may mean as it stands, in the order it is tried: a ref's rest is encoded, pino's own name is not. */
export function readings({ rest, asRef }: Name): string[] {
  const net = netOf(rest)
  const decoded = net === null ? [] : [`${NET}${net}`]
  return [...new Set(asRef ? [...decoded, rest] : [rest, ...decoded])]
}

/** `<item>/<rest>`; none for one too long to be a ref, which is never cut. */
export function itemRef(item: string, rest: string): string | undefined {
  const ref = `${item}/${rest}`
  return ref.length <= MAX_REF ? ref : undefined
}

/**
 * Whether a rest names the same thing after another build. The board, a part, a pad and a net are named by board.py. A
 * track, a via and a zone are the copper's, which each build writes anew.
 */
export const lasts = (rest: string): boolean => rest === BOARD || DESIGNATOR.test(rest) || PIN.test(rest) || netOf(rest) !== null

/** A pin as circuit.json names it: the part's designator and the pin's number. */
type PinOfNet = [string, string]

export interface CircuitPart {
  ref: string
  symbol?: string
  value?: string
  footprint?: string
  description?: string
  lcsc?: string
  dnp?: boolean
  hand_fit?: boolean
  line?: number | null
  pins: Array<{ number: string; name?: string }>
}

/** What is read here of a build's circuit.json (engine/src/pino_kernel/circuit.py). */
export interface BoardCircuit {
  layers: number
  outline?: { width: number; height: number }
  parts: CircuitPart[]
  nets: Array<{ name: string; pins: PinOfNet[] }>
  no_connects?: PinOfNet[]
  nc_rest?: Record<string, string[]>
}

/** The circuit of the build in this folder; null where there is none to read. */
export async function readCircuit(out: string): Promise<BoardCircuit | null> {
  try {
    const circuit = JSON.parse(await readFile(join(out, 'circuit.json'), 'utf8')) as BoardCircuit | null
    return Array.isArray(circuit?.parts) && Array.isArray(circuit.nets) ? circuit : null
  } catch {
    return null
  }
}

/** Whether a record is of a `board.py` with no board in it yet (`BoardData.empty`), which left nothing to read. */
export const holdsNoBoard = ({ data }: { data?: unknown }): boolean => (data as { empty?: unknown } | null | undefined)?.empty === true

/**
 * The item's newest build that was made and whose folder is there: its number and that folder. Null without one, and
 * while the newest made holds no board yet: an older board is not what `board.py` says.
 */
export function newestGood(
  builds: Pick<MainHost['builds'], 'latest' | 'out'>,
  project: ProjectRef,
  item: string
): { number: number; out: string } | null {
  // All the app keeps of the item: the newest good one is among them however many have failed since.
  for (const record of builds.latest(project, item, Number.MAX_SAFE_INTEGER)) {
    const { number, status } = record
    if (status === 'ok' && holdsNoBoard(record)) return null
    const out = status === 'ok' ? builds.out(project, item, number) : null
    if (out !== null) return { number, out }
  }
  return null
}

const joined = (...words: Array<string | false | undefined>): string => words.filter(Boolean).join(' · ')
const counted = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/** A pin's name where the symbol gives one: not `~`, and not its number again. */
function pinName(part: CircuitPart | undefined, number: string): string {
  const name = part?.pins.find((pin) => pin.number === number)?.name ?? ''
  return name === '~' || name === number ? '' : name
}

function sayBoard(item: string, { outline, layers, parts, nets }: BoardCircuit): Description {
  const size = outline && `${outline.width} x ${outline.height} mm`
  return { label: item, line: joined(BOARD, size, counted(layers, 'layer'), counted(parts.length, 'part'), counted(nets.length, 'net')) }
}

function sayPart({ ref, value, footprint = '', description, lcsc, hand_fit, dnp, line }: CircuitPart): Description {
  return {
    label: ref,
    line: joined(
      `part ${ref}`,
      value,
      footprint.slice(footprint.indexOf(':') + 1),
      description,
      lcsc && `LCSC ${lcsc}`,
      hand_fit && 'fitted by hand',
      dnp && 'not fitted',
      typeof line === 'number' && `board.py line ${line}`
    )
  }
}

function sayPin(circuit: BoardCircuit, rest: string): Description | null {
  const [ref, number] = rest.split('.')
  const part = circuit.parts.find((one) => one.ref === ref)
  if (!part?.pins.some((pin) => pin.number === number)) return null
  const here = ([r, n]: PinOfNet): boolean => r === ref && n === number
  const net = circuit.nets.find((one) => one.pins.some(here))
  const open = circuit.no_connects?.some(here) || circuit.nc_rest?.[ref]?.includes(number)
  const name = pinName(part, number)
  return { label: rest, line: joined(`pin ${rest}${name && ` ${name}`}`, net ? `on net ${net.name}` : open ? 'left open' : 'on no net') }
}

function sayNet(circuit: BoardCircuit, name: string): Description | null {
  const net = circuit.nets.find((one) => one.name === name)
  if (!net) return null
  const parts = new Map(circuit.parts.map((part) => [part.ref, part]))
  const said = net.pins.slice(0, MOST_NET_PINS).map(([ref, number]) => {
    const pin = pinName(parts.get(ref), number)
    return `${ref}.${number}${pin && ` ${pin}`}`
  })
  const more = net.pins.length - said.length
  const pins = `${said.join(', ')}${more > 0 ? ` and ${more} more` : ''}`
  return { label: name, line: joined(`net ${name}`, `${counted(net.pins.length, 'pin')}${pins && `: ${pins}`}`) }
}

/** What a rest of one of the item's refs is in this circuit; null for what the circuit does not have. */
export function describeRest(item: string, circuit: BoardCircuit, rest: string): Description | null {
  if (rest === BOARD) return sayBoard(item, circuit)
  if (PIN.test(rest)) return sayPin(circuit, rest)
  if (DESIGNATOR.test(rest)) {
    const part = circuit.parts.find((one) => one.ref === rest)
    return part ? sayPart(part) : null
  }
  const net = netOf(rest)
  return net === null ? null : sayNet(circuit, net)
}
