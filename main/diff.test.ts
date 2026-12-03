import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BuildRecord } from '@molda/sdk'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { type BoardChanges, boardDiff, NO_CHANGE } from './diff'
import { type BoardSetup, setUpTools } from './tools/testTools'

const root = mkdtempSync(join(tmpdir(), 'molda-pino-diff-'))
let t: BoardSetup
let records: BuildRecord[]
beforeAll(async () => {
  t = setUpTools(root)
  records = [await t.build('ctl'), await t.build('ctl', '# fake: move R1 1 2\n')]
})
afterAll(async () => {
  await t.client.dispose()
  rmSync(root, { recursive: true, force: true })
})

const item = () => t.host.items.get(t.project, 'ctl')!
const side = (number: number) => ({ record: records[number - 1], out: t.host.builds.out(t.project, 'ctl', number)! })
const never = () => ({ project: t.project, signal: new AbortController().signal })
/** An engine that answers a diff with this. */
const answering = (reply: object) => {
  const asked = vi.fn(async (_op: string, _body: object, _opts: { timeoutMs: number }) => ({ id: 1, ok: true, ...reply }))
  return { asked, request: asked as never }
}

describe('what changed between two boards', () => {
  it("is the engine's lines for two reference builds, and the parts that moved with their refs", async () => {
    const { lines, data } = await boardDiff(t.client)(item(), side(1), side(2), never())
    expect(lines).toEqual(['moves 1 part: R1'])
    const [moved, ...more] = (data as BoardChanges).moved
    expect(more).toEqual([])
    expect(moved).toMatchObject({ part: 'R1', ref: 'ctl/R1' })
    expect(moved.to.x - moved.from.x).toBeCloseTo(1)
    expect(moved.to.y - moved.from.y).toBeCloseTo(2)
    expect((data as BoardChanges).nets).toEqual([])
  })

  it('says so when neither the circuit nor the layout changed', async () => {
    const { lines } = await boardDiff(t.client)(item(), side(1), side(1), never())
    expect(lines).toEqual([NO_CHANGE])
  })

  it("puts the circuit's lines first, and gives each changed net its ref, but one whose ref would be too long", async () => {
    const long = 'N'.repeat(200)
    const net = (name: string, over: object = {}) => ({ name, change: 'changed', gains: [['U2', '5']], loses: [], ...over })
    const engine = answering({
      changes: { circuit: ['net VIN (now VBUS) gains U2.5'], layout: ['vias 2 -> 3'] },
      data: { moved: [], nets: [net('VBUS', { was: 'VIN' }), net(long, { change: 'removed' })], truncated: true }
    })
    const { lines, data } = await boardDiff(engine)(item(), side(1), side(2), never())
    expect(lines).toEqual(['net VIN (now VBUS) gains U2.5', 'vias 2 -> 3'])
    expect(data).toEqual({ moved: [], nets: [{ ...net('VBUS', { was: 'VIN' }), ref: 'ctl/net:VBUS' }, net(long, { change: 'removed' })], truncated: true })
  })

  it("asks the engine about the two builds' folders, within the time the app gives and with its signal", async () => {
    const engine = answering({ changes: { circuit: [], layout: [] }, data: { moved: [], nets: [], truncated: false } })
    const ctx = never()
    await boardDiff(engine)(item(), side(1), side(2), ctx)
    expect(engine.asked).toHaveBeenCalledWith('diff', { from: side(1).out, to: side(2).out }, { signal: ctx.signal, timeoutMs: expect.any(Number) })
    expect(engine.asked.mock.calls[0][2]).toMatchObject({ timeoutMs: 25_000 })
  })

  it("is refused in the engine's words, and for an answer that is none", async () => {
    await expect(boardDiff(t.client)(item(), { ...side(1), out: root }, side(2), never())).rejects.toThrow('the first build has no board to compare')
    await expect(boardDiff(answering({ changes: { circuit: 'x' } }))(item(), side(1), side(2), never())).rejects.toThrow("pino's engine gave no list of changes")
  })
})
