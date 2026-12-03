import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from 'vitest'
import { bakeBatches, edgeLoops, outlineEdges } from './batches'
import { readBoard } from './parse'

const fixture = (path: string): string => readFileSync(resolve(__dirname, '../../test/fixtures', path), 'utf8')
const reference = readBoard(fixture('reference-build/filled/board.kicad_pcb'))
const tiny = readBoard(fixture('boards/tiny.kicad_pcb'))

test('bakes the reference board into batches by layer, net and width', () => {
  const batches = bakeBatches(reference)
  const layers = new Set(batches.map((b) => b.layer))
  for (const layer of ['F.Cu', 'B.Cu', 'F.SilkS', 'Edge.Cuts']) expect(layers).toContain(layer)
  expect([...layers].filter((l) => !['F.Cu', 'B.Cu', 'F.SilkS', 'B.SilkS', 'Edge.Cuts'].includes(l))).toEqual([])
  // Every pad with copper is drawn once, whatever the number of layers it is on.
  const withCopper = reference.footprints.flatMap((f) => f.pads).filter((p) => p.copper.length > 0 && p.kind !== 'np_thru_hole')
  expect(batches.filter((b) => b.kind === 'pad').reduce((n, b) => n + b.items.length, 0)).toBe(withCopper.length)
  const keys = batches.map((b) => `${b.layer}|${b.net}|${b.kind}|${b.width}|${b.through}`)
  expect(new Set(keys).size).toBe(keys.length)
})

test('keeps what is of one net and one width on one layer together', () => {
  // The tiny board's net A has two segments and an arc, all 0.25 wide on the top.
  const tracks = bakeBatches(tiny).filter((b) => b.kind === 'track')
  expect(tracks.map((b) => [b.layer, b.net, b.width, b.items.length])).toEqual([['F.Cu', 'A', 0.25, 3]])
})

test('keeps through pads apart from the pads of one side, and drills every hole', () => {
  const batches = bakeBatches(reference)
  expect(batches.filter((b) => b.kind === 'pad' && b.through).flatMap((b) => b.items).length).toBeGreaterThan(0)
  const drilled = reference.footprints.flatMap((f) => f.pads).filter((p) => p.drill).length
  expect(batches.filter((b) => b.kind === 'hole').reduce((n, b) => n + b.items.length, 0)).toBe(drilled + reference.vias.length)
})

test('draws no teardrop as a pour, and no keep-out as copper', () => {
  expect(bakeBatches(tiny).filter((b) => b.kind === 'zone').map((b) => [b.layer, b.net])).toEqual([['B.Cu', 'GND']])
})

test("bakes a keep-out's outline on each copper layer it keeps out of, a footprint's own among them", () => {
  const keepouts = bakeBatches(reference).filter((b) => b.kind === 'keepout')
  expect(keepouts.map((b) => b.layer).sort()).toContain('F.Cu')
  expect(keepouts.map((b) => b.layer).sort()).toContain('B.Cu')
  const antenna = reference.zones.find((z) => z.name === 'Antenna')!
  expect(keepouts.find((b) => b.layer === 'B.Cu')!.items.some((i) => i.p === 'poly' && i.pts === antenna.outline)).toBe(true)
})

test('chains the edge cuts into the loops the board is filled by', () => {
  expect(edgeLoops(tiny)).toHaveLength(1)
  expect(edgeLoops(tiny)[0]).toHaveLength(4)
  const loops = edgeLoops(reference)
  expect(loops).toHaveLength(1)
  const xs = loops[0]!.map((p) => p.x)
  expect([Math.min(...xs), Math.max(...xs)].map((v) => Math.round(v))).toEqual([72, 128])
})

// KiCad keeps a pour with holes in it as one outline, joined to each hole by a slit: out along it and back.
test("leaves a fill's slits out of its outline", () => {
  const at = (x: number, y: number) => ({ x, y })
  const holed = [at(0, 0), at(4, 4), at(4, 6), at(6, 6), at(6, 4), at(4, 4), at(0, 0), at(10, 0), at(10, 10), at(0, 10)]
  const edges = outlineEdges(holed)
  expect(edges).toHaveLength(8)
  expect(edges.some(([a, b]) => (a.x === 0 && b.x === 4) || (a.x === 4 && b.x === 0))).toBe(false)
})
