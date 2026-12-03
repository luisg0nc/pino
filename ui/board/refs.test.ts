import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from 'vitest'
import { hitTest, Index } from './hit'
import { readBoard } from './parse'
import { boxOfTarget, missingWords, netOf, netRef, readRef, refOf, targetOfHit, toBoard, toKicad, wordsOf } from './refs'

const fixture = (path: string): string => readFileSync(resolve(__dirname, '../../test/fixtures', path), 'utf8')
const board = readBoard(fixture('boards/tiny.kicad_pcb'))

// The names the engine, main and the views have to write alike.
test("a net's ref is written as main and the engine write it", () => {
  const cases = JSON.parse(fixture('net-refs.json')) as Array<Record<string, string>> | { cases: Array<Record<string, string>> }
  const list = Array.isArray(cases) ? cases : cases.cases
  expect(list.length).toBeGreaterThan(0)
  for (const one of list) {
    const [name, ref] = Object.values(one) as [string, string]
    expect([name, netRef(name)]).toEqual([name, ref])
    expect(netOf(ref)).toBe(name)
  }
})

test('a point goes from the file to the board frame and back', () => {
  expect(toBoard({ x: 99.52, y: 100 })).toEqual({ x: -0.48, y: 0 })
  expect(toKicad({ x: -0.48, y: 0 })).toEqual({ x: 99.52, y: 100 })
})

test('writes the ref of a part, a pad and a net, and reads each back', () => {
  for (const [target, ref] of [
    [{ kind: 'part', ref: 'R1' }, 'ctl/R1'],
    [{ kind: 'pad', ref: 'U1', number: '3' }, 'ctl/U1.3'],
    [{ kind: 'net', name: 'USB D+/a' }, 'ctl/net:USB%20D+%2Fa']
  ] as const) {
    expect(refOf('ctl', target)).toBe(ref)
    expect(readRef('ctl', ref)).toEqual(target)
  }
})

test('the item and its board are the whole board; a ref of another item, or of nothing drawn, is none', () => {
  expect(readRef('ctl', 'ctl')).toBe('board')
  expect(readRef('ctl', 'ctl/board')).toBe('board')
  expect(readRef('ctl', 'psu/R1')).toBeNull()
  expect(readRef('ctl', 'ctl/track:abc')).toBeNull()
})

test('writes no ref for a footprint with no designator, nor one over 200 characters', () => {
  expect(refOf('ctl', { kind: 'part', ref: 'footprint 1234abcd' })).toBeNull()
  expect(refOf('ctl', { kind: 'net', name: 'N'.repeat(300) })).toBeNull()
})

test('a click takes a part, a pad or a net: copper that is no pad is its net', () => {
  const index = new Index(board)
  const opts = { visible: new Set(board.copper), active: 'F.Cu', tol: 0.05 }
  const [pad, track, part] = hitTest(index, { x: 99.52, y: 100 }, opts)
  expect(targetOfHit(pad!)).toEqual({ kind: 'pad', ref: 'R1', number: '1' })
  expect(targetOfHit(track!)).toEqual({ kind: 'net', name: 'A' })
  expect(targetOfHit(part!)).toEqual({ kind: 'part', ref: 'R1' })
  // A pad on no net is still a pad; copper on no net is nothing.
  expect(targetOfHit({ ...track!, target: { ...(track!.target as never as object), net: '' } as never })).toBeNull()
})

test('names the thing under the pointer', () => {
  const index = new Index(board)
  const opts = { visible: new Set(board.copper), active: 'B.Cu', tol: 0.05 }
  const said = (x: number, y: number) => wordsOf(hitTest(index, { x, y }, opts)[0]!)
  expect(said(104.0625, 100.95)).toBe('U1.1 K1 · net GND')
  // Over U1.2, which is on the back: seen from the top it is the via.
  expect(wordsOf(hitTest(index, { x: 104.0625, y: 99.05 }, { ...opts, active: 'F.Cu' })[0]!)).toBe('via · net A')
  expect(said(95, 103)).toBe('pour on bottom copper · net GND')
  expect(wordsOf(hitTest(index, { x: 99.52, y: 98.5 }, { ...opts, active: 'F.Cu' })[0]!)).toBe('track on top copper · net A')
  expect(wordsOf(hitTest(index, { x: 100, y: 99.6 }, { ...opts, active: 'F.Cu' }).find((h) => h.target.type === 'footprint')!)).toBe('R1 · 10k')
})

test('says in words what of a ref the board lacks, and nothing for what it has', () => {
  expect(missingWords(board, { kind: 'part', ref: 'R1' })).toBeNull()
  expect(missingWords(board, { kind: 'pad', ref: 'U1', number: '3' })).toBeNull()
  expect(missingWords(board, { kind: 'net', name: 'A' })).toBeNull()
  expect(missingWords(board, { kind: 'part', ref: 'U9' })).toBe('U9 is not on this board.')
  expect(missingWords(board, { kind: 'pad', ref: 'U1', number: '9' })).toBe('U1.9 is not on this board.')
  expect(missingWords(board, { kind: 'net', name: 'VBUS' })).toBe('Net VBUS has no copper on this board.')
  for (const target of [{ kind: 'part', ref: 'U9' }, { kind: 'pad', ref: 'U9', number: '1' }, { kind: 'net', name: 'VBUS' }] as const) {
    expect(boxOfTarget(board, target)).toBeNull()
  }
})

test('boxes a part, a pad and all the copper of a net', () => {
  expect(boxOfTarget(board, { kind: 'part', ref: 'R1' })!.x0).toBeCloseTo(99.09)
  const net = boxOfTarget(board, { kind: 'net', name: 'A' })!
  expect(net.y0).toBeLessThan(96.1)
  expect(net.x1).toBeGreaterThan(104)
})
