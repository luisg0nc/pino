import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DEFAULT_LOOK } from '../viewState'
import { FakeMatrix, fakeContext, FakePath2D, NAMED_COLOURS } from '../testDom'
import { bakeHighlight, bakeRats, copperColour, drawBoard, drawHighlight, drawPlace, netColourFor, toPaths, type DrawOpts } from './draw'
import { readBoard, type Board } from './parse'

beforeEach(() => {
  vi.stubGlobal('Path2D', FakePath2D)
  vi.stubGlobal('DOMMatrix', FakeMatrix)
  vi.stubGlobal(
    'OffscreenCanvas',
    class {
      getContext = () => fakeContext().ctx
    }
  )
})
afterEach(() => vi.unstubAllGlobals())

/** A board of many segments and vias over few nets: `nets` times `per` segments, all of one width. */
function bigBoard(nets: number, per: number): Board {
  const segments: string[] = []
  for (let n = 0; n < nets; n++) {
    for (let i = 0; i < per; i++) segments.push(`(segment (start ${n} ${i}) (end ${n} ${i + 1}) (width 0.2) (layer "F.Cu") (net "N${n}") (uuid "s"))`)
  }
  return readBoard(`(kicad_pcb (layers (0 "F.Cu" signal) (2 "B.Cu" signal)) (gr_rect (start -1 -1) (end ${nets} ${per + 1}) (layer "Edge.Cuts")) ${segments.join('')})`)
}

const OPTS: DrawOpts = { ...DEFAULT_LOOK, active: 'F.Cu', layers: ['F.Cu', 'B.Cu'] }
const VIEW = { scale: 10, tx: 0, ty: 0 }
const rats: Array<[{ x: number; y: number }, { x: number; y: number }, string]> = Array.from({ length: 500 }, (_, i) => [{ x: i, y: 0 }, { x: i, y: 1 }, `N${i % 5}`])

// A big board stays smooth: a frame is a transform and one fill or stroke to each batch, never one to each element.
test('a frame draws from the baked batches: no path is built in it, and its calls grow with the batches, not the elements', () => {
  const small = toPaths(bigBoard(5, 10))
  const big = toPaths(bigBoard(5, 4000))
  expect(big.batches.length).toBe(small.batches.length)
  expect(big.board.tracks).toHaveLength(20_000)

  const baked = bakeRats(rats)
  const frame = (scene: typeof big) => {
    const { ctx, calls } = fakeContext()
    FakePath2D.made = 0
    drawBoard(ctx, scene, VIEW, 1, OPTS, NAMED_COLOURS, baked)
    return { calls, made: FakePath2D.made }
  }
  const [ofSmall, ofBig] = [frame(small), frame(big)]
  expect(ofBig.made).toBe(0)
  expect(ofBig.calls.length).toBe(ofSmall.calls.length)
  const painted = ofBig.calls.filter((c) => c.name === 'stroke' || c.name === 'fill')
  expect(painted.length).toBeGreaterThanOrEqual(big.batches.length)
  expect(painted.length).toBeLessThan(big.batches.length + 20)
})

test('draws the layer looked at last, in graphite, and the other in the pencil tone', () => {
  const scene = toPaths(
    readBoard(
      '(kicad_pcb (layers (0 "F.Cu" signal) (2 "B.Cu" signal)) (segment (start 0 0) (end 1 0) (width 0.2) (layer "F.Cu") (net "A") (uuid "a")) (segment (start 0 1) (end 1 1) (width 0.3) (layer "B.Cu") (net "B") (uuid "b")))'
    )
  )
  const tracks = (active: string) => {
    const { ctx, calls } = fakeContext()
    drawBoard(ctx, scene, { scale: 100, tx: 0, ty: 0 }, 1, { ...OPTS, active }, NAMED_COLOURS, null)
    return calls.filter((c) => c.name === 'stroke' && (c.lineWidth === 0.2 || c.lineWidth === 0.3)).map((c) => [c.lineWidth, c.strokeStyle])
  }
  expect(tracks('F.Cu')).toEqual([[0.3, 'cuFar'], [0.2, 'cu']])
  expect(tracks('B.Cu')).toEqual([[0.2, 'cuFar'], [0.3, 'cu']])
})

test('draws pours, silk and the ratsnest only while each is on', () => {
  const scene = toPaths(
    readBoard(
      '(kicad_pcb (layers (0 "F.Cu" signal)) (gr_line (start 0 0) (end 1 0) (stroke (width 0.12)) (layer "F.SilkS")) (zone (net "G") (layer "F.Cu") (polygon (pts (xy 0 0) (xy 1 0) (xy 1 1))) (filled_polygon (layer "F.Cu") (pts (xy 0 0) (xy 1 0) (xy 1 1)))))'
    )
  )
  const styles = (opts: Partial<DrawOpts>) => {
    const { ctx, calls } = fakeContext()
    drawBoard(ctx, scene, { scale: 100, tx: 0, ty: 0 }, 1, { ...OPTS, ...opts }, NAMED_COLOURS, bakeRats(rats.slice(0, 2)))
    return {
      silk: calls.some((c) => c.name === 'stroke' && c.strokeStyle === 'silk'),
      pours: calls.some((c) => c.name === 'createPattern'),
      rats: calls.some((c) => c.name === 'stroke' && c.strokeStyle === 'rat')
    }
  }
  expect(styles({})).toMatchObject({ silk: true, rats: true })
  expect(styles({ silk: false })).toMatchObject({ silk: false, rats: true })
  expect(styles({ ratsnest: false })).toMatchObject({ rats: false })
  const hatched = (pours: boolean) => {
    const { ctx, calls } = fakeContext()
    drawBoard(ctx, scene, { scale: 100, tx: 0, ty: 0 }, 1, { ...OPTS, pours }, NAMED_COLOURS, null)
    return calls.filter((c) => c.name === 'fill' && typeof c.fillStyle === 'object').length
  }
  expect(hatched(true)).toBe(1)
  expect(hatched(false)).toBe(0)
})

test("a net takes the colour of its place among its kind's nets, ground the ratsnest's, while net colours are on", () => {
  const of = netColourFor(
    [
      { name: 'GND', kind: 'gnd' },
      { name: 'S10', kind: 'signal' },
      { name: 'S2', kind: 'signal' },
      { name: 'S3', kind: 'signal' },
      { name: 'VBUS', kind: 'supply' }
    ],
    NAMED_COLOURS
  )
  expect(['GND', 'S2', 'S3', 'S10', 'VBUS', 'none'].map(of)).toEqual(['rat', 'signal0', 'signal1', 'signal0', 'supply0', null])
  const at = { active: true, through: false, net: 'S3', netColours: true }
  expect(copperColour(at, NAMED_COLOURS, of)).toBe('signal1')
  expect(copperColour({ ...at, netColours: false }, NAMED_COLOURS, of)).toBe('cu')
  expect(copperColour({ ...at, active: false }, NAMED_COLOURS, of)).toBe('cuFar')
  expect(copperColour({ ...at, through: true, active: false }, NAMED_COLOURS, of)).toBe('cu')
})

// The yellow is a fill only: where it marks, it is a band or an area with an ink edge round it, and never a thin line.
test("what is shown is filled with the accent, edged in ink; what the person selects is in the person's violet", () => {
  const board = bigBoard(1, 50)
  const marked = bakeHighlight(board, [{ kind: 'net', name: 'N0' }])
  const painted = (tone: 'shown' | 'selected') => {
    const { ctx, calls } = fakeContext()
    FakePath2D.made = 0
    drawHighlight(ctx, marked, tone, NAMED_COLOURS, 0.1)
    expect(FakePath2D.made).toBe(0)
    return calls.filter((c) => c.name === 'stroke').map((c) => [c.strokeStyle, +(c.lineWidth as number).toFixed(2)] as const)
  }
  const shown = painted('shown')
  // Fifty segments of one width are one path.
  expect(shown).toHaveLength(2)
  expect(shown.map(([colour]) => colour)).toEqual(['ink', 'accent'])
  expect(shown[0]![1]).toBeGreaterThan(shown[1]![1])
  expect(shown[1]![1]).toBeGreaterThanOrEqual(0.7)
  expect(painted('selected').map(([colour]) => colour)).toEqual(['paper', 'userMark'])
})

test("a place shown is a yellow disc's band with ink round it", () => {
  const { ctx, calls } = fakeContext()
  drawPlace(ctx, { x: 1, y: 2 }, NAMED_COLOURS, 0.1)
  const strokes = calls.filter((c) => c.name === 'stroke')
  expect(strokes.map((c) => c.strokeStyle)).toEqual(['ink', 'accent'])
  expect(strokes[1]!.lineWidth as number).toBeGreaterThanOrEqual(0.4)
})
