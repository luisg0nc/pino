import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Feature } from '@molda/sdk'
import { afterAll, describe, expect, it } from 'vitest'
import { boardFeatures } from './features'
import { boardKind } from './kind'

// The reference board as the real engine wrote it: 56 x 44 mm and 1.6 mm thick, every part on top. The features are in
// the item's frame as the scene draws the board: its bottom face at z 0 and its top copper at the board's thickness.
const FIXTURE = fileURLToPath(new URL('../test/fixtures/reference-build', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'molda-pino-features-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const fixture = (name: string): string => readFileSync(join(FIXTURE, name), 'utf8')

/** A build's folder with the fixture's circuit and board file, or what `files` says in their place; null leaves one out. */
function outOf(files: { circuit?: string | null; pcb?: string | null } = {}, folder = mkdtempSync(join(root, 'out-'))): string {
  mkdirSync(folder, { recursive: true })
  const { circuit, pcb } = files
  if (circuit === undefined) copyFileSync(join(FIXTURE, 'circuit.json'), join(folder, 'circuit.json'))
  else if (circuit !== null) writeFileSync(join(folder, 'circuit.json'), circuit)
  if (pcb === undefined) copyFileSync(join(FIXTURE, 'board.kicad_pcb'), join(folder, 'board.kicad_pcb'))
  else if (pcb !== null) writeFileSync(join(folder, 'board.kicad_pcb'), pcb)
  return folder
}

/** The board file with one footprint's block changed. */
const footprint = (ref: string, change: (block: string) => string): string =>
  fixture('board.kicad_pcb').replace(/\n\t\(footprint [\s\S]*?\n\t\)(?=\n)/g, (block) =>
    block.includes(`(property "Reference" "${ref}"`) ? change(block) : block
  )

const thick = (mm: number): string => fixture('board.kicad_pcb').replace('(thickness 1.6)', `(thickness ${mm})`)

const OUT = outOf()
const features = (rest: string | null, out = OUT) => boardFeatures('ctl', rest === null ? 'ctl' : `ctl/${rest}`, out)

const corners = (z: number): [number, number, number][] => [[-28, -22, z], [28, -22, z], [28, 22, z], [-28, 22, z]]
const BOARD_FEATURES: Feature[] = [
  { type: 'outline', points: corners(1.6), normal: [0, 0, 1] },
  { type: 'box', min: [-28, -22, 0], max: [28, 22, 1.6] }
]
const J1_COURTYARD: [number, number][] = [[-5.32, -12.58], [-5.32, -22], [5.32, -22], [5.32, -12.58]]
const j1 = (z: number, up: 1 | -1): Feature[] => [
  { type: 'point', at: [0, -17.85, z] },
  { type: 'axis', at: [0, -17.85, z], direction: [0, 0, up] },
  { type: 'outline', points: J1_COURTYARD.map(([x, y]) => [x, y, z]), normal: [0, 0, up] }
]

describe('the features of a ref of a board', () => {
  it.each([null, 'board'])('gives the board (%s) its outline on top and a box down to its bottom face', async (rest) => {
    await expect(features(rest)).resolves.toEqual(BOARD_FEATURES)
  })

  it('gives a part on top its pose, an axis up and its courtyard, all at the height of the board’s thickness', async () => {
    await expect(features('J1')).resolves.toEqual(j1(1.6, 1))
  })

  it('takes the height from the board’s own thickness, whatever it is', async () => {
    const out = outOf({ pcb: thick(0.8) })
    await expect(features('J1', out)).resolves.toEqual(j1(0.8, 1))
    await expect(features(null, out)).resolves.toEqual([
      { type: 'outline', points: corners(0.8), normal: [0, 0, 1] },
      { type: 'box', min: [-28, -22, 0], max: [28, 22, 0.8] }
    ])
  })

  it('gives a part on the back an axis down, with its pose and courtyard on the bottom face', async () => {
    const out = outOf({ pcb: footprint('J1', (block) => block.replace('(layer "F.Cu")', '(layer "B.Cu")')) })
    await expect(features('J1', out)).resolves.toEqual(j1(0, -1))
  })

  it('keeps a turned part’s courtyard where the board has it', async () => {
    const [point, , outline] = (await features('SW1'))!
    expect(point).toEqual({ type: 'point', at: [-25, 11.75, 1.6] })
    expect(outline).toEqual({ type: 'outline', normal: [0, 0, 1], points: [[-28, 16, 1.6], [-22, 16, 1.6], [-22, 7.5, 1.6], [-28, 7.5, 1.6]] })
  })

  it('gives a courtyard of many sides in order', async () => {
    const [, , outline] = (await features('U1'))!
    expect(outline).toMatchObject({ type: 'outline', points: expect.arrayContaining([[6.85, 10.55, 1.6], [-6.85, 10.55, 1.6]]) })
    expect((outline as { points: unknown[] }).points).toHaveLength(8)
  })

  it('gives the outer loop alone of a board with a cut inside it', async () => {
    const cut = '\n\t(gr_circle\n\t\t(center 100 100)\n\t\t(end 105 100)\n\t\t(layer "Edge.Cuts")\n\t)\n)'
    const out = outOf({ pcb: fixture('board.kicad_pcb').replace(/\n\)\s*$/, cut) })
    await expect(features(null, out)).resolves.toEqual(BOARD_FEATURES)
  })

  it('gives no outline of a courtyard that encloses nothing, as of a mounting hole’s two rings', async () => {
    await expect(features('H1')).resolves.toEqual([
      { type: 'point', at: [-24.5, 18.5, 1.6] },
      { type: 'axis', at: [-24.5, 18.5, 1.6], direction: [0, 0, 1] }
    ])
  })

  it('gives no outline of a part with no courtyard', async () => {
    const out = outOf({ pcb: footprint('J1', (block) => block.replaceAll('.CrtYd', '.User')) })
    await expect(features('J1', out)).resolves.toEqual(j1(1.6, 1).slice(0, 2))
  })

  it.each(['J1.A4', 'U1.3', 'net:VBUS_IN'])('has none for %s, a pin or a net', async (rest) => {
    await expect(features(rest)).resolves.toEqual([])
  })

  it('has none for a part of the circuit that is not on the board', async () => {
    const out = outOf({ pcb: footprint('J1', () => '') })
    await expect(features('J1', out)).resolves.toEqual([])
  })

  it.each(['R99', 'U1.999', 'net:NOPE', 'track:1', 'J1/x'])('does not know %s', async (rest) => {
    await expect(features(rest)).resolves.toBeNull()
  })

  it('does not know another item’s ref', async () => {
    await expect(boardFeatures('ctl', 'lamp/J1', OUT)).resolves.toBeNull()
    await expect(boardFeatures('ctl', 'ctl2', OUT)).resolves.toBeNull()
  })

  it('reads the folder it is handed, and not a newer build’s beside it', async () => {
    const builds = mkdtempSync(join(root, 'builds-'))
    const first = outOf({}, join(builds, '1'))
    outOf({ pcb: footprint('J1', (block) => block.replace(/\(at 100 117\.85\)/, '(at 110 117.85)')) }, join(builds, '2'))
    await expect(features('J1', first)).resolves.toEqual(j1(1.6, 1))
    await expect(features('J1', join(builds, '2'))).resolves.toMatchObject([{ at: [10, -17.85, 1.6] }, {}, {}])
  })

  it.each([
    ['no circuit', { circuit: null }],
    ['a circuit that is not JSON', { circuit: 'oops' }],
    ['no board file', { pcb: null }],
    ['a board file that is none', { pcb: 'oops' }]
  ])('says in words that a build with %s cannot be read', async (_what, files) => {
    await expect(features('J1', outOf(files))).rejects.toThrow('the build’s folder has no board that can be read')
  })

  it('is what the board’s kind answers, from the build the app hands it', async () => {
    const kind = boardKind({ newest: () => null, engine: { request: () => Promise.reject(new Error('not asked')) }, folders: async () => ({ store: '', cache: '' }) })
    const item = { id: 'ctl', toolkit: 'pino', kind: 'board', dir: root }
    const context = { project: { id: 'p', dir: root, name: 'lamp' }, build: { number: 3, out: OUT }, signal: new AbortController().signal }
    await expect(kind.features!('ctl/J1', item, context)).resolves.toEqual(j1(1.6, 1))
  })
})
