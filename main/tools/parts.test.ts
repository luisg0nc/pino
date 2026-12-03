// `parts`: the tool that asks the engine about JLC's parts.

import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { type BoardSetup, setUpTools } from './testTools'

const root = mkdtempSync(join(tmpdir(), 'molda-pino-parts-'))
const made: BoardSetup[] = []
const setUp = (): BoardSetup => {
  const one = setUpTools(root)
  made.push(one)
  return one
}
afterEach(async () => {
  await Promise.all(made.splice(0).map((one) => one.client.dispose()))
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

const asked = (t: BoardSetup, op: string): Array<Record<string, unknown>> =>
  (existsSync(t.log) ? readFileSync(t.log, 'utf8') : '')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((request) => request.op === op)

describe('parts', () => {
  it('answers a part by number with its class, stock and price, and the line for board.py, with no board', async () => {
    const t = setUp()
    const said = await t.say('parts', { lcsc: 'C25804' })
    expect(said).toContain('C25804 · basic · 0603 · ')
    expect(said).toContain('stock 1,234,567 at JLC (checked 2026-11-26) · $0.0024 each')
    expect(said).toContain('In board.py: lcsc="C25804" (pino maps it to Device:R and Resistor_SMD:R_0603_1608Metric)')
    expect(asked(t, 'parts')).toEqual([expect.objectContaining({ action: 'get', lcsc: 'C25804', cache: t.cache })])
  })

  it("is cancelled with the call's signal", async () => {
    const stop = new AbortController()
    stop.abort()
    await expect(setUp().call('parts', { lcsc: 'C25804' }, stop.signal)).rejects.toThrow('the request to the engine was cancelled')
  })

  it('says when pino has no KiCad part for a number', async () => {
    expect(await setUp().say('parts', { lcsc: 'C51118' })).toContain('In board.py: lcsc="C51118" with symbol= and footprint=: pino has no KiCad part for it')
  })

  it('searches, with a line for each part', async () => {
    const t = setUp()
    const said = await t.say('parts', { search: '10k 0603', basic: true, limit: 2 })
    expect(said.split('\n')[0]).toBe('Parts: 2 found for 10k 0603, stock from jlcsearch now')
    expect(said.split('\n').filter((line) => /^C\d+ · /.test(line))).toHaveLength(2)
    expect(said).toContain('stock not known at JLC')
    expect(asked(t, 'parts')).toEqual([expect.objectContaining({ action: 'search', q: '10k 0603', basic: true, limit: 2 })])
  })

  it('refuses both lcsc and search at once, and neither', async () => {
    const t = setUp()
    for (const input of [{ lcsc: 'C1', search: 'x' }, {}]) {
      expect(await t.call('parts', input)).toEqual({ text: 'Give lcsc (a part number) or search (words), one of the two.', refused: true })
    }
  })
})
