import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readBoard } from './parse'

const fixture = (path: string): string => readFileSync(resolve(__dirname, '../../test/fixtures', path), 'utf8')
const tinyText = fixture('boards/tiny.kicad_pcb')
const tiny = readBoard(tinyText)
const filled = fixture('reference-build/filled/board.kicad_pcb')
const reference = readBoard(filled)
const part = (board: ReturnType<typeof readBoard>, ref: string) => board.footprints.find((f) => f.ref === ref)!
/** How often the file itself names a node at this depth, as its tabs say it: counted apart from the reader. */
const inFile = (text: string, head: string, depth = 1): number => text.match(new RegExp(`^\\t{${depth}}\\(${head}[\\s]`, 'gm'))?.length ?? 0

describe('reading a board', () => {
  it('reads the tiny board: parts, pads, tracks, an arc, a via and a zone', () => {
    expect(tiny.footprints.map((f) => f.ref).sort()).toEqual(['R1', 'U1'])
    expect(tiny.footprints.flatMap((f) => f.pads)).toHaveLength(5)
    expect(part(tiny, 'R1').pads.map((p) => p.net)).toEqual(['A', 'GND'])
    expect(part(tiny, 'U1').side).toBe('B')
    expect(tiny.tracks).toHaveLength(3)
    expect(tiny.tracks.filter((t) => t.arc)).toHaveLength(1)
    expect(tiny.vias).toHaveLength(1)
    expect(tiny.zones.filter((z) => !z.keepout && !z.teardrop)).toHaveLength(1)
    expect(tiny.nets).toEqual(['A', 'GND'])
    expect(tiny.copper).toEqual(['F.Cu', 'B.Cu'])
    expect(tiny.box).toEqual({ x0: 90, y0: 95, x1: 110, y1: 105 })
    expect(tiny.warnings).toEqual([])
  })

  it('reads every footprint, pad, track, via and zone of the reference board, filled', () => {
    expect([reference.footprints.length, reference.footprints.flatMap((f) => f.pads).length, reference.tracks.length, reference.vias.length, reference.zones.length]).toEqual(
      // A pad is a footprint's, a level down, and so is a zone of a footprint's own.
      [inFile(filled, 'footprint'), inFile(filled, 'pad', 2), inFile(filled, 'segment') + inFile(filled, 'arc'), inFile(filled, 'via'), inFile(filled, 'zone') + inFile(filled, 'zone', 2)]
    )
    expect(reference.footprints).toHaveLength(26)
    expect(reference.footprints.flatMap((f) => f.pads)).toHaveLength(132)
    expect(reference.zones.flatMap((z) => z.fills)).toHaveLength(1)
    expect(reference.warnings).toEqual([])
  })

  // KiCad writes such a zone in the board's own coordinates, not the footprint's.
  it("reads a footprint's own keep-out, such as an antenna's, where the file puts it", () => {
    const antenna = reference.zones.find((z) => z.name === 'Antenna')!
    expect(antenna).toMatchObject({ keepout: true, layers: ['F.Cu', 'B.Cu'], fills: [] })
    expect(antenna.box).toEqual({ x0: 78.4, y0: 57.6, x1: 121.6, y1: 78 })
  })

  it('says how thick the board and its copper are', () => {
    expect(reference.thickness).toBe(1.6)
    expect(reference.copperUm).toBe(35)
  })

  it('takes the courtyard as the outline of a part, and says where an outline came from', () => {
    const r1 = part(tiny, 'R1')
    expect(r1.outlineFrom).toBe('courtyard')
    expect([r1.box.x0, r1.box.y0, r1.box.x1, r1.box.y1].map((v) => +v.toFixed(4))).toEqual([99.09, 99.54, 100.91, 100.46])
    expect(part(reference, 'U2').outlineFrom).toBe('courtyard')
  })

  it('follows a courtyard that is not a box', () => {
    const lines = [[0, 0, 4, 0], [4, 0, 4, 1], [4, 1, 1, 1], [1, 1, 1, 3], [1, 3, 0, 3], [0, 3, 0, 0]]
      .map(([a, b, c, d]) => `(fp_line (start ${a} ${b}) (end ${c} ${d}) (stroke (width 0.05)) (layer "F.CrtYd") (uuid "x"))`)
      .join('')
    const board = readBoard(`(kicad_pcb (layers (0 "F.Cu" signal) (2 "B.Cu" signal)) (footprint "a:L" (layer "F.Cu") (uuid "u") (at 10 10) (property "Reference" "L1") ${lines}))`)
    expect(board.footprints[0]!.outline).toHaveLength(6)
    expect(board.footprints[0]!.outline).toContainEqual({ x: 11, y: 11 })
  })

  it('names a part with no usable reference by its uuid, and unescapes net names once', () => {
    const board = readBoard(
      '(kicad_pcb (layers (0 "F.Cu" signal) (2 "B.Cu" signal))' +
        ' (footprint "a:b" (layer "F.Cu") (uuid "12345678-9abc") (at 0 0) (property "Reference" "REF**"))' +
        ' (footprint "a:b" (layer "F.Cu") (uuid "abcdef01-2345") (at 1 1) (property "Reference" ""))' +
        ' (segment (start 0 0) (end 1 0) (width 0.2) (layer "F.Cu") (net "/IO{slash}PUSH{brace}slash}") (uuid "s")))'
    )
    expect(board.footprints.map((f) => f.ref)).toEqual(['footprint 12345678', 'footprint abcdef01'])
    expect(board.tracks[0]!.net).toBe('/IO/PUSH{slash}')
    expect(board.nets).toEqual(['/IO/PUSH{slash}'])
  })

  it("takes KiCad's name for a pin left open as no net", () => {
    const board = readBoard(tinyText.replace('(net "GND")', '(net "unconnected-(R1-Pad2)")'))
    expect(part(board, 'R1').pads[1]!.net).toBe('')
    expect(board.nets).toEqual(['A', 'GND'])
    expect(reference.nets.filter((n) => n.startsWith('unconnected-('))).toEqual([])
  })
})

// A build's file is read in a window, where what cannot be read is said in words and what can is drawn.
describe('reading a file that is not what it should be', () => {
  const layers = '(layers (0 "F.Cu" signal) (2 "B.Cu" signal))'

  it.each([
    ['nothing', ''],
    ['words that are no list', 'not a board'],
    ['a list that is not closed', '(kicad_pcb (layers'],
    ['a bracket too many', '(kicad_pcb))'],
    ['another file of KiCad', '(kicad_sch)'],
    ['a board cut short', tinyText.slice(0, tinyText.length / 2)]
  ])('gives an empty board with a warning that says so, and throws nothing: %s', (_what, text) => {
    const board = readBoard(text)
    expect([board.footprints, board.tracks, board.vias, board.zones, board.graphics, board.nets]).toEqual([[], [], [], [], [], []])
    expect(board.warnings.length).toBeGreaterThan(0)
    expect(board.warnings[0]).toMatch(/not a board file|cannot be read/)
    expect(Object.values(board.box).every(Number.isFinite)).toBe(true)
  })

  it('keeps what it can of a board with a part, a via and a layer list it cannot read, and warns of each', () => {
    const board = readBoard(
      `(kicad_pcb ${layers} (footprint "a:b" (uuid "broken")) (via (uuid "v")) ` +
        '(segment (start 0 0) (end 1 0) (width 0.2) (layer "F.Cu") (net "A") (uuid "s")) (gr_line (start 0 0) (end 5 5) (layer "Edge.Cuts")))'
    )
    expect(board.footprints).toEqual([])
    expect(board.vias).toEqual([])
    expect(board.tracks).toHaveLength(1)
    expect(board.box).toEqual({ x0: 0, y0: 0, x1: 5, y1: 5 })
    expect(board.warnings.join('\n')).toMatch(/footprint cannot be read/)
    expect(board.warnings.join('\n')).toMatch(/via cannot be read/)
  })

  it('with no list of layers, has none, says so, and reads the rest', () => {
    const board = readBoard('(kicad_pcb (segment (start 0 0) (end 1 0) (width 0.2) (layer "F.Cu") (uuid "s")))')
    expect(board.copper).toEqual([])
    expect(board.tracks).toHaveLength(1)
    expect(board.warnings.join('\n')).toMatch(/no list of layers/)
  })
})

it('touches nothing of a browser: the reader is pure', async () => {
  const { readdirSync } = await import('node:fs')
  for (const name of readdirSync(__dirname).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts') && ['parse.ts', 'geom.ts', 'sexpr.ts', 'nets.ts', 'outlines.ts', 'distance.ts'].includes(n))) {
    expect(readFileSync(resolve(__dirname, name), 'utf8'), name).not.toMatch(/\b(Path2D|DOMMatrix|document|window)\b/)
  }
})
