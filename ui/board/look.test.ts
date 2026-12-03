import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Mark } from '@molda/sdk'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { forgetBuildFiles } from '../files'
import { forgetViewState, viewKey, viewState } from '../viewState'
import { boardPicture } from './look'
import { browser, fakeApp, fakeContextOfView, PROJECT } from './testHost'

const tiny = readFileSync(resolve(__dirname, '../../test/fixtures/boards/tiny.kicad_pcb'), 'utf8')

let page: ReturnType<typeof browser>
beforeEach(() => {
  page = browser()
  for (const [name, value] of Object.entries(page.globals)) vi.stubGlobal(name, value)
  page.files.set('build:ctl/1/filled/board.kicad_pcb', tiny)
  page.files.set('build:ctl/1/placement.json', JSON.stringify({ edges: [['A', [0, 0], [1, 1], 'F']] }))
  page.files.set('build:ctl/1/circuit.json', JSON.stringify({ nets: [] }))
})
afterEach(() => {
  forgetBuildFiles()
  forgetViewState()
  vi.unstubAllGlobals()
})

const SIZE = { width: 1280, height: 800 }

async function picture(options: Record<string, unknown> = {}, app = fakeApp(), size = SIZE) {
  const taken = await boardPicture(app.host, fakeContextOfView().ctx, options, size)
  // The picture's own canvas: the hatching has a tile of its own.
  const canvas = page.pictures.find((c) => c.width === size.width && c.height === size.height)!
  const painted = (colour: string) => canvas.drawn.some((c) => (c.name === 'stroke' && c.strokeStyle === colour) || (c.name === 'fill' && c.fillStyle === colour))
  return { taken, canvas, painted }
}

test('gives a PNG of the size asked, with the whole board in it on paper', async () => {
  for (const size of [SIZE, { width: 400, height: 250 }]) {
    const { taken, canvas } = await picture({}, fakeApp(), size)
    expect(taken).toMatchObject({ mimeType: 'image/png', width: size.width, height: size.height })
    const header = new DataView(taken.data.buffer, taken.data.byteOffset)
    expect([header.getUint32(16), header.getUint32(20)]).toEqual([size.width, size.height])
    expect([...taken.data.slice(1, 4)]).toEqual([0x50, 0x4e, 0x47])
    // The paper goes under it all, to the picture's edges.
    const last = canvas.drawn.filter((c) => c.name === 'fillRect').at(-1)!
    expect([last.args, last.fillStyle]).toEqual([[0, 0, size.width, size.height], 'paper'])
  }
})

test('moves neither what the person looks at nor what they have selected', async () => {
  const app = fakeApp()
  viewState.set(viewKey(PROJECT, 'ctl'), { silk: false })
  const before = viewState.get(viewKey(PROJECT, 'ctl'))
  await picture({ layer: 'B.Cu', net: 'A', ref: 'ctl/R1', ratsnest: false }, app)
  expect(viewState.get(viewKey(PROJECT, 'ctl'))).toEqual(before)
  expect(app.selected).toEqual([])
})

test('marks the ref and the net asked for in yellow, and nothing when neither is', async () => {
  expect((await picture()).painted('accent')).toBe(false)
  page.pictures.length = 0
  expect((await picture({ ref: 'ctl/U1' })).painted('accent')).toBe(true)
  page.pictures.length = 0
  expect((await picture({ net: 'A' })).painted('accent')).toBe(true)
})

test('frames the ref asked for', async () => {
  const scaleOf = async (options: Record<string, unknown>) => {
    page.pictures.length = 0
    const { canvas } = await picture(options)
    return canvas.drawn.length && (canvas.drawn.find((c) => c.name === 'setTransform' && c.args[0] !== 1)!.args[0] as number)
  }
  // The tiny board is 20 mm across, and a framed ref keeps at least 8 mm in sight.
  expect(await scaleOf({ ref: 'ctl/R1' })).toBeGreaterThan((await scaleOf({})) * 1.2)
})

test('draws the ratsnest as the person has it unless the look says', async () => {
  const rats = async (options: Record<string, unknown>) => {
    page.pictures.length = 0
    return (await picture(options)).painted('rat')
  }
  expect(await rats({})).toBe(true)
  expect(await rats({ ratsnest: false })).toBe(false)
  viewState.set(viewKey(PROJECT, 'ctl'), { ratsnest: false })
  expect(await rats({})).toBe(false)
  expect(await rats({ ratsnest: true })).toBe(true)
})

test('draws the open marks of the board', async () => {
  const app = fakeApp()
  const mark: Mark = { id: 'm1', item: 'ctl', kind: 'pin', note: '', status: 'draft', by: 'person', madeAt: '', anchor: { in: 'view', view: 'ctl/board', data: { x: 0, y: 0 } } }
  app.setMarks([mark])
  const { canvas } = await picture({}, app)
  expect(canvas.drawn.filter((c) => c.name === 'fillText').map((c) => c.args[0])).toEqual(['m1'])
})

test('refuses in words what the board has not', async () => {
  await expect(picture({ layer: 'In1.Cu' })).rejects.toThrow('This board has no copper layer In1.Cu. It has F.Cu, B.Cu.')
  await expect(picture({ net: 'VBUS' })).rejects.toThrow('Net VBUS has no copper on this board.')
  await expect(picture({ ref: 'ctl/U9' })).rejects.toThrow('U9 is not on this board.')
  await expect(picture({ ref: 'psu/U1' })).rejects.toThrow('psu/U1 is nothing the board view draws.')
})

test('says why there is no picture of a build with no board, or of no build', async () => {
  page.files.clear()
  await expect(picture()).rejects.toThrow('Build #1 has no board.kicad_pcb.')
  await expect(boardPicture(fakeApp().host, fakeContextOfView(null).ctx, {}, SIZE)).rejects.toThrow('Nothing to draw yet: this board has no good build.')
})
