// What a ref of a board has for the app's link checks (`KindDef.features`), read from the folder of the build the app
// hands over and no other. All in millimetres in the item's frame, as the scene draws the board (`scene.ts`): the
// outline's centre at x and y 0, Z up, the bottom face at z 0 and the top copper at the board's own thickness. A part
// on top stands at that height and one on the back at 0.
//
// The board is its outline, the rectangle circuit.json says (notches, round corners and what is cut inside are left
// out), and its box. A part is its pose, the way its side faces and its courtyard, as pino's reader of the board file
// takes them. Pins and nets have none.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Feature, Ref, Vec3 } from '@molda/sdk'
import { type Board, type Footprint, readBoard } from '../ui/board/parse'
import { BOARD, type BoardCircuit, DESIGNATOR, describeRest, readCircuit } from './refs'
import { toBoard } from './tools/board/coords'

/** The most points of an outline the app takes. */
const MOST_POINTS = 2000
const UNREAD = 'the build’s folder has no board that can be read'

/** The circuit and the board file of the build in this folder. Throws, in words, where either cannot be read. */
async function buildIn(out: string): Promise<{ circuit: BoardCircuit; board: Board }> {
  const circuit = await readCircuit(out)
  const text = await readFile(join(out, 'board.kicad_pcb'), 'utf8').catch(() => '')
  // The reader never throws: of a text that is no board it makes an empty one, 1.6 mm thick.
  if (!circuit || !text.startsWith('(kicad_pcb')) throw new Error(UNREAD)
  return { circuit, board: readBoard(text) }
}

function boardFeaturesOf({ circuit, board }: { circuit: BoardCircuit; board: Board }): Feature[] {
  const { width, height } = circuit.outline ?? {}
  if (!Number.isFinite(width) || !Number.isFinite(height)) throw new Error(UNREAD)
  const [x, y, top] = [width! / 2, height! / 2, board.thickness]
  return [
    { type: 'outline', points: [[-x, -y, top], [x, -y, top], [x, y, top], [-x, y, top]], normal: [0, 0, 1] },
    { type: 'box', min: [-x, -y, 0], max: [x, y, top] }
  ]
}

function partFeaturesOf(part: Footprint, thickness: number): Feature[] {
  const back = part.side === 'B'
  const z = back ? 0 : thickness
  const up: Vec3 = [0, 0, back ? -1 : 1]
  const at = (point: Footprint['pos']): Vec3 => {
    const { x, y } = toBoard(point)
    return [x, y, z]
  }
  const features: Feature[] = [
    { type: 'point', at: at(part.pos) },
    { type: 'axis', at: at(part.pos), direction: up }
  ]
  // The reader's stand-in for a missing courtyard is not one, and rings it cannot chain may leave less than a polygon.
  const { outline, outlineFrom } = part
  if (outlineFrom === 'courtyard' && outline.length >= 3 && outline.length <= MOST_POINTS) {
    features.push({ type: 'outline', points: outline.map(at), normal: up })
  }
  return features
}

/** The features of `ref`, a ref of the item `item`, in the build in `out`; null for a ref it does not know. */
export async function boardFeatures(item: string, ref: Ref, out: string): Promise<Feature[] | null> {
  if (ref !== item && !ref.startsWith(`${item}/`)) return null
  const rest = ref === item ? BOARD : ref.slice(item.length + 1)
  const build = await buildIn(out)
  if (rest === BOARD) return boardFeaturesOf(build)
  if (DESIGNATOR.test(rest)) {
    // A mounting hole is on the board and is no part of the circuit.
    const part = build.board.footprints.find((one) => one.ref === rest)
    if (part) return partFeaturesOf(part, build.board.thickness)
  }
  // A part that is not on the board, a pin and a net have none.
  return describeRest(item, build.circuit, rest) ? [] : null
}
