import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { type BoardSetup, finding, setUpTools } from './testTools'

const root = mkdtempSync(join(tmpdir(), 'molda-pino-tools-'))
const made: BoardSetup[] = []
const setUp = (env?: Record<string, string>): BoardSetup => {
  const one = setUpTools(root, env)
  made.push(one)
  return one
}
const built = async (board = '', id = 'ctl'): Promise<BoardSetup> => {
  const t = setUp()
  await t.build(id, board)
  return t
}
const findingsIn = (said: string): string[] => said.split('\n').filter((line) => line.startsWith('['))

/** The reference board, built once for the tests that only read it. */
let reference: BoardSetup
beforeAll(async () => {
  reference = setUpTools(root)
  await reference.build('ctl')
})
afterEach(async () => {
  await Promise.all(made.splice(0).map((one) => one.client.dispose()))
})
afterAll(async () => {
  await reference.client.dispose()
  rmSync(root, { recursive: true, force: true })
})

const BOARD_TOOLS: Array<[string, Record<string, unknown>]> = [
  ['check', {}],
  ['measure', { what: 'vias' }],
  ['nets', {}],
  ['trace', { pin: 'U2.1' }],
  ['ratsnest', {}]
]

describe('the tools', () => {
  it("are pino's, those it keeps at hand loaded from the start", () => {
    expect([...reference.tools.keys()].sort()).toEqual(['check', 'measure', 'nets', 'parts', 'ratsnest', 'trace'])
    const loaded = [...reference.tools.values()].filter((tool) => tool.alwaysLoad).map((tool) => tool.name)
    expect(loaded.sort()).toEqual(['check', 'measure', 'nets', 'parts'])
    for (const [name] of BOARD_TOOLS) expect(Object.keys(reference.tools.get(name)!.input), name).toContain('item')
  })
})

describe('which board', () => {
  it('says a board with nothing on it yet is none to read, though an older build of it had one', async () => {
    const t = await built()
    await t.build('ctl', 'from pino import Board\nb = Board("ctl", layers=2)\n')
    for (const [name, input] of BOARD_TOOLS) {
      expect(await t.call(name, input), name).toEqual({ text: 'ctl has no board yet: board.py has no parts and no outline.', refused: true })
    }
  })

  it('refuses a board with no good build', async () => {
    const t = setUp()
    t.item('ctl')
    for (const [name, input] of BOARD_TOOLS) {
      expect(await t.call(name, input), name).toEqual({ text: 'ctl has no build to check yet.', refused: true })
    }
    await t.build('ctl', '# fake: fail\n')
    expect(await t.call('check')).toEqual({ text: 'ctl has no build to check yet.', refused: true })
  })

  it('refuses a good build whose folder has gone', async () => {
    const t = await built()
    t.prune('ctl', 1)
    expect(await t.say('nets')).toBe('ctl has no build to check yet.')
  })

  it('refuses in a project with no pino board', async () => {
    const t = setUp()
    t.item('box', 'torno', 'part')
    expect(await t.call('nets')).toEqual({ text: 'This project has no pino board yet.', refused: true })
    expect(await t.say('nets', { item: 'box' })).toBe('box is not a pino board. This project has no pino board yet.')
  })

  it('asks which of two boards, and takes it from item or from a ref', async () => {
    const t = await built()
    await t.build('psu')
    t.item('box', 'torno', 'part')
    expect(await t.call('nets')).toEqual({
      text: 'This project has more than one board: ctl, psu. Say which with item, or write a ref such as ctl/U1.',
      refused: true
    })
    expect(await t.say('nets', { item: 'psu', net: 'VBUS' })).toContain('psu/net:VBUS')
    expect(await t.say('nets', { net: 'psu/net:VBUS' })).toContain('psu/net:VBUS')
    expect(await t.say('trace', { pin: 'psu/U2.1' })).toContain('psu/U2.1')
    expect(await t.say('nets', { item: 'box' })).toBe('box is not a pino board. The boards: ctl, psu.')
    expect(await t.say('measure', { what: 'gap', a: 'ctl/U2', b: 'psu/J1' })).toBe('ctl and psu are two boards: ask about one at a time.')
    expect(await t.say('nets', { item: 'ctl', part: 'psu/U2' })).toBe('ctl and psu are two boards: ask about one at a time.')
  })

  it('says when what it reads is not of the newest save', async () => {
    const t = await built()
    t.is.status = 'building'
    expect(await t.say('nets')).toContain('A newer build is on its way (build_wait waits for it): this is of #1.')
    t.is.status = undefined
    await t.build('ctl', '# fake: fail\n')
    expect(await t.say('measure', { what: 'vias' })).toContain('#2 failed: this is of #1.')
  })
})

describe('check', () => {
  it('lists the rows and the findings of the newest good build, with refs and places, capped', async () => {
    const said = await reference.say('check')
    expect(said.split('\n')[0]).toBe('ctl · On #1: 0 errors, 46 warnings, 80 unrouted')
    expect(said).toContain('Electrical rules: pass')
    expect(said).toContain('Copper: not run')
    expect(said).toMatch(/^\[warning\] drc \w+ · .* · at \(-?\d+\.\d\d, -?\d+\.\d\d\) mm · ctl\/\w+/m)
    expect(findingsIn(said)).toHaveLength(40)
    expect(said).toMatch(/^and \d+ more: narrow with source or near$/m)
  })

  it('narrows by source, severity and what a finding is near, by either form of a ref', async () => {
    expect(findingsIn(await reference.say('check', { source: 'model3d' }))).toHaveLength(2)
    expect(await reference.say('check', { severity: 'info' })).toContain('[info] board.py nc_rest')
    const near = await reference.say('check', { near: 'C3' })
    for (const line of findingsIn(near)) expect(line).toMatch(/\bC3\b|at \(/)
    expect(await reference.say('check', { near: 'ctl/C3' })).toBe(near)
    expect(await reference.say('check', { source: 'nothing' })).toContain('No finding matches.')
    expect(await reference.call('check', { near: 'R99' })).toMatchObject({ refused: true, text: expect.stringContaining('No part R99') })
  })

  it('writes a net of a finding as a ref', async () => {
    const t = await built(`# fake: no-findings\n${finding({ nets: ['/SPI/MOSI 1'] })}`)
    expect(await t.say('check')).toContain('[warning] drc clearance · too close · ctl/net:%2FSPI%2FMOSI%201')
  })

  it("lists the parts check's findings, which the build's file does not hold", async () => {
    const t = await built(`# fake: no-findings\n${finding({ source: 'parts', code: 'part_stock_low', message: 'C1 is low', refs: ['C1'] })}`)
    const said = await t.say('check')
    expect(said).toContain('Parts at JLC: warn')
    expect(findingsIn(said)).toEqual(['[warning] parts part_stock_low · C1 is low · ctl/C1'])
  })

  it('tells of a failed newest build, and of the good one the others read', async () => {
    const t = await built()
    await t.build('ctl', '# fake: fail\n')
    const said = await t.say('check')
    expect(said.split('\n')[0]).toBe('ctl · On #2: board.py failed at line 12: invalid syntax')
    expect(said).toContain('Electrical rules: not run')
    expect(findingsIn(said)).toEqual(['[error] board.py syntax_error · invalid syntax · board.py line 12'])
    expect(said).toContain('#2 failed: measure, nets, trace and ratsnest read #1.')
    // Its folder gone, the record says what it can.
    t.prune('ctl', 2)
    expect(findingsIn(await t.say('check'))).toEqual(['[error] board.py syntax_error · board.py line 12: invalid syntax'])
  })

  it('says how many findings the engine left out', async () => {
    const t = await built()
    // The fake caps none: this is what the real engine writes past 200.
    const file = join(t.store, 'builds', 'ctl', '1', 'result.json')
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), truncated: 7 }))
    expect(await t.say('check')).toContain('The engine left out 7 findings past its first 200.')
  })
})

describe('measure', () => {
  it('gives numbers from the board file and names the build, for either form of a ref', async () => {
    const said = await reference.say('measure', { what: 'distance', a: 'U2', b: 'J1' })
    expect(said).toMatch(/^distance U2 to J1: \d+\.\d\d mm \(ctl\/U2, ctl\/J1\)\. From the board file of ctl #1\.$/)
    expect(await reference.say('measure', { what: 'distance', a: 'ctl/U2', b: 'ctl/J1' })).toBe(said)
    expect(await reference.say('measure', { what: 'gap', a: 'U2.1', b: 'ctl/U2.5' })).toMatch(/^gap U2\.1 to U2\.5: \d+\.\d\d mm, copper edge to copper edge \(ctl\/U2\.1, ctl\/U2\.5\)\. From/)
    expect(await reference.say('measure', { what: 'vias' })).toBe('vias on the board: 0. From the board file of ctl #1.')
    expect(await reference.say('measure', { what: 'length', net: 'ctl/net:VBUS' })).toContain('length of VBUS: 0.00 mm')
    expect(await reference.say('measure', { what: 'length', net: 'net:VBUS' })).toContain('(ctl/net:VBUS)')
    expect(await reference.say('measure', { what: 'edge', a: 'net:VBUS' })).toContain('from the board edge')
  })

  it("measures the routed board while its route is current, and names the route", async () => {
    const t = await built()
    await t.route('ctl')
    await t.build('ctl')
    expect(await t.say('measure', { what: 'width', net: 'VBUS' })).toMatch(/^width of VBUS: min 0\.25, max 0\.25 mm .*From the board file of ctl #2 \(route r1\)\.$/)
    expect(await t.say('trace', { pin: 'U2.1' })).toContain('joined by')
    // A part moved: the copper is stale, and the numbers are the unrouted board's.
    await t.build('ctl', '# fake: move U2 1 0\n')
    expect(await t.say('measure', { what: 'width', net: 'VBUS' })).toBe('width of VBUS: it has no track yet (ctl/net:VBUS). From the board file of ctl #3.')
  })

  it('answers an unknown name with the nearest ones, and says what a measure needs', async () => {
    expect(await reference.call('measure', { what: 'edge', a: 'ctl/U9' })).toMatchObject({ refused: true, text: expect.stringContaining('No part U9. Nearest: U1, U2') })
    expect(await reference.say('measure', { what: 'gap', a: 'U2' })).toBe('A gap is between two things: give a and b.')
    expect(await reference.say('measure', { what: 'length' })).toBe('A length is of a net: give net.')
    expect(await reference.say('measure', { what: 'width', net: 'VBUSS' })).toContain('No net VBUSS. Nearest: VBUS')
    expect(await reference.say('measure', { what: 'edge', a: 'U2.99' })).toContain('U2 has no pad 99. Its pads: ')
    expect(await reference.say('measure', { what: 'edge', a: 'track:nope' })).toBe('No track nope on this board.')
  })
})

describe('nets and trace', () => {
  it('lists a net by part and pin', async () => {
    const said = await reference.say('nets', { net: 'VBUS' })
    expect(said).toContain('net VBUS (supply, ctl/net:VBUS), 6 pins: ')
    expect(said).toContain('U2.1 VIN')
    expect(await reference.say('nets', { net: 'ctl/VBUS' })).toBe(said)
    expect(await reference.say('nets', { net: 'VBUSS' })).toContain('No net VBUSS. Nearest: VBUS')
  })

  it("lists a part's pins with their nets", async () => {
    const said = await reference.say('nets', { part: 'ctl/U2' })
    expect(said.split('\n')[0]).toMatch(/^U2 .+ \(ctl\/U2\), \d+ pins:$/)
    expect(said).toContain('U2.1 VIN: VBUS')
    expect(said).toContain('U2.4 NC: not connected')
    expect(await reference.say('nets', { part: 'U99' })).toContain('No part U99. Nearest: ')
  })

  it('lists every net with its size and its ref', async () => {
    const said = await reference.say('nets')
    expect(said).toContain('VBUS (supply): 6 pins · ctl/net:VBUS')
    expect(said.split('\n').filter((line) => /\(\w+\): \d+ pins? · ctl\/net:\S+$/.test(line))).toHaveLength(14)
  })

  it('follows a pin, and says it is not joined on an unrouted board', async () => {
    const said = await reference.say('trace', { pin: 'U2.1' })
    expect(said).toContain('U2.1 VIN (ctl/U2.1) is on net VBUS (ctl/net:VBUS) with 5 other pins: ')
    expect(said).toMatch(/\d+ groups: /)
    expect(said).toContain('U2.1 not joined yet')
    expect(said).not.toContain('joined by')
    expect(await reference.say('trace', { pin: 'U2.4' })).toBe('U2.4 NC (ctl/U2.4) is not connected to any net.')
    expect(await reference.call('trace', { pin: 'U2' })).toEqual({ text: 'trace follows a pin: write it as U1.3.', refused: true })
  })
})

describe('ratsnest', () => {
  it('gives the score and each open connection by part and pin', async () => {
    const said = await reference.say('ratsnest')
    expect(said.split('\n')[0]).toBe('Placement of ctl #1: score 81.178, 4 crossings, 205.89 mm of open connections.')
    expect(said).toMatch(/^VBUS: \w+\.\w+ to \w+\.\w+, \d+\.\d\d mm$/m)
    expect(said).toContain('A ref is ctl/<part>, ctl/<part>.<pad> or ctl/net:<net>.')
  })
})
