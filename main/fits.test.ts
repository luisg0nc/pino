import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { fitsWithin } from './fits'

// The reference board, 56 x 44 mm.
const FIXTURE = fileURLToPath(new URL('../test/fixtures/reference-build', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'molda-pino-fits-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const run = (width: number, height: number, out = FIXTURE) =>
  fitsWithin.run(
    { id: 'ctl', toolkit: 'pino', kind: 'board', dir: root },
    { width, height },
    { project: { id: 'p', dir: root, name: 'lamp' }, build: { number: 1, out }, signal: new AbortController().signal }
  )

describe('the check fits-within', () => {
  it('is a check of a board, which takes a width and a height above zero', () => {
    expect(fitsWithin).toMatchObject({ id: 'fits-within', kind: 'board', name: 'Fits within' })
    const input = z.strictObject(fitsWithin.input)
    expect(input.safeParse({ width: 80, height: 60 }).success).toBe(true)
    for (const bad of [{ width: 80 }, { width: 0, height: 60 }, { width: 80, height: -1 }, { width: '80', height: 60 }]) {
      expect(input.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
  })

  it('passes a board within the size, one of just that size too', async () => {
    await expect(run(80, 60)).resolves.toEqual({ state: 'passing', words: 'Passing, 56 x 44 mm within 80 x 60 mm' })
    await expect(run(56, 44)).resolves.toEqual({ state: 'passing', words: 'Passing, 56 x 44 mm within 56 x 44 mm' })
  })

  it.each([
    [50, 60],
    [80, 43.9],
    // The width is held to the width: the board is not turned to make it fit.
    [44, 56]
  ])('fails a board over %s x %s mm', async (width, height) => {
    await expect(run(width, height)).resolves.toEqual({ state: 'failing', words: `Failing, 56 x 44 mm is over ${width} x ${height} mm` })
  })

  it('says its numbers to a thousandth of a millimetre, and judges what it says', async () => {
    await expect(run(55.9999999, 44)).resolves.toEqual({ state: 'passing', words: 'Passing, 56 x 44 mm within 56 x 44 mm' })
  })

  it.each([
    ['no circuit', null],
    ['no outline', JSON.stringify({ parts: [], nets: [] })],
    ['an outline with no size', JSON.stringify({ parts: [], nets: [], outline: {} })]
  ])('is unchecked, in words, of a build whose folder has %s', async (_what, circuit) => {
    const out = mkdtempSync(join(root, 'out-'))
    if (circuit !== null) writeFileSync(join(out, 'circuit.json'), circuit)
    await expect(run(80, 60, out)).resolves.toEqual({ state: 'unchecked', words: 'Not checked: the build’s folder has no outline that can be read' })
  })
})
