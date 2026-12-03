import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkSheet, netShapes } from './types'

const text = readFileSync(resolve(__dirname, '../../test/fixtures/reference-build/sheet.json'), 'utf8')
const fresh = (): any => JSON.parse(text)

describe('checkSheet', () => {
  it("takes the reference build's pino.sheet/1 as it is", () => {
    const json = fresh()
    expect(checkSheet(json)).toBe(json)
    expect([json.symbols.length, json.power.length, json.wires.length, json.labels.length, json.frames.length]).toEqual([22, 28, 83, 19, 3])
  })

  it.each([null, undefined, 'pino.sheet/1', 7, [], {}])('refuses what is no sheet: %j', (value) => {
    expect(checkSheet(value)).toBeNull()
  })

  it.each<[string, (sheet: any) => void]>([
    ['another format', (s) => (s.schema = 'pino.sheet/2')],
    ['no format', (s) => delete s.schema],
    ['no paper', (s) => delete s.paper],
    ['a paper with no width', (s) => delete s.paper.width],
    ['no list of wires', (s) => (s.wires = {})],
    ['a symbol with no ref', (s) => delete s.symbols[0].ref],
    ['a symbol with a box of words', (s) => (s.symbols[0].x0 = '1')],
    ['a symbol whose pins are no list', (s) => (s.symbols[0].pins = null)],
    ['a pin that is nothing', (s) => (s.symbols[0].pins[0] = null)],
    ['a pin with no place', (s) => delete s.symbols[0].pins[0].x],
    ['a pin whose net is a number', (s) => (s.symbols[0].pins[0].net = 3)],
    ['a power symbol with no net', (s) => delete s.power[0].net],
    ['a wire with an end of one number', (s) => (s.wires[0].a = [1])],
    ['a wire with no net', (s) => delete s.wires[0].net],
    ['a label with no place', (s) => delete s.labels[0].y],
    ['a frame with no title', (s) => delete s.frames[0].title]
  ])('refuses %s', (_what, spoil) => {
    const sheet = fresh()
    spoil(sheet)
    expect(checkSheet(sheet)).toBeNull()
  })

  it('takes a pin left open, whose net is null', () => {
    const sheet = fresh()
    sheet.symbols[0].pins[0].net = null
    expect(checkSheet(sheet)).not.toBeNull()
  })
})

it('netShapes gives everything a net is drawn with on the sheet', () => {
  const sheet = checkSheet(fresh())!
  const { wires, spots, pins } = netShapes(sheet, 'VBUS')
  expect(pins.length).toBeGreaterThan(0)
  expect(wires.every((w) => w.net === 'VBUS')).toBe(true)
  expect(spots.length).toBe([...sheet.labels, ...sheet.power].filter((s) => s.net === 'VBUS').length)
  expect(netShapes(sheet, 'no such net')).toEqual({ wires: [], spots: [], pins: [] })
})
