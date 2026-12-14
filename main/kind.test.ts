import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BuildAnswer, ItemInfo, KindDef } from '@molda/sdk'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { BUILD_TIMEOUT_MS, EngineClient, type RequestOptions } from './client'
import { boardKind } from './kind'
import { testEngine } from './testEngine'

const FAKE = fileURLToPath(new URL('../test/fake-engine.mjs', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'molda-pino-kind-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const clients: EngineClient[] = []
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.dispose()))
})

interface Asked {
  op: string
  body: Record<string, unknown>
  options: RequestOptions
}

/** A kind on an engine of its own, the stand-in, with the folders a project would have. */
function setUp(env: Record<string, string> = {}, notReady?: string) {
  const folder = mkdtempSync(join(root, 'project-'))
  const log = join(folder, 'engine.log')
  const client = new EngineClient({
    engine: testEngine,
    spec: () => {
      if (notReady !== undefined) throw new Error(notReady)
      return { command: [process.execPath, FAKE, 'serve'], env: { FAKE_PINO_LOG: log, ...env } }
    },
    cwd: folder
  })
  clients.push(client)
  const asked: Asked[] = []
  const store = join(folder, '.molda', 'pino')
  const cache = join(folder, 'cache')
  /** The folder of the build the app would answer as the newest good one: the last that was made. */
  let good: string | null = null
  const kind = boardKind({
    newest: () => good,
    engine: {
      request: <T>(op: string, body: Record<string, unknown> = {}, options: RequestOptions = {}) => {
        asked.push({ op, body, options })
        return client.request<T>(op, body, options)
      }
    },
    folders: async () => ({ store, cache })
  })
  const item =(id = 'ctl'): ItemInfo => ({ id, toolkit: 'pino', kind: 'board', dir: join(folder, id) })
  let number = 0
  const build = async (board: string, over: { id?: string; signal?: AbortSignal; sources?: Record<string, string> } = {}) => {
    const one = item(over.id)
    mkdirSync(one.dir, { recursive: true })
    writeFileSync(join(one.dir, 'board.py'), board)
    const out = join(store, 'builds', one.id, String(++number))
    mkdirSync(out, { recursive: true })
    const answer = await kind.build!(one, {
      project: { id: 'p', dir: folder, name: 'lamp' },
      number,
      signal: over.signal ?? new AbortController().signal,
      out,
      sources: over.sources ?? { 'board.py': 'a'.repeat(64) },
      shared: {},
      skipped: [],
      reads: {},
      progress: () => {}
    })
    if (answer.ok) good = out
    return { answer, out, item: one }
  }
  return { kind, item, build, asked, client, store, cache, log }
}

const finding = (value: Record<string, unknown>) => `# fake: finding ${JSON.stringify({ source: 'drc', code: 'clearance', severity: 'warning', message: 'too close', ...value })}\n`
const only = (...values: Record<string, unknown>[]) => `# fake: no-findings\n${values.map(finding).join('')}`
const problemsOf = async (...values: Record<string, unknown>[]) => (await setUp().build(only(...values))).answer.problems!

describe('the kind board', () => {
  it('is built from Python and JSON files, one board at a time', () => {
    const { kind } = setUp()
    expect(kind).toMatchObject({ kind: 'board', name: 'Board', sources: ['**/*.py', '**/*.json'], atOnce: 1 })
  })

  it('makes board.py and nothing else: comments that say what goes there, and a board named for the item with nothing on it', async () => {
    const { kind, item } = setUp()
    const files = await kind.create!(item('lamp-driver'), { project: { id: 'p', dir: root, name: 'lamp' }, input: {} })
    expect(Object.keys(files)).toEqual(['board.py'])
    const lines = String(files['board.py']).split('\n').filter((line) => line.trim() !== '')
    expect(lines.filter((line) => !line.startsWith('#'))).toEqual(['from pino import Board', 'b = Board("lamp-driver", layers=2)'])
    expect(lines.length).toBeGreaterThan(3)
    expect(files['board.py']).toContain('example.py')
  })

  it('builds that empty board to an ok build with no scene, whose verdict says there is nothing to show yet', async () => {
    const { kind, item, build } = setUp()
    const files = await kind.create!(item(), { project: { id: 'p', dir: root, name: 'lamp' }, input: {} })
    const { answer } = await build(String(files['board.py']))
    expect(answer).toMatchObject({ ok: true, verdict: 'On #1: Nothing to show yet: board.py has no parts and no outline', problems: [], data: { empty: true } })
    expect(answer).not.toHaveProperty('scene')
  })
})

describe('a build', () => {
  it("asks the engine to build into the build's folder, with the project's storage and the cache, for 590 s", async () => {
    const { build, asked, store, cache } = setUp()
    const { out, item } = await build('')
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({ op: 'build', body: { project: item.dir, out, store, cache, number: 1 } })
    expect(asked[0].options.timeoutMs).toBe(BUILD_TIMEOUT_MS)
    expect(asked[0].options.signal).toBeDefined()
    expect(existsSync(join(out, 'result.json'))).toBe(true)
  })

  it("answers pino's ok as made, with its headline as the verdict and KiCad's model to draw", async () => {
    const { answer, out } = await setUp().build('')
    expect(answer.ok).toBe(true)
    expect(answer.verdict).toBe('On #1: 0 errors, 46 warnings, 80 unrouted')
    expect(answer.problems).toHaveLength(54)
    expect(answer.scene).toMatchObject({ glb: join(out, 'board.glb'), refs: join(out, 'board.refs.json'), space: 'gltf' })
    expect(existsSync(answer.scene!.refs)).toBe(true)
  })

  it("answers pino's errors as made, with errors among the problems", async () => {
    const { answer } = await setUp().build(finding({ severity: 'error', code: 'unconnected', message: 'D1 is open' }))
    expect(answer.ok).toBe(true)
    expect(answer.verdict).toBe('On #1: 1 errors, 46 warnings, 80 unrouted')
    expect(answer.problems!.filter((p) => p.severity === 'error')).toEqual([{ message: 'D1 is open', severity: 'error', code: 'drc/unconnected' }])
  })

  it("answers pino's failed as not made, with the source's line in the message", async () => {
    const { answer } = await setUp().build('# fake: fail\n')
    expect(answer.scene).toBeUndefined()
    expect(answer).toMatchObject({
      ok: false,
      verdict: 'On #1: board.py failed at line 12: invalid syntax',
      problems: [{ message: 'board.py line 12: invalid syntax', severity: 'error', code: 'board.py/syntax_error' }]
    })
  })

  it('places a finding on the board at its point and layer, with its designator as the ref', async () => {
    expect(await problemsOf({ refs: ['U1'], at: { space: 'board', x: 26, y: -22.5, layer: 'F.Cu' } })).toEqual([
      { message: 'too close', severity: 'warning', code: 'drc/clearance', ref: 'ctl/U1', at: { view: 'ctl/board', data: { x: 26, y: -22.5, layer: 'F.Cu' } } }
    ])
  })

  it('places a finding on the sheet in the schematic view', async () => {
    const [problem] = await problemsOf({ source: 'erc', code: 'pin_not_connected', at: { space: 'sheet', x: 12.7, y: 40 } })
    expect(problem.at).toEqual({ view: 'ctl/schematic', data: { x: 12.7, y: 40 } })
  })

  it('says the place of a finding in a source file in its message, and gives it no place', async () => {
    const problems = await problemsOf(
      { source: 'board.py', code: 'nc_rest', severity: 'info', message: 'U2: left open', at: { space: 'source', file: 'board.py', line: 31 } },
      { source: 'board.py', code: 'board_py', message: 'bad width', at: { space: 'source', file: 'parts/leds.py', line: 4 } },
      { source: 'board.py', code: 'board_py', message: 'no board.py in the project folder', at: { space: 'source', file: 'board.py' } }
    )
    expect(problems.map((p) => [p.message, p.at])).toEqual([
      ['board.py line 31: U2: left open', undefined],
      ['parts/leds.py line 4: bad width', undefined],
      ['no board.py in the project folder', undefined]
    ])
  })

  it('gives a ref only to a finding of one designator, or of one net alone', async () => {
    const problems = await problemsOf(
      { refs: ['R1'], nets: ['VBUS'] },
      { nets: ['USB_D+'] },
      { refs: ['C3', 'C1'] },
      { nets: ['A', 'B'] },
      { refs: ['C3', 'C1'], nets: ['A'] },
      {}
    )
    expect(problems.map((p) => p.ref)).toEqual(['ctl/R1', 'ctl/net:USB_D+', undefined, undefined, undefined, undefined])
  })

  it("writes a net's name into its ref, and gives none for a ref that would be too long", async () => {
    const problems = await problemsOf({ nets: ['SPI CLK'] }, { nets: ['a/b'] }, { nets: ['50%'] }, { nets: ['N'.repeat(200)] }, { refs: ['R 1'] })
    expect(problems.map((p) => p.ref)).toEqual(['ctl/net:SPI%20CLK', 'ctl/net:a%2Fb', 'ctl/net:50%25', undefined, undefined])
  })

  it('gives no place for a point that is not two numbers', async () => {
    const [problem] = await problemsOf({ at: { space: 'board', x: 1 } })
    expect(problem.at).toBeUndefined()
  })

  it('answers at most 200 problems, the first 200', async () => {
    const { answer } = await setUp().build('# fake: no-findings\n# fake: flood 250\n')
    expect(answer.problems).toHaveLength(200)
    expect(answer.problems!.at(-1)!.message).toBe('flood 200')
    expect((answer.data as { truncated: number }).truncated).toBe(50)
  })

  it("keeps as data the counts, the routing state and the parts check's short list", async () => {
    const parts = { source: 'parts', code: 'out_of_stock', severity: 'error', message: 'C1: none in stock', refs: ['C1'] }
    const { answer } = await setUp().build(only(parts, { source: 'drc' }))
    expect(answer.data).toEqual({
      counts: { errors: 1, warnings: 1, infos: 0, parts: 22, nets: 14, unrouted: 80, crossings: 4 },
      truncated: 0,
      routing: expect.objectContaining({ state: 'none', key: expect.any(String), stale_because: [] }),
      parts: [{ code: 'out_of_stock', severity: 'error', message: 'C1: none in stock', refs: ['C1'] }]
    })
  })

  it('keeps its data small however much the parts check says', async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ source: 'parts', code: 'low_stock', message: 'x'.repeat(300), refs: Array.from({ length: 200 }, (_, r) => `R${i}${r}`) }))
    const { answer } = await setUp().build(only(...many))
    expect(Buffer.byteLength(JSON.stringify(answer.data))).toBeLessThan(64 * 1024)
    expect((answer.data as { parts: unknown[] }).parts).toHaveLength(20)
  })

  it('does not build when board.py is not a source of the build', async () => {
    const { build, asked } = setUp()
    const { answer } = await build('', { sources: { 'outline.json': 'b'.repeat(64) } })
    expect(answer).toEqual({ ok: false, verdict: 'board.py is not a source of this build', problems: [{ message: 'board.py is not a source of this build' }] })
    expect(asked).toHaveLength(0)
  })

  it("fails in the app's words when no engine may be started", async () => {
    const words = "pino's Python environment is not made: press Make it now in the Toolkits room."
    const { answer } = await setUp({}, words).build('')
    expect(answer).toEqual({ ok: false, verdict: words, problems: [{ message: words }] })
  })

  it('fails in words when the engine refuses, stops or answers nonsense', async () => {
    const died = (await setUp({ FAKE_PINO_DIE: 'build' }).build('')).answer
    expect(died).toMatchObject({ ok: false, verdict: expect.stringContaining("pino's engine stopped: fake engine died at build") })
    const kind = boardKind({
      engine: { request: async <T>() => ({ result: { verdict: 'fine' } }) as T },
      folders: async () => ({ store: root, cache: root }),
      newest: () => null
    })
    const answer = await kind.build!(setUp().item(), { project: { id: 'p', dir: root, name: 'lamp' }, number: 1, signal: new AbortController().signal, out: root, sources: { 'board.py': 'a' }, shared: {}, skipped: [], reads: {}, progress: () => {} })
    expect(answer).toMatchObject({ ok: false, verdict: "pino's engine gave no build result" })
  })

  it("does not take a skipped shared file at board.py's path for the board", async () => {
    const { kind, item } = setUp()
    const shared = { path: 'board.py', why: 'a shared file that is a link', shared: true as const }
    const asked = (skipped: Array<{ path: string; why: string; shared?: true }>) =>
      kind.build!(item(), { project: { id: 'p', dir: root, name: 'lamp' }, number: 1, signal: new AbortController().signal, out: root, sources: {}, shared: {}, skipped, reads: {}, progress: () => {} })
    expect(await asked([shared])).toMatchObject({ ok: false, verdict: 'board.py is not a source of this build' })
    expect(await asked([shared, { path: 'board.py', why: 'it is a link that leads out' }])).toMatchObject({ verdict: 'board.py is not a source of this build: it is a link that leads out' })
  })

  it('builds again after an engine that stopped', async () => {
    const once = join(mkdtempSync(join(root, 'once-')), 'died')
    const { build } = setUp({ FAKE_PINO_DIE: 'build', FAKE_PINO_DIE_ONCE: once })
    expect((await build('')).answer.ok).toBe(false)
    expect((await build('')).answer.ok).toBe(true)
  })

  /** A build the stand-in sits on, once it has been asked. */
  async function underWay(set: ReturnType<typeof setUp>, over: { id?: string; signal?: AbortSignal } = {}): Promise<{ answer: Promise<BuildAnswer> }> {
    const answer = set.build('', over).then((built) => built.answer)
    await expect.poll(() => (existsSync(set.log) ? readFileSync(set.log, 'utf8') : '')).toContain('"op":"build"')
    return { answer }
  }

  it('ends the engine when it is cancelled, and says so', async () => {
    const set = setUp({ FAKE_PINO_HANG: 'build' })
    const stop = new AbortController()
    const { answer } = await underWay(set, { signal: stop.signal })
    const engine = set.client.running!
    stop.abort()
    expect(await answer).toEqual({ ok: false, verdict: 'The build was cancelled' })
    await engine.exited
  }, 20_000)

  it('forget cancels what the engine is doing for the item', async () => {
    const set = setUp({ FAKE_PINO_HANG: 'build' })
    const { answer } = await underWay(set)
    const engine = set.client.running!
    await (set.kind.forget as NonNullable<KindDef['forget']>)(set.item(), 'removed')
    expect(await answer).toEqual({ ok: false, verdict: 'The build was cancelled' })
    await engine.exited
  }, 20_000)

  it("forget leaves another item's build alone, and the item may build again", async () => {
    const set = setUp({ FAKE_PINO_DELAY_MS: '300' })
    const { answer } = await underWay(set)
    await set.kind.forget!(set.item('other'), 'removed')
    expect((await answer).ok).toBe(true)
    await set.kind.forget!(set.item(), 'off')
    expect((await set.build('')).answer.ok).toBe(true)
  }, 20_000)
})

describe('a build with no 3D model', () => {
  const made = async (board: string) => (await setUp().build(board)).answer

  it("with KiCad there is made, with no scene and an error that says why in KiCad's words", async () => {
    const answer = await made('# fake: no-glb Error: no 3D model for the board\n')
    expect(answer.ok).toBe(true)
    expect(answer.scene).toBeUndefined()
    // First, so that it is among the problems the app keeps.
    expect(answer.problems![0]).toEqual({ message: 'The 3D model was not made: Error: no 3D model for the board', severity: 'error', code: 'kernel/model_missing' })
  })

  it('says so when KiCad failed at nothing and wrote none', async () => {
    expect((await made('# fake: no-glb\n')).problems![0].message).toBe('The 3D model was not made: kicad-cli wrote no board.glb')
  })

  it('keeps to 200 problems, and counts what it leaves out', async () => {
    const answer = await made('# fake: no-glb\n# fake: no-findings\n# fake: flood 250\n')
    expect(answer.problems).toHaveLength(200)
    expect(answer.problems![0].code).toBe('kernel/model_missing')
    expect((answer.data as { truncated: number }).truncated).toBe(51)
  })

  // With no KiCad there was nothing to make one with, which the engine's own warning says.
  it('without KiCad has no such error', async () => {
    const answer = await made('# fake: no-kicad\n')
    expect(answer.ok).toBe(true)
    expect(answer.scene).toBeUndefined()
    expect(answer.problems!.map((problem) => problem.code)).not.toContain('kernel/model_missing')
  })

  it('has no such error when the build failed, or when there is a model', async () => {
    for (const board of ['# fake: fail\n', '']) expect((await made(board)).problems!.map((p) => p.code)).not.toContain('kernel/model_missing')
  })
})

describe("the scene of a routed board", () => {
  /** Builds, routes that build with the stand-in's router, and marks the route's model so that it is told apart. */
  async function routed() {
    const set = setUp()
    const first = await set.build('')
    const folders = { project: first.item.dir, out: first.out, store: set.store, cache: set.cache }
    const route = await set.client.job<{ state: string; artifacts: { glb: string } }>('route', { ...folders, options: { install: false } })
    expect(route.state).toBe('done')
    const model = join(set.store, route.artifacts.glb)
    writeFileSync(model, Buffer.concat([readFileSync(model), Buffer.alloc(4)]))
    return { ...set, first, model }
  }

  it("is the build's own model before a route", async () => {
    const { answer, out } = await setUp().build('')
    expect(answer.scene!.glb).toBe(join(out, 'board.glb'))
  })

  it("is the route's model, copied into the build's folder, while the copper is current", async () => {
    const { build, model } = await routed()
    const { answer, out } = await build('')
    expect((answer.data as { routing: { state: string } }).routing.state).toBe('current')
    expect(answer.scene).toMatchObject({ glb: join(out, 'route.glb'), refs: join(out, 'board.refs.json'), space: 'gltf' })
    expect(readFileSync(answer.scene!.glb).equals(readFileSync(model))).toBe(true)
    expect(Object.values(JSON.parse(readFileSync(answer.scene!.refs, 'utf8')).nodes as object)).toEqual(expect.arrayContaining(['U2', 'board']))
  })

  it("is the build's own again once the copper is stale", async () => {
    const { build } = await routed()
    const { answer, out } = await build('# fake: move U2 1 0\n')
    expect((answer.data as { routing: { state: string } }).routing.state).toBe('stale')
    expect(answer.scene!.glb).toBe(join(out, 'board.glb'))
  })

  it("is the build's own when the route kept no model", async () => {
    const { build, model } = await routed()
    rmSync(model)
    const { answer, out } = await build('')
    expect(answer.scene!.glb).toBe(join(out, 'board.glb'))
  })

  it.each(['../../elsewhere', 'routes/other/key', 'routes/ctl/../other/key', 'routes/ctl', '/etc', 7, null])(
    "reads no model from %j, which is no folder of the board's routes",
    async (route) => {
      const { build, store: out } = await routed()
      const answered = await build('')
      const result = JSON.parse(readFileSync(join(answered.out, 'result.json'), 'utf8'))
      const kind = boardKind({
        engine: { request: async <T>() => ({ result: { ...result, routing: { state: 'current', route } } }) as T },
        folders: async () => ({ store: out, cache: out }),
        newest: () => null
      })
      const again = await kind.build!(answered.item, { project: { id: 'p', dir: root, name: 'lamp' }, number: 3, signal: new AbortController().signal, out: answered.out, sources: { 'board.py': 'a' }, shared: {}, skipped: [], reads: {}, progress: () => {} })
      expect(again.scene!.glb).toBe(join(answered.out, 'board.glb'))
    }
  )
})

describe('describe', () => {
  const asked = async (rest: string | null) => {
    const set = setUp()
    const { item } = await set.build('')
    return set.kind.describe!(rest === null ? item.id : `${item.id}/${rest}`, item, { project: { id: 'p', dir: root, name: 'lamp' } })
  }

  it.each([
    ['U2', 'U2', 'part U2 · AP2112K-3.3 · SOT-23-5'],
    ['U2.1', 'U2.1', 'pin U2.1 VIN · on net VBUS'],
    ['net:VBUS', 'VBUS', 'net VBUS · '],
    ['board', 'ctl', 'board · 56 x 44 mm'],
    [null, 'ctl', 'board · 56 x 44 mm']
  ])('says %s from the newest good build', async (rest, label, line) => {
    expect(await asked(rest)).toEqual({ label, line: expect.stringContaining(line) })
  })

  it('knows nothing the newest good build does not have', async () => {
    expect(await asked('U99')).toBeNull()
  })

  it('knows nothing below a board that has no good build', async () => {
    const set = setUp()
    const { item } = await set.build('# fake: fail\n')
    expect(await set.kind.describe!(`${item.id}/U2`, item, { project: { id: 'p', dir: root, name: 'lamp' } })).toBeNull()
  })
})

describe('needs', () => {
  async function asked(board: string) {
    const set = setUp()
    const { item, out } = await set.build(board)
    return set.kind.needs!(item, { project: { id: 'p', dir: root, name: 'lamp' }, build: { number: 1, out }, signal: new AbortController().signal })
  }

  it('says what a build needs: the board to order, and the components to buy', async () => {
    const lines = await asked('')
    expect(lines[0]).toMatchObject({ group: 'order', name: 'Circuit board ctl' })
    expect(lines.find((line) => line.ref === 'ctl/U2')).toMatchObject({ group: 'buy', count: 1, same: 'lcsc:C51118' })
  })

  it('says a board.py with no board in it yet needs nothing', async () => {
    expect(await asked('from pino import Board\n\nb = Board("ctl", layers=2)\n')).toEqual([])
  })
})

describe('lasting', () => {
  const { kind } = setUp()
  it.each(['board', 'U1', 'SW1', 'J_A3', 'U1.3', 'J1.A4', 'J1.SH', 'net:VBUS', 'net:USB_D+', 'net:+3V3', 'net:unconnected-(U1-Pad3)'])('keeps %s', (rest) => {
    expect(kind.lasting!(rest)).toBe(true)
  })
  it.each(['track:4f0c', 'via:4f0c', 'zone:GND', 'u1', 'U', 'U1.', 'U1.3.4', 'net:', 'net:a b', ''])('drops %j', (rest) => {
    expect(kind.lasting!(rest)).toBe(false)
  })
})
