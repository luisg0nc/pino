import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { boardsPrompt, PROMPT_LIMIT } from './prompt'
import { type BoardSetup, finding, setUpTools } from './tools/testTools'

const root = mkdtempSync(join(tmpdir(), 'molda-pino-prompt-'))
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

const said = (t: BoardSetup): string => boardsPrompt(t.host, t.project)

describe('what Claude is told with a prompt', () => {
  it('is nothing with no board, nothing built, or only other items', () => {
    const t = setUp()
    expect(said(t)).toBe('')
    t.item('ctl')
    t.item('lid', 'torno', 'part')
    expect(said(t)).toBe('')
  })

  it("is the newest build's verdict, without the findings the app says", async () => {
    const t = setUp()
    await t.build('ctl', finding({ severity: 'error', message: 'two pads are too close' }))
    expect(said(t)).toBe('ctl: On #1: 1 errors, 46 warnings, 80 unrouted')
  })

  it('says where the routing stands: current, then stale with why', async () => {
    const t = setUp()
    await t.build('ctl')
    await t.route('ctl')
    await t.build('ctl')
    expect(said(t)).toBe('ctl: On #2: 0 errors, 46 warnings; routed r1, 0 left, DRC clean\nRouting: current, r1.')
    await t.build('ctl', '# fake: move R1 1 2\n')
    expect(said(t).split('\n')[1]).toBe('Routing: stale (parts moved), copper from r1.')
  })

  it("says what a failed newest build leaves to be read, with that build's routing", async () => {
    const t = setUp()
    await t.build('ctl')
    await t.route('ctl')
    await t.build('ctl')
    await t.build('ctl', '# fake: fail\n')
    expect(said(t).split('\n')).toEqual([
      'ctl: On #3: board.py failed at line 12: invalid syntax. The tools read #2.',
      'Routing: current, r1.'
    ])
  })

  it('says a board with nothing on it yet by its verdict alone, and nothing read after a failed one', async () => {
    const t = setUp()
    await t.build('ctl', 'from pino import Board\nb = Board("ctl", layers=2)\n')
    expect(said(t)).toBe('ctl: On #1: Nothing to show yet: board.py has no parts and no outline')
    await t.build('ctl', '# fake: fail\n')
    expect(said(t)).toBe('ctl: On #2: board.py failed at line 12: invalid syntax')
  })

  it('says a failed first build alone', async () => {
    const t = setUp()
    await t.build('ctl', '# fake: fail\n')
    expect(said(t)).toBe('ctl: On #1: board.py failed at line 12: invalid syntax')
  })

  it("says a route that runs, in the job's last words, and one that ran while the board was built", async () => {
    const t = setUp()
    const record = await t.build('ctl')
    ;(record.data as { routing: object }).routing = { state: 'running', stale_because: [] }
    expect(said(t).split('\n')[1]).toBe('Routing: a route ran while #1 was built; route with status says where it stands.')
    t.is.job = { label: 'Routing', startedAt: '2026-11-28T10:00:00.000Z', lines: ['step signals', 'net 3 of 14: VBUS (signals)'] }
    expect(said(t).split('\n')[1]).toBe('Routing: running, net 3 of 14: VBUS (signals).')
    t.is.job = { ...t.is.job, lines: [] }
    expect(said(t).split('\n')[1]).toBe('Routing: running.')
    // Another of the item's jobs says nothing of routing.
    t.is.job = { ...t.is.job, label: 'Counting' }
    expect(said(t).split('\n')[1]).toContain('a route ran')
  })

  it('names each board, and counts those past what it may say', async () => {
    const t = setUp()
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) await t.build(id)
    const lines = said(t).split('\n')
    expect(lines.slice(0, 5).map((line) => line.slice(0, 2))).toEqual(['a:', 'b:', 'c:', 'd:', 'e:'])
    expect(lines.slice(5)).toEqual(['And 2 more boards: check says how each stands.'])
  })

  it('is cut to its limit', async () => {
    const t = setUp()
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      const record = await t.build(id)
      record.verdict = `On #1: ${'very long '.repeat(100)}`
    }
    expect(said(t).length).toBeLessThanOrEqual(PROMPT_LIMIT)
    expect(said(t).split('\n')).toHaveLength(5)
  })
})
