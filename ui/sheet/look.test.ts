// @vitest-environment jsdom
// jsdom draws nothing: the canvas and the image stand in, and say what they were asked. The picture itself is held in
// the real window (host/e2e/pinoSchematic.spec.ts).
import type { Mark } from '@molda/sdk'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { forgetBuildFiles } from '../files'
import { standIn } from '../../test/sheetHost'
import { schematicView } from './view'

const PNG = new Uint8Array([137, 80, 78, 71])
let drawnSvg: string
let texts: string[]
let canvases: Array<{ width: number; height: number }>

beforeEach(() => {
  forgetBuildFiles()
  drawnSvg = ''
  texts = []
  canvases = []
  const blobs: string[] = []
  vi.stubGlobal('Blob', class { constructor(parts: string[]) { blobs.push(parts.join('')) } })
  URL.createObjectURL = () => 'blob:picture'
  URL.revokeObjectURL = () => {}
  vi.stubGlobal('Image', class {
    src = ''
    decode = async () => void (drawnSvg = blobs.at(-1)!)
  })
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(readonly width: number, readonly height: number) {
      canvases.push({ width, height })
    }
    getContext() {
      const ignore = (): void => {}
      return new Proxy({ fillText: (words: string) => void texts.push(words) } as Record<string, unknown>, {
        get: (on, name: string) => on[name] ?? ignore,
        set: () => true
      })
    }
    convertToBlob = async () => ({ arrayBuffer: async () => PNG.slice().buffer })
  })
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => `value-of(${name})` }))
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load: async () => [], ready: Promise.resolve() } })
})
afterEach(() => vi.unstubAllGlobals())

const capture = (stand: ReturnType<typeof standIn>, size = { width: 1280, height: 800 }) => schematicView(stand.host).capture!({}, size, stand.ctx)

test('gives a PNG of the asked size, of the cleaned sheet fitted to it with every token written out', async () => {
  const stand = standIn()
  stand.put(1)
  const picture = await capture(stand, { width: 640, height: 400 })
  expect(picture).toEqual({ data: PNG, mimeType: 'image/png', width: 640, height: 400 })
  expect(canvases).toEqual([{ width: 640, height: 400 }])
  const root = drawnSvg.slice(0, drawnSvg.indexOf('>'))
  expect(root).toContain('width="640" height="400"')
  const [, , w, h] = /viewBox="([^"]+)"/.exec(root)![1]!.split(' ').map(Number)
  expect(w! / h!).toBeCloseTo(1.6, 3)
  expect(drawnSvg).toContain('value-of(--pino-sch-wire)')
  expect(drawnSvg).not.toContain('var(')
})

test('draws the open marks and says which part is not fitted, with the view not mounted', async () => {
  const stand = standIn()
  stand.put(1)
  const anchor: Mark['anchor'] = { in: 'view', view: 'main/schematic', data: { x: 20, y: 20 } }
  stand.marksAre([
    { id: '7', item: 'main', kind: 'pin', note: '', status: 'draft', by: 'person', madeAt: '', anchor },
    { id: '8', item: 'main', kind: 'pin', note: '', status: 'resolved', by: 'person', madeAt: '', anchor }
  ])
  await capture(stand)
  expect(texts).toContain('7')
  expect(texts).not.toContain('8')
  expect(texts).toContain('not fitted')
})

test('pictures the drawing of a build with no sheet.json', async () => {
  const stand = standIn()
  stand.put(1, { 'sheet.json': null, 'circuit.json': null })
  expect((await capture(stand)).width).toBe(1280)
  expect(drawnSvg).toContain('<path')
})

test.each<[string, number | null, string]>([
  ['there is no good build', null, 'There is no good build to draw yet.'],
  ['the build has no schematic.svg', 2, 'Build #2 has no schematic.svg.']
])('says why there is no picture when %s', async (_what, number, why) => {
  const stand = standIn()
  stand.buildIs(number)
  await expect(capture(stand)).rejects.toThrow(why)
})

test('gives no picture of a build that was replaced while it was drawn', async () => {
  const stand = standIn()
  stand.put(1)
  const late = stand.hold(1, 'schematic.svg')
  const taking = capture(stand)
  stand.buildIs(2)
  late()
  await expect(taking).rejects.toThrow('The build changed while the picture was taken.')
})
