// Ported from pino at 1f9cdc7 (app/src/renderer/sheet/ink.test.ts), for what is on the sheet and what is clicked.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Mark } from '@molda/sdk'
import { describe, expect, test } from 'vitest'
import { netRef as mainNetRef } from '../../main/refs'
import { checkCircuit, contentBox, markData, markPlace, netRef, restOf, targetAt, targetBox, targetOf, words, type Target } from './ink'
import { checkSheet } from './types'

const fixture = (name: string): any => JSON.parse(readFileSync(resolve(__dirname, '../../test/fixtures', name), 'utf8'))
const sheet = checkSheet(fixture('reference-build/sheet.json'))!
const circuit = checkCircuit(fixture('reference-build/circuit.json'))!
const u2 = sheet.symbols.find((s) => s.ref === 'U2')!
const vin = u2.pins.find((p) => p.number === '1')!
const pins = sheet.symbols.flatMap((s) => s.pins)
const farFromPins = (p: { x: number; y: number }): boolean => pins.every((pin) => Math.hypot(pin.x - p.x, pin.y - p.y) > 2)

describe('what is clicked on the sheet', () => {
  test('finds a pin before its wire', () => {
    expect(targetAt(sheet, { x: vin.x + 0.3, y: vin.y })).toEqual({ kind: 'pin', ref: 'U2', number: '1' })
  })

  test('finds a symbol by its box', () => {
    expect(targetAt(sheet, { x: (u2.x0 + u2.x1) / 2, y: (u2.y0 + u2.y1) / 2 })).toEqual({ kind: 'part', ref: 'U2' })
  })

  test('finds a net by its wire, its label or its power symbol', () => {
    const mid = (w: (typeof sheet.wires)[number]) => ({ x: (w.a[0] + w.b[0]) / 2, y: (w.a[1] + w.b[1]) / 2 })
    const wire = sheet.wires.find((w) => farFromPins(mid(w)))!
    expect(targetAt(sheet, { x: mid(wire).x, y: mid(wire).y + 0.4 })).toEqual({ kind: 'net', name: wire.net })
    for (const spot of [sheet.labels.find(farFromPins)!, sheet.power.find(farFromPins)!]) expect(targetAt(sheet, spot)).toEqual({ kind: 'net', name: spot.net })
  })

  test('finds nothing on bare paper', () => {
    expect(targetAt(sheet, { x: 1, y: 1 })).toBeNull()
  })
})

describe('refs', () => {
  test("names a net as pino's main side does", () => {
    for (const [name, rest] of fixture('net-refs.json') as Array<[string, string]>) {
      expect(netRef(name)).toBe(rest)
      expect(netRef(name)).toBe(mainNetRef(name))
      expect(targetOf(rest)).toEqual({ kind: 'net', name })
    }
  })

  test.each<[Target, string]>([
    [{ kind: 'part', ref: 'U2' }, 'U2'],
    [{ kind: 'pin', ref: 'J1', number: 'A4' }, 'J1.A4'],
    [{ kind: 'net', name: 'SPI CLK' }, 'net:SPI%20CLK']
  ])('writes and reads %j', (target, rest) => {
    expect(restOf(target)).toBe(rest)
    expect(targetOf(rest)).toEqual(target)
  })

  test.each(['board', '', 'net:', 'net:a b', 'net:%zz', 'track:1234', 'U2.'])('reads no target in %j', (rest) => {
    expect(targetOf(rest)).toBeNull()
  })
})

describe('where a target stands', () => {
  test('a part is its symbol, a pin its place, a net all it is drawn with', () => {
    expect(targetBox(sheet, { kind: 'part', ref: 'U2' })).toEqual({ x0: u2.x0, y0: u2.y0, x1: u2.x1, y1: u2.y1 })
    expect(targetBox(sheet, { kind: 'pin', ref: 'U2', number: '1' })).toEqual({ x0: vin.x, y0: vin.y, x1: vin.x, y1: vin.y })
    const gnd = targetBox(sheet, { kind: 'net', name: 'GND' })!
    expect(gnd.x1 - gnd.x0).toBeGreaterThan(20)
  })

  test.each<Target>([
    { kind: 'part', ref: 'R99' },
    { kind: 'pin', ref: 'U2', number: '99' },
    { kind: 'net', name: 'NOPE' }
  ])('nowhere for what the sheet lacks: %j', (target) => {
    expect(targetBox(sheet, target)).toBeNull()
  })

  test('the drawing is the frames of the blocks with a margin, or the whole paper without any', () => {
    const box = contentBox(sheet)
    for (const f of sheet.frames) {
      expect(box.x0).toBeLessThan(f.x0)
      expect(box.y1).toBeGreaterThan(f.y1)
    }
    expect(box.x1 - box.x0).toBeLessThan(sheet.paper.width)
    expect(contentBox({ ...sheet, frames: [] })).toEqual({ x0: 0, y0: 0, x1: 420, y1: 297 })
  })
})

describe('the words of what is on the sheet', () => {
  test('a part, its footprint and the nets on its pins', () => {
    expect(words(sheet, circuit, { kind: 'part', ref: 'U2' })).toEqual({ head: 'U2 AP2112K-3.3', lines: ['SOT-23-5 · LCSC C51118', '5 pins, 4 used · VBUS, GND, +3V3'] })
  })

  test('says that a part is not fitted', () => {
    expect(words(sheet, circuit, { kind: 'part', ref: 'R9' }).lines[0]).toContain('not fitted')
  })

  test('a pin and its net, and a net and its pins', () => {
    expect(words(sheet, circuit, { kind: 'pin', ref: 'U2', number: '1' })).toEqual({ head: 'U2.1 VIN', lines: ['net VBUS'] })
    expect(words(sheet, circuit, { kind: 'net', name: 'VBUS' })).toEqual({ head: 'net VBUS', lines: ['6 pins: F1.2, R9.2, C1.1, C3.1, U2.1, U2.3'] })
  })

  test('goes by the sheet alone where there is no circuit', () => {
    expect(words(sheet, null, { kind: 'part', ref: 'U2' }).head).toBe('U2')
    expect(words(sheet, null, { kind: 'pin', ref: 'U2', number: '1' }).lines).toEqual(['net VBUS'])
    expect(words(sheet, null, { kind: 'net', name: 'VBUS' }).lines[0]).toMatch(/^\d+ pins: /)
  })

  test.each([null, 7, {}, { parts: [] }, { parts: [{ ref: 1 }], nets: [] }, { parts: [], nets: [{ name: 'a', pins: 3 }] }])('takes %j for no circuit', (json) => {
    expect(checkCircuit(json)).toBeNull()
  })
})

describe('marks on the sheet', () => {
  const mark = (data: unknown, over: Partial<Mark> = {}): Mark => ({
    id: '1', item: 'main', kind: 'pin', note: '', status: 'draft', by: 'person', madeAt: '', anchor: { in: 'view', view: 'main/schematic', data }, ...over
  })

  test('keeps the place and what was pointed at, and follows a part or a pin to where this build draws it', () => {
    const data = markData('main', { x: 10.123456, y: 20 }, { kind: 'pin', ref: 'U2', number: '1' })
    expect(data).toEqual({ x: 10.1235, y: 20, ref: 'main/U2.1' })
    expect(markPlace(sheet, 'main/schematic', mark(data))).toEqual({ x: vin.x, y: vin.y })
    expect(markPlace(sheet, 'main/schematic', mark({ x: 1, y: 2, ref: 'main/U2' }))).toEqual({ x: u2.x1, y: u2.y0 })
  })

  test('stays where it was pointed on a net, on bare paper, and where the part is gone or there is no sheet', () => {
    expect(markData('main', { x: 5, y: 6 }, null)).toEqual({ x: 5, y: 6 })
    for (const data of [{ x: 5, y: 6 }, { x: 5, y: 6, ref: 'main/net:GND' }, { x: 5, y: 6, ref: 'main/R99' }]) {
      expect(markPlace(sheet, 'main/schematic', mark(data))).toEqual({ x: 5, y: 6 })
    }
    expect(markPlace(null, 'main/schematic', mark({ x: 5, y: 6, ref: 'main/U2' }))).toEqual({ x: 5, y: 6 })
  })

  test('shows no mark of another view, none resolved, and none whose data is no place', () => {
    for (const one of [
      mark({ x: 1, y: 2 }, { status: 'resolved' }),
      mark({ x: 1, y: 2 }, { anchor: { in: 'view', view: 'main/board', data: { x: 1, y: 2 } } }),
      mark({ x: 1, y: 2 }, { anchor: { in: 'scene', ref: null, point: [1, 2, 3] } }),
      mark(null),
      mark({ x: '1', y: 2 })
    ]) {
      expect(markPlace(sheet, 'main/schematic', one)).toBeNull()
    }
  })
})
