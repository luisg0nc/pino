import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BuildRecord } from '@molda/sdk'
import { afterAll, describe, expect, it } from 'vitest'
import { type BoardCircuit, describeRest, newestGood, itemRef, lasts, netOf, netRef, readCircuit, readings, splitRef } from './refs'
import { netRefOf } from './tools/boards'

const FIXTURES = fileURLToPath(new URL('../test/fixtures/', import.meta.url))
/** The engine says the same of these (engine/tests/test_refs.py). */
const CASES = JSON.parse(readFileSync(join(FIXTURES, 'net-refs.json'), 'utf8')) as Array<[string, string]>

const root = mkdtempSync(join(tmpdir(), 'molda-pino-refs-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const reference = async (): Promise<BoardCircuit> => (await readCircuit(join(FIXTURES, 'reference-build')))!

describe("a net's ref", () => {
  it("is written as the engine writes it, and leads back to the net's own name", () => {
    expect(CASES.map(([name]) => [name, netRef(name)])).toEqual(CASES)
    expect(CASES.map(([, rest]) => netOf(rest))).toEqual(CASES.map(([name]) => name))
  })

  it('holds no white space, whatever the name holds', () => {
    const all = String.fromCharCode(...Array.from({ length: 0x10000 }, (_, i) => i).filter((i) => i < 0xd800 || i > 0xdfff))
    expect(netRef(all)).not.toMatch(/[\s/]/)
    expect(netOf(netRef(all))).toBe(all)
  })

  it.each(['VBUS', 'net:', 'net:a b', 'net:a/b', 'net:50%', 'net:%2', 'net:%FF', 'net:a%2fb', 'net:%56BUS', 'U1', 'U1.3'])(
    'reads no name out of %j, which it does not write',
    (rest) => expect(netOf(rest)).toBeNull()
  )

  it('is the whole of the rule: a whole ref of over 200 characters is none, and is never cut', () => {
    const most = 200 - 'ctl/net:'.length
    expect(itemRef('ctl', netRef('N'.repeat(most)))).toHaveLength(200)
    expect(itemRef('ctl', netRef('N'.repeat(most + 1)))).toBeUndefined()
    expect(itemRef('ctl', netRef(`${'N'.repeat(most - 2)} `))).toBeUndefined()
  })
})

describe('what lasts after another build', () => {
  it.each(['board', 'U1', 'U1.3', 'J1.A4', 'net:VBUS', 'net:SPI%20CLK'])('%s lasts', (rest) => expect(lasts(rest)).toBe(true))

  it.each(['track:3f', 'via:3f', 'zone:3f', 'u1', 'U1.', 'net:', 'net:a b', 'boards'])('%s does not', (rest) => expect(lasts(rest)).toBe(false))
})

describe('what a ref is, by circuit.json', () => {
  const of = async (rest: string) => describeRest('ctl', await reference(), rest)

  it('says the board', async () => {
    expect(await of('board')).toEqual({ label: 'ctl', line: 'board · 56 x 44 mm · 2 layers · 22 parts · 14 nets' })
  })

  it('says a part by its designator: its value, its footprint and what the circuit says of it', async () => {
    expect(await of('U2')).toEqual({
      label: 'U2',
      line: expect.stringMatching(/^part U2 · AP2112K-3\.3 · SOT-23-5 · .+ · LCSC C51118 · board\.py line \d+$/)
    })
  })

  it('says a part that is not fitted, and leaves out what the circuit does not say', async () => {
    const line = (await of('R9'))!.line
    expect(line).toContain('part R9 · 0R DNP · R_0402_1005Metric')
    expect(line).toContain('not fitted')
    expect(line).not.toContain('LCSC')
  })

  it("says a pin with its name and its net", async () => {
    expect(await of('U2.1')).toEqual({ label: 'U2.1', line: 'pin U2.1 VIN · on net VBUS' })
  })

  it('says a pin that is left open, and gives no name that is its number again', async () => {
    expect(await of('U2.4')).toEqual({ label: 'U2.4', line: expect.stringMatching(/^pin U2\.4( \S+)? · left open$/) })
    expect((await of('R1.1'))!.line).toBe('pin R1.1 · on net CC1')
  })

  it('says a net with its pins', async () => {
    expect(await of('net:VBUS')).toEqual({ label: 'VBUS', line: expect.stringMatching(/^net VBUS · \d+ pins: F1\.2, .*U2\.1 VIN/) })
    expect((await of('net:CC1'))!.line).toBe('net CC1 · 2 pins: J1.A5 CC1, R1.1')
  })

  it('names at most 12 pins of a net, and counts the others', async () => {
    const line = (await of('net:GND'))!.line
    expect(line).toMatch(/ and \d+ more$/)
    expect(line.slice(line.indexOf(': ') + 2).split(', ')).toHaveLength(12)
  })

  it('leads each of two nets that differ by a space and an underscore back to its own', () => {
    const circuit: BoardCircuit = {
      layers: 2,
      parts: [],
      nets: [
        { name: 'SPI CLK', pins: [['U1', '1']] },
        { name: 'SPI_CLK', pins: [['U1', '2'], ['R1', '1']] },
        { name: 'a/b%', pins: [] }
      ]
    }
    expect(describeRest('ctl', circuit, 'net:SPI%20CLK')).toEqual({ label: 'SPI CLK', line: 'net SPI CLK · 1 pin: U1.1' })
    expect(describeRest('ctl', circuit, 'net:SPI_CLK')).toEqual({ label: 'SPI_CLK', line: 'net SPI_CLK · 2 pins: U1.2, R1.1' })
    expect(describeRest('ctl', circuit, 'net:a%2Fb%25')).toEqual({ label: 'a/b%', line: 'net a/b% · 0 pins' })
  })

  it.each(['U99', 'U2.99', 'H1', 'net:NOPE', 'net:SPI CLK', 'track:3f', 'constructor', 'U2.1.1', ''])('knows no %j', async (rest) => {
    expect(await of(rest)).toBeNull()
  })

  it('reads no circuit where there is none, or one that is not a circuit', async () => {
    expect(await readCircuit(join(root, 'not-there'))).toBeNull()
    for (const text of ['not json', 'null', '{"parts": 3, "nets": []}', '{"parts": []}']) {
      writeFileSync(join(root, 'circuit.json'), text)
      expect(await readCircuit(root)).toBeNull()
    }
  })
})

describe('the newest good build', () => {
  const record = (number: number, status: 'ok' | 'failed') => ({ number, status }) as BuildRecord
  const builds = (records: BuildRecord[], folders: Record<number, string>) => ({
    latest: (_: unknown, __: string, most = 1) => records.slice(0, most),
    out: (_: unknown, __: string, number: number) => folders[number] ?? null
  })
  const project = { id: 'p', dir: '/p', name: 'lamp' }

  it('is the first that was made, however many failed after it', () => {
    const records = [record(30, 'failed'), ...Array.from({ length: 20 }, (_, i) => record(29 - i, 'failed')), record(4, 'ok'), record(3, 'ok')]
    expect(newestGood(builds(records, { 4: '/four', 3: '/three' }), project, 'ctl')).toEqual({ number: 4, out: '/four' })
  })

  it('passes over a newer one whose folder is gone', () => {
    expect(newestGood(builds([record(5, 'ok'), record(4, 'ok')], { 4: '/four' }), project, 'ctl')).toEqual({ number: 4, out: '/four' })
  })

  it('is none while the newest that was made holds no board yet, not an older one that does', () => {
    const empty = { ...record(5, 'ok'), data: { empty: true } } as BuildRecord
    expect(newestGood(builds([empty, record(4, 'ok')], { 5: '/five', 4: '/four' }), project, 'ctl')).toBeNull()
  })

  it('is none without a build that was made, or without its folder', () => {
    expect(newestGood(builds([record(1, 'failed')], { 1: '/one' }), project, 'ctl')).toBeNull()
    expect(newestGood(builds([record(1, 'ok')], {}), project, 'ctl')).toBeNull()
  })
})

describe('a net as the rest of a ref', () => {
  it('keeps a plain name as it is', () => {
    expect(netRef('USB_D+')).toBe('net:USB_D+')
    expect(netOf('net:USB_D+')).toBe('USB_D+')
  })

  it('percent-encodes white space, / and %, and nothing else', () => {
    expect(netRef('/IO/SDA 1%')).toBe('net:%2FIO%2FSDA%201%25')
    expect(netRef('a\tb c')).toBe('net:a%09b%C2%A0c')
  })

  it('leads each ref back to its own net', () => {
    for (const name of ['A B', 'A_B', 'A%20B', '/A/B', 'é {x}']) expect(netOf(netRef(name))).toBe(name)
    expect(netRef('A B')).not.toBe(netRef('A_B'))
  })

  it('is null for what is no net, or is not encoded as one', () => {
    expect(netOf('U1')).toBeNull()
    expect(netOf('net:')).toBeNull()
    expect(netOf('net:50%')).toBeNull()
  })
})

describe("a net's ref as the tools write it", () => {
  it('is the ref by the one rule', () => {
    expect(netRefOf('ctl', 'SPI CLK')).toBe('ctl/net:SPI%20CLK')
  })

  it("is the net's name as pino writes it, whole, where the net has no ref", () => {
    const name = 'N'.repeat(200)
    expect(netRefOf('ctl', name)).toBe(`net:${name}`)
  })
})

describe('a name as it was written', () => {
  it('is split from the item before its first slash, when that could be an item', () => {
    expect(splitRef('ctl/U1')).toEqual({ item: 'ctl', rest: 'U1' })
    expect(splitRef('ctl/net:VBUS')).toEqual({ item: 'ctl', rest: 'net:VBUS' })
    expect(splitRef('net:a/b')).toEqual({ rest: 'net:a/b' })
    expect(splitRef('/U1')).toEqual({ rest: '/U1' })
    expect(splitRef('U1')).toEqual({ rest: 'U1' })
  })

  it("is read as a ref's rest first when it was written as a ref, and as pino's own first when not", () => {
    expect(readings({ rest: 'net:A%20B', asRef: true })).toEqual(['net:A B', 'net:A%20B'])
    expect(readings({ rest: 'net:A%20B', asRef: false })).toEqual(['net:A%20B', 'net:A B'])
    expect(readings({ rest: 'U1', asRef: true })).toEqual(['U1'])
  })
})
