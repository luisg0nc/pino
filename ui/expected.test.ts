// fixtures/reference-build/expected.json is what the app's specs of pino's views check the window against: they read it
// as a file, since they import nothing of the toolkit. Here it is held to the board file and to pino's colours.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from 'vitest'
import { readBoard } from './board/parse'
import { PINO_CSS } from './colours'

const read = (name: string): string => readFileSync(resolve(__dirname, '../test/fixtures/reference-build', name), 'utf8')
const expected = JSON.parse(read('expected.json')) as {
  board: {
    box: object
    footprints: number
    smdPad: { name: string; center: { x: number; y: number }; w: number; h: number }
    u1FirstPad: object
    topPads: Record<string, Array<[x0: number, y0: number, x1: number, y1: number]>>
  }
  colours: { light: Record<string, string>; dark: Record<string, string> }
}
const board = readBoard(read('filled/board.kicad_pcb'))

test("says the board's box, its footprints and the two pads the specs press", () => {
  expect(expected.board.box).toEqual(board.box)
  expect(expected.board.footprints).toBe(board.footprints.length)
  // The largest plain pad of the top: copper over many pixels, however the board is fitted, with no hole in it.
  const largest = board.footprints
    .flatMap((f) => f.pads)
    .filter((p) => p.kind === 'smd' && p.shape !== 'custom' && p.copper.join() === 'F.Cu')
    .sort((a, b) => Math.min(b.w, b.h) - Math.min(a.w, a.h))[0]!
  expect(expected.board.smdPad).toEqual({ name: `${largest.fp.ref}.${largest.number}`, center: largest.center, w: largest.w, h: largest.h })
  expect(expected.board.u1FirstPad).toEqual(board.footprints.find((f) => f.ref === 'U1')!.pads[0]!.center)
})

test("gives each part of the circuit its pads on top, four at most, where the board file puts them", () => {
  const parts = (JSON.parse(read('circuit.json')) as { parts: Array<{ ref: string }> }).parts.map((p) => p.ref)
  expect(Object.keys(expected.board.topPads).sort()).toEqual([...parts].sort())
  for (const [ref, boxes] of Object.entries(expected.board.topPads)) {
    const pads = board.footprints.find((f) => f.ref === ref)!.pads.filter((p) => p.copper.includes('F.Cu'))
    expect(boxes.length, ref).toBe(Math.min(pads.length, 4))
    for (const box of boxes) {
      const near = pads.some((p) => [p.box.x0, p.box.y0, p.box.x1, p.box.y1].every((side, i) => Math.abs(side - box[i]!) < 0.001))
      expect(near, ref).toBe(true)
    }
  }
})

test("says pino's colours as they are written for each theme", () => {
  const [light = '', dark = ''] = PINO_CSS.replace(/\/\*[\s\S]*?\*\//g, '').split('@media')
  const declared = (css: string) => Object.fromEntries([...css.matchAll(/(--pino-[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]))
  expect(expected.colours).toEqual({ light: declared(light), dark: declared(dark) })
})
