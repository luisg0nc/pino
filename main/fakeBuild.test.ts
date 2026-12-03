// The fixtures the views are tested and shown with, and what pino's stand-in engine writes of them into a build's folder:
// the files the views read, and what a board.py of a test makes it change.

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { checkCircuit } from '../ui/sheet/ink'
import { checkSheet } from '../ui/sheet/types'
import { readBoard } from '../ui/board/parse'

const FAKE = resolve(__dirname, '../test/fake-engine.mjs')
const FIXTURE = resolve(__dirname, '../test/fixtures/reference-build')
/** What the Schematic and Board views read of a build. */
const VIEWED = ['board.kicad_pcb', 'filled/board.kicad_pcb', 'schematic.svg', 'sheet.json', 'circuit.json', 'placement.json']

const text = (folder: string, name: string): string => readFileSync(join(folder, name), 'utf8')
const json = <T = Record<string, unknown>>(folder: string, name: string): T => JSON.parse(text(folder, name)) as T

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'molda-pino-fake-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** Asks the stand-in over its serve protocol, one request after another, and gives what it answered each. */
function ask(...requests: object[]): Array<Record<string, any>> {
  const lines = requests.map((one, id) => JSON.stringify({ id, ...one })).join('\n')
  const said = execFileSync(process.execPath, [FAKE, 'serve'], { input: `${lines}\n`, encoding: 'utf8' })
  return said.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, any>)
}

/** A build of a board whose board.py says `boardPy`, into a folder of this name. */
function buildOf(name: string, boardPy: string): string {
  const [project, out, store, cache] = ['project', 'out', 'store', 'cache'].map((one) => join(root, name, one)) as [string, string, string, string]
  for (const folder of [project, out, store, cache]) mkdirSync(folder, { recursive: true })
  writeFileSync(join(project, 'board.py'), boardPy)
  expect(ask({ op: 'build', project, out, store, cache, number: 1 })[0]).toMatchObject({ ok: true })
  return out
}

const partsOf = (folder: string) => {
  const refs = (list: string[]): string[] => [...list].sort()
  return {
    circuit: refs(checkCircuit(json(folder, 'circuit.json'))!.parts.map((p) => p.ref)),
    sheet: refs(checkSheet(json(folder, 'sheet.json'))!.symbols.map((s) => s.ref)),
    board: refs(readBoard(text(folder, 'board.kicad_pcb')).footprints.map((f) => f.ref)),
    filled: refs(readBoard(text(folder, 'filled/board.kicad_pcb')).footprints.map((f) => f.ref)),
    placement: refs(Object.keys(json<{ poses: object }>(folder, 'placement.json').poses))
  }
}

test('every part of the reference circuit is on the fixture’s sheet, board and placement', () => {
  const parts = partsOf(FIXTURE)
  expect(parts.circuit.length).toBeGreaterThan(20)
  for (const [where, refs] of Object.entries(parts)) expect([where, refs.filter((ref) => parts.circuit.includes(ref))]).toEqual([where, parts.circuit])
})

test('a build holds the fixture’s board, sheet, drawing and placement, byte for byte', () => {
  const out = buildOf('plain', '# a board\n')
  for (const name of VIEWED) expect([name, text(out, name) === text(FIXTURE, name)]).toEqual([name, true])
})

test('a board.py can have a part left out of the board, the circuit, the sheet and the placement', () => {
  const out = buildOf('removed', '# fake: remove D2\n# fake: remove R7\n')
  const whole = partsOf(FIXTURE)
  const left = partsOf(out)
  for (const [where, refs] of Object.entries(left)) {
    expect([where, refs]).toEqual([where, whole[where as keyof typeof whole].filter((ref) => ref !== 'D2' && ref !== 'R7')])
  }
  const circuit = checkCircuit(json(out, 'circuit.json'))!
  expect(circuit.nets.flatMap((n) => n.pins).filter(([ref]) => ref === 'D2' || ref === 'R7')).toEqual([])
  // The rest of the board file is as it was.
  const [before, after] = [FIXTURE, out].map((folder) => readBoard(text(folder, 'filled/board.kicad_pcb')))
  expect([after!.tracks.length, after!.zones.length, after!.warnings]).toEqual([before!.tracks.length, before!.zones.length, before!.warnings])
  // KiCad's drawing is not redrawn.
  expect(text(out, 'schematic.svg')).toBe(text(FIXTURE, 'schematic.svg'))
})

test('a move and a part left out hold together in one build', () => {
  const out = buildOf('both', '# fake: move R1 2 1\n# fake: remove D2\n')
  const at = (folder: string) => readBoard(text(folder, 'filled/board.kicad_pcb')).footprints.find((f) => f.ref === 'R1')!.pos
  expect([at(out).x - at(FIXTURE).x, at(out).y - at(FIXTURE).y].map((v) => Math.round(v * 1e3) / 1e3)).toEqual([2, -1])
  expect(partsOf(out).placement).not.toContain('D2')
})

test('a comparison of two builds says what moved, and which parts came and went', () => {
  const from = buildOf('old', '# fake: remove R7\n')
  const to = buildOf('new', '# fake: remove D2\n# fake: move R1 2 0\n')
  const [answer] = ask({ op: 'diff', from, to })
  expect(answer!.data.moved.map((m: { ref: string }) => m.ref)).toEqual(['R1'])
  expect(answer!.changes.layout).toEqual(['moves 1 part: R1'])
  expect(answer!.changes.circuit).toEqual(['adds R7', 'removes D2'])
  expect(existsSync(join(to, 'result.json'))).toBe(true)
})
