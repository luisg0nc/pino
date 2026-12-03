import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from 'vitest'
import { hitTest, Index, nextHit, type HitOpts } from './hit'
import { readBoard } from './parse'

const text = readFileSync(resolve(__dirname, '../../test/fixtures/boards/tiny.kicad_pcb'), 'utf8')
const board = readBoard(text)
const index = new Index(board)
const opts: HitOpts = { visible: new Set(['F.Cu', 'B.Cu']), active: 'F.Cu', tol: 0.1 }
const kinds = (p: { x: number; y: number }, o = opts) => hitTest(index, p, o).map((h) => h.target.type)

test('hits a pad before the track under it, and cycles on a repeat', () => {
  const hits = hitTest(index, { x: 99.52, y: 100 }, opts)
  expect(hits.map((h) => h.target.type)).toEqual(['pad', 'track', 'footprint'])
  expect(hits[0]!.target).toMatchObject({ number: '1', net: 'A' })
  expect(nextHit(hits, null)).toBe(hits[0])
  expect(nextHit(hits, hits[0]!.target)).toBe(hits[1])
  expect(nextHit(hits, hits[2]!.target)).toBe(hits[0])
  expect(nextHit([], null)).toBeNull()
})

test('hits a track by its own width, with its net: along a segment and along an arc', () => {
  expect(hitTest(index, { x: 99.52, y: 98.5 }, opts)[0]!.target).toMatchObject({ type: 'track', net: 'A' })
  expect(hitTest(index, { x: 99.812893, y: 96.292893 }, opts)[0]!.target).toMatchObject({ type: 'track', net: 'A' })
})

test('finds a near miss within the tolerance, after what is exactly there', () => {
  expect(kinds({ x: 101.9, y: 97.36 })).toEqual(['track'])
  expect(kinds({ x: 101.9, y: 97.7 })).toEqual([])
})

test('prefers copper on the layer being looked at', () => {
  const at = { x: 104.0625, y: 100.95 } // U1.1, on the back, over the zone.
  expect(hitTest(index, at, { ...opts, active: 'B.Cu' })[0]!.target).toMatchObject({ type: 'pad', number: '1' })
  expect(kinds(at, { ...opts, visible: new Set(['F.Cu']) })).toEqual([])
})

test("hits a net's pour where it is filled", () => {
  expect(hitTest(index, { x: 95, y: 103 }, { ...opts, active: 'B.Cu' })[0]!.target).toMatchObject({ type: 'zone', net: 'GND' })
})

test('never hits a teardrop', () => {
  const drops = new Index(readBoard(text.replace('(name "GND_B.Cu")', '(name "GND_B.Cu") (attr (teardrop (type padvia)))')))
  expect(hitTest(drops, { x: 95, y: 103 }, { ...opts, active: 'B.Cu' })).toEqual([])
})
