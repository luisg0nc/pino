// What a board needs to be made (`KindDef.needs`), read from a build's folder: the reference board's build
// (test/fixtures/reference-build), and copies of it with one thing changed.

import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Need } from '@molda/sdk'
import { afterAll, describe, expect, it } from 'vitest'
import { boardNeeds } from './needs'

const FIXTURE = fileURLToPath(new URL('../test/fixtures/reference-build', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'molda-pino-needs-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const read = (name: string): string => readFileSync(join(FIXTURE, name), 'utf8')

interface Part {
  ref: string
  symbol: string
  footprint: string
  value: string
  lcsc: string
  dnp: boolean
  hand_fit: boolean
}
interface Circuit {
  layers: number
  outline: { width: number; height: number }
  parts: Part[]
}

/** A copy of the reference build with its circuit and its board file changed. */
function buildWith(change: { circuit?: (circuit: Circuit) => void; board?: (text: string) => string } = {}): string {
  const out = mkdtempSync(join(root, 'build-'))
  copyFileSync(join(FIXTURE, 'result.json'), join(out, 'result.json'))
  const circuit = JSON.parse(read('circuit.json')) as Circuit
  change.circuit?.(circuit)
  writeFileSync(join(out, 'circuit.json'), JSON.stringify(circuit))
  writeFileSync(join(out, 'board.kicad_pcb'), (change.board ?? ((text) => text))(read('board.kicad_pcb')))
  return out
}

/** The board file with words added to the `attr` of the footprint of this designator. */
function marked(text: string, ref: string, words: string): string {
  const at = text.indexOf(`(property "Reference" "${ref}"`)
  const start = text.lastIndexOf('\n\t(footprint ', at)
  const attr = text.indexOf('\n\t\t(attr ', start)
  const end = text.indexOf(')', attr)
  return `${text.slice(0, end)} ${words}${text.slice(end)}`
}

/** The board file with a child `(<name> yes)` added to the footprint of this designator, as KiCad 10 writes some flags. */
function flagged(text: string, ref: string, name: string): string {
  const at = text.indexOf(`(property "Reference" "${ref}"`)
  const start = text.lastIndexOf('\n\t(footprint ', at)
  const attr = text.indexOf('\n\t\t(attr ', start)
  return `${text.slice(0, attr)}\n\t\t(${name} yes)${text.slice(attr)}`
}

const needs = (out: string, item = 'ctl'): Promise<Need[]> => boardNeeds(item, out, new AbortController().signal)
const bought = async (out: string): Promise<Need[]> => (await needs(out)).filter((need) => need.group === 'buy')
const lineOf = (lines: Need[], designator: string): Need | undefined => lines.find((line) => line.words?.split(', ').includes(designator))
const part = (circuit: Circuit, ref: string): Part => circuit.parts.find((one) => one.ref === ref)!

const lcsc = (id: string) => ({
  key: `lcsc:${id}`,
  same: `lcsc:${id}`,
  supplier: { name: 'LCSC', id, url: `https://www.lcsc.com/product-detail/${id}.html` }
})
const buy = (id: string, designators: string, name: string): Need => {
  const list = designators.split(', ')
  return {
    ...lcsc(id),
    group: 'buy',
    count: list.length,
    name,
    words: designators,
    ...(list.length === 1 ? { ref: `ctl/${designators}` } : {})
  }
}

describe('the needs of the reference board', () => {
  it('are the board to order and each component to buy once, without the part left unfitted or the mounting holes', async () => {
    expect(await needs(FIXTURE)).toEqual([
      { key: 'board', group: 'order', count: 1, name: 'Circuit board ctl', words: '2 layers, 56 x 44 mm, 1.6 mm thick' },
      buy('C15850', 'C1, C6', '10uF capacitor, 0805'),
      buy('C1538', 'C2', '4.7nF capacitor, 0402'),
      buy('C52923', 'C3, C4, C7', '1uF capacitor, 0402'),
      buy('C1525', 'C5', '100nF capacitor, 0402'),
      buy('C72043', 'D1', 'green LED, 0603'),
      buy('C2286', 'D2', 'red LED, 0603'),
      buy('C910822', 'F1', '500mA fuse, 0805'),
      buy('C165948', 'J1', 'USB-C, USB C Receptacle HRO TYPE-C-31-M-12'),
      buy('C25905', 'R1, R2', '5.1k resistor, 0402'),
      buy('C26083', 'R3', '1M resistor, 0402'),
      buy('C25744', 'R4, R5', '10k resistor, 0402'),
      buy('C11702', 'R6, R7', '1k resistor, 0402'),
      buy('C2886894', 'SW1', 'BOOT, SW SPST TL3342'),
      buy('C5736265', 'U1', 'ESP32-C6-MINI-1'),
      buy('C51118', 'U2', 'AP2112K-3.3, SOT-23-5')
    ])
  })

  it('are the same when the same build is asked again, and name the item asked about', async () => {
    expect(await needs(FIXTURE)).toEqual(await needs(FIXTURE))
    const lines = await needs(FIXTURE, 'sensor')
    expect(lines[0]!.name).toBe('Circuit board sensor')
    expect(lineOf(lines, 'U1')!.ref).toBe('sensor/U1')
  })
})

describe('what is bought', () => {
  it('leaves out a part KiCad keeps out of the BOM, as its test points, mounting holes and fiducials are', async () => {
    const out = buildWith({ board: (text) => marked(marked(text, 'D2', 'exclude_from_bom'), 'R1', 'exclude_from_bom') })
    const lines = await bought(out)
    expect(lineOf(lines, 'D2')).toBeUndefined()
    expect(lineOf(lines, 'R1')).toBeUndefined()
    expect(lineOf(lines, 'R2')).toMatchObject({ count: 1, words: 'R2', ref: 'ctl/R2' })
  })

  it('leaves out a part whose footprint says exclude_from_bom as a child of its own, with a yes', async () => {
    const out = buildWith({ board: (text) => flagged(text, 'D2', 'exclude_from_bom') })
    const lines = await bought(out)
    expect(lineOf(lines, 'D2')).toBeUndefined()
    expect(lineOf(lines, 'R2')).toMatchObject({ count: 2, words: 'R1, R2' })
  })

  it('buys a component the circuit calls H1, though an unnamed mounting hole of the board has that reference', async () => {
    const out = buildWith({ circuit: (circuit) => void (part(circuit, 'R2').ref = 'H1') })
    expect(lineOf(await bought(out), 'H1')).toMatchObject({ count: 2, words: 'H1, R1' })
  })

  it('takes a part that is soldered by hand, which is bought all the same', async () => {
    const out = buildWith({ circuit: (circuit) => void (part(circuit, 'J1').hand_fit = true) })
    expect(lineOf(await bought(out), 'J1')).toMatchObject({ count: 1 })
  })

  it('is one line for one LCSC part, whatever board.py calls each', async () => {
    const out = buildWith({
      circuit: (circuit) => {
        Object.assign(part(circuit, 'R2'), { value: '5k1' })
      }
    })
    expect(lineOf(await bought(out), 'R1')).toMatchObject({ count: 2, words: 'R1, R2', name: '5.1k / 5k1 resistor, 0402' })
  })
})

describe('a part with no LCSC number', () => {
  const unnumbered = (change: (circuit: Circuit) => void = () => {}): string =>
    buildWith({
      circuit: (circuit) => {
        for (const one of circuit.parts) one.lcsc = ''
        change(circuit)
      }
    })

  it('is merged with those of the same symbol, value and footprint, and has no word for itself and no supplier', async () => {
    const line = lineOf(await bought(unnumbered()), 'R1')!
    expect(line).toMatchObject({ count: 2, words: 'R1, R2', name: '5.1k resistor, 0402' })
    expect(line).not.toHaveProperty('same')
    expect(line).not.toHaveProperty('supplier')
  })

  it('is apart from one whose value, footprint or symbol differs', async () => {
    for (const change of [{ value: '4.7k' }, { footprint: 'Resistor_SMD:R_0603_1608Metric' }, { symbol: 'Device:R_Small' }]) {
      const lines = await bought(unnumbered((circuit) => void Object.assign(part(circuit, 'R2'), change)))
      expect(lineOf(lines, 'R1')!.words).toBe('R1')
      expect(lineOf(lines, 'R2')!.key).not.toBe(lineOf(lines, 'R1')!.key)
    }
  })

  it('keeps its key when its designators change, and the key has no space and only ASCII', async () => {
    const value = (circuit: Circuit): void => {
      for (const ref of ['R1', 'R2']) part(circuit, ref).value = '5,1 kΩ ±1 %'
    }
    const before = lineOf(await bought(unnumbered(value)), 'R1')!
    const after = lineOf(
      await bought(
        unnumbered((circuit) => {
          value(circuit)
          part(circuit, 'R1').ref = 'R21'
          part(circuit, 'R2').ref = 'R22'
        })
      ),
      'R21'
    )!
    expect(after.key).toBe(before.key)
    expect(before.key).toMatch(/^[\x21-\x7e]{1,100}$/)
  })
})

describe('the words of a line', () => {
  it('name the designators in the order a person counts them', async () => {
    const out = buildWith({ circuit: (circuit) => void (part(circuit, 'R1').ref = 'R10') })
    expect(lineOf(await bought(out), 'R2')!.words).toBe('R2, R10')
  })

  it('end at a whole designator and say how many more, where there are too many to name', async () => {
    const out = buildWith({
      circuit: (circuit) => {
        const one = part(circuit, 'R1')
        circuit.parts = Array.from({ length: 1000 }, (_, at) => ({ ...one, ref: `R${at + 1}` }))
      }
    })
    const [line] = await bought(out)
    expect(line!.count).toBe(1000)
    expect(line!.words!.length).toBeLessThanOrEqual(2000)
    const [, named, more] = /^(R1, R2, .*R\d+) and (\d+) more$/.exec(line!.words!)!
    expect(named!.split(', ').length + Number(more)).toBe(1000)
  })
})

describe('the board to order', () => {
  it('has the layers, size and thickness of the build', async () => {
    const out = buildWith({
      circuit: (circuit) => {
        circuit.layers = 4
        Object.assign(circuit.outline, { width: 30, height: 20.25 })
      },
      board: (text) => text.replace('(thickness 1.6)', '(thickness 0.8)')
    })
    expect((await needs(out))[0]!.words).toBe('4 layers, 30 x 20.25 mm, 0.8 mm thick')
  })
})

describe('a build there is nothing to read of', () => {
  it('needs nothing where board.py has no board in it yet', async () => {
    const out = mkdtempSync(join(root, 'empty-'))
    writeFileSync(join(out, 'result.json'), JSON.stringify({ verdict: 'ok', empty: true }))
    expect(await needs(out)).toEqual([])
  })

  it('is refused in words, not answered as needing nothing, where a file cannot be read', async () => {
    const unread = 'the build’s folder has no board that can be read'
    await expect(needs(mkdtempSync(join(root, 'none-')))).rejects.toThrow(unread)
    await expect(needs(buildWith({ board: () => 'not a board' }))).rejects.toThrow(unread)
    await expect(needs(buildWith({ board: (text) => text.slice(0, 2000) }))).rejects.toThrow(unread)
    const noCircuit = buildWith()
    rmSync(join(noCircuit, 'circuit.json'))
    await expect(needs(noCircuit)).rejects.toThrow(unread)
  })

  it('stops when the app aborts', async () => {
    const stop = new AbortController()
    stop.abort()
    await expect(boardNeeds('ctl', FIXTURE, stop.signal)).rejects.toThrow()
  })
})
