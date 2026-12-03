import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { netOf, netRef } from './refs'
import { NO_BOARD_TO_ROUTE, routeTools } from './routing'
import { callTool, routingSetUp } from './testRouting'
import { trialTools } from './trials'

const ROUTER_MISSING = 'Nothing was tried: the router is not installed. pino needs it to route: press Install the router in the Toolkits room.'

const root = mkdtempSync(join(tmpdir(), 'molda-pino-trials-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const done: Array<() => Promise<unknown>> = []
afterEach(async () => {
  await Promise.all(done.splice(0).map((end) => end()))
})

async function setUp(env: Record<string, string> = {}, built = true) {
  const at = routingSetUp(root, env)
  done.push(at.dispose)
  if (built) await at.build()
  else at.addItem('ctl')
  const tools = trialTools(at.deps)
  const call = (name: string, args: Record<string, unknown>, signal?: AbortSignal) =>
    callTool(tools.find((tool) => tool.name === name)!, at.project, { item: 'ctl', ...args }, signal)
  const sent = (op: string) => at.asked().filter((line) => line.op === op).at(-1)
  return { ...at, tools, call, sent }
}

const TRIALS: Array<[string, Record<string, unknown>]> = [
  ['route_net', { net: 'VBUS' }],
  ['nudge', { part: 'U2', by: [1, 0] }],
  ['keep', { net: 'VBUS' }]
]

describe('a net in a ref', () => {
  it('percent-encodes white space, / and %, and nothing else, and reads back', () => {
    expect(netRef('VBUS')).toBe('net:VBUS')
    expect(netRef('I2C/SDA 100%\tÀ')).toBe('net:I2C%2FSDA%20100%25%09À')
    expect(netOf(netRef('I2C/SDA 100%\tÀ'))).toBe('I2C/SDA 100%\tÀ')
    expect(netOf('U1')).toBeNull()
    expect(netOf('net:%')).toBeNull()
  })
})

describe('the trial tools', () => {
  it('are route_net, nudge and keep', async () => {
    expect((await setUp()).tools.map((tool) => tool.name)).toEqual(['route_net', 'nudge', 'keep'])
  })

  it("run the engine's trials on the newest good build, into the project's storage", async () => {
    const { call, sent, build, store, cache, deps, project } = await setUp()
    const second = await build()
    await build('ctl', '# fake: fail')
    const folders = { project: deps.host.items.list(project)[0].dir, out: second.out, store, cache }
    await call('route_net', { net: 'VBUS', region: [0, 0, 5, 5], layers: ['F.Cu'], corridor: [[1, 1]], rip: ['CC1'] })
    expect(sent('route_net')).toMatchObject({ ...folders, net: 'VBUS', region: [0, 0, 5, 5], layers: ['F.Cu'], corridor: [[1, 1]], rip: ['CC1'] })
    await call('nudge', { part: 'U2', by: [1, 0], rot: 90, back: false })
    expect(sent('nudge')).toMatchObject({ ...folders, part: 'U2', by: [1, 0], rot: 90, back: false })
    await call('keep', { net: 'VBUS' })
    expect(sent('keep')).toMatchObject({ ...folders, net: 'VBUS' })
    expect(readdirSync(join(store, 'trials')).sort()).toEqual(['1', '2', '3'])
  })

  it('answer what the trial would do and the line for board.py', async () => {
    const { call } = await setUp()
    expect(await call('route_net', { net: 'VBUS', layers: ['F.Cu'] })).toEqual({
      text: [
        'route_net VBUS: done',
        'before: net_complete no, unrouted_nets 3, drc_errors 0',
        'after: net_complete yes, unrouted_nets 2, drc_errors 0',
        'Write this into ctl/board.py:',
        'b.route_hint("VBUS", layers=["F.Cu"])'
      ].join('\n')
    })
    const nudged = (await call('nudge', { part: 'U2', by: [1, 0] })).text
    expect(nudged).toContain('before: crossings 4, length_mm 190, score 12')
    expect(nudged.endsWith('It replaces line 91.')).toBe(true)
    expect((await call('keep', { net: 'VBUS' })).text).toContain('b.keep_route("VBUS"')
  })

  it("take nets and parts as pino names them or as MOLDA's refs", async () => {
    const { call, sent } = await setUp()
    for (const net of ['VBUS', 'net:VBUS', 'ctl/net:VBUS', ' ctl/net:VBUS ']) {
      await call('keep', { net })
      expect(sent('keep')!.net).toBe('VBUS')
    }
    await call('route_net', { net: 'ctl/net:USB_D+', rip: ['net:CC1', 'ctl/net:CC2', 'GND'] })
    expect(sent('route_net')).toMatchObject({ net: 'USB_D+', rip: ['CC1', 'CC2', 'GND'] })
    await call('nudge', { part: 'ctl/U2' })
    expect(sent('nudge')!.part).toBe('U2')
  })

  // The router takes patterns in `rip`, which are the engine's to read and not names of the board.
  it('hand a pattern in rip to the router as it is written', async () => {
    const { call, sent } = await setUp()
    await call('route_net', { net: 'VBUS', rip: ['*', 'USB_*', 'ctl/net:CC?'] })
    expect(sent('route_net')!.rip).toEqual(['*', 'USB_*', 'CC?'])
  })

  it('answer a name the board has not with the nearest ones, and ask the engine nothing', async () => {
    const { call, sent } = await setUp()
    expect(await call('keep', { net: 'VBUSS' })).toMatchObject({ refused: true, text: expect.stringContaining('No net VBUSS. Nearest: VBUS') })
    expect(await call('route_net', { net: 'VBUS', rip: ['CC9'] })).toMatchObject({ refused: true, text: expect.stringContaining('No net CC9. Nearest: CC1') })
    expect(await call('nudge', { part: 'U9' })).toMatchObject({ refused: true, text: expect.stringContaining('No part U9. Nearest: U1, U2') })
    for (const part of ['net:VBUS', 'U2.1']) expect(await call('nudge', { part })).toEqual({ text: 'nudge moves a part: write it as U1.', refused: true })
    for (const op of ['keep', 'route_net', 'nudge']) expect(sent(op)).toBeUndefined()
  })

  it("refuse another board's refs, and what is no board", async () => {
    const { call, sent, build } = await setUp()
    await build('lid')
    for (const [name, args] of [['keep', { net: 'lid/net:VBUS' }], ['route_net', { net: 'VBUS', rip: ['lid/net:CC1'] }], ['nudge', { part: 'lid/U2' }]] as const) {
      expect(await call(name, args)).toEqual({ text: 'ctl and lid are two boards: ask about one at a time.', refused: true })
    }
    expect(await call('keep', { item: 'nope', net: 'VBUS' })).toEqual({ text: 'nope is not a pino board. The boards: ctl, lid.', refused: true })
    for (const op of ['keep', 'route_net', 'nudge']) expect(sent(op)).toBeUndefined()
  })

  it("refuse a board with no good build, in pino's words", async () => {
    const { call } = await setUp({}, false)
    for (const [name, args] of TRIALS) expect(await call(name, args)).toEqual({ text: NO_BOARD_TO_ROUTE, refused: true })
  })

  it('name the router in what route_net needs, so that the app refuses it; keep and nudge need nothing', async () => {
    const { tools } = await setUp()
    expect(tools.map((tool) => [tool.name, tool.needs])).toEqual([['route_net', ['router']], ['nudge', undefined], ['keep', undefined]])
  })

  // Before the first answer of the readiness check the app refuses nothing, so the engine is what must not fetch.
  it('that route tell the engine to install no router, and are refused in pino\'s words when there is none, using no trial number', async () => {
    const { call, sent, cache, store } = await setUp({ FAKE_PINO_ROUTER: 'missing' })
    for (const [name, args] of [['route_net', { net: 'VBUS' }], ['nudge', { part: 'U2', route: true }]] as const) {
      expect(await call(name, args)).toEqual({ text: ROUTER_MISSING, refused: true })
      expect(sent(name)!.options).toEqual({ install: false })
    }
    expect(existsSync(join(store, 'trials'))).toBe(false)
    expect((await call('keep', { net: 'VBUS' })).refused).toBeUndefined()
    expect((await call('nudge', { part: 'U2' })).text).not.toContain('router')
    expect(existsSync(join(cache, 'krt'))).toBe(false)
  })

  it("send a trial that routes as a job, which does not wait behind the app's questions, and a nudge with route", async () => {
    const { call, sent, deps } = await setUp()
    const jobs: string[] = []
    const routes = deps.routes
    deps.routes = { job: (op, body, options) => (jobs.push(op), routes.job(op, body, options)) }
    await call('route_net', { net: 'VBUS' })
    await call('nudge', { part: 'U2', route: true })
    await call('nudge', { part: 'U2' })
    await call('keep', { net: 'VBUS' })
    expect(jobs).toEqual(['route_net', 'nudge'])
    expect(sent('nudge')!.route).toBeUndefined()
  })

  it('run while a route runs', async () => {
    const { call, deps, project, jobs } = await setUp({ FAKE_PINO_ROUTE_MS: '200' })
    const [starter, route] = routeTools(deps)
    await callTool(starter, project, { item: 'ctl' })
    expect((await call('keep', { net: 'VBUS' })).refused).toBeUndefined()
    expect((await call('route_net', { net: 'VBUS' })).refused).toBeUndefined()
    expect(jobs[0].end).toBeUndefined()
    await callTool(route, project, { item: 'ctl', action: 'cancel' })
  })

  // The app aborts it at a cancel, a session's end, a release, a switch off and a project's close.
  it("end an ordered trial when the call's signal aborts", async () => {
    const { call, sent } = await setUp({ FAKE_PINO_HANG: 'keep' })
    const stop = new AbortController()
    const reply = call('keep', { net: 'VBUS' }, stop.signal)
    await expect.poll(() => sent('keep')).toBeDefined()
    stop.abort()
    expect(await reply).toEqual({ text: 'The trial was cancelled.', refused: true })
  }, 20_000)

  it("cancel a trial that routes, in the engine, when the call's signal aborts, and say how the engine ended it", async () => {
    const { call, deps } = await setUp()
    const signals: AbortSignal[] = []
    deps.routes = {
      job: <T>(_op: string, _body?: Record<string, unknown>, options?: { signal?: AbortSignal }) => {
        signals.push(options!.signal!)
        return new Promise<T>((resolve) => options!.signal!.addEventListener('abort', () => resolve({ headline: 'route_net VBUS: cancelled' } as T)))
      }
    }
    const stop = new AbortController()
    const reply = call('route_net', { net: 'VBUS' }, stop.signal)
    await expect.poll(() => signals.length).toBe(1)
    expect(signals[0].aborted).toBe(false)
    stop.abort()
    expect((await reply).text).toBe('route_net VBUS: cancelled')
  })

  it("say in words that a trial was cancelled with the item's work, or that the engine stopped", async () => {
    const hanging = await setUp({ FAKE_PINO_HANG: 'route_net' })
    const reply = hanging.call('route_net', { net: 'VBUS' })
    await expect.poll(() => hanging.sent('route_net')).toBeDefined()
    hanging.work.cancel(hanging.deps.host.items.list(hanging.project)[0].dir)
    expect(await reply).toEqual({ text: 'The trial was cancelled.', refused: true })
    const dying = await setUp({ FAKE_PINO_DIE: 'keep' })
    expect(await dying.call('keep', { net: 'VBUS' })).toEqual({ text: "pino's engine stopped: fake engine died at keep", refused: true })
  }, 20_000)

  it('say when the engine answers with no trial', async () => {
    const { call, deps } = await setUp()
    deps.asks = { request: async <T>() => ({ result: 'no' }) as T }
    expect(await call('keep', { net: 'VBUS' })).toEqual({ text: "pino's engine answered with something that is not a trial.", refused: true })
  })

  it('keep the line for board.py when the findings are many', async () => {
    const { call, deps } = await setUp()
    const findings = Array.from({ length: 60 }, (_, i) => ({ source: 'drc', code: 'clearance', severity: 'error', message: `too close ${i} ${'x'.repeat(300)}`, refs: ['U1'], at: { space: 'board', x: 1, y: 2 } }))
    deps.asks = { request: async <T>() => ({ result: { headline: 'Trial t1: done', findings, truncated: 5, snippet: 'b.keep_route("VBUS")', before: {}, after: {} } }) as T }
    const { text } = await call('keep', { net: 'VBUS' })
    expect(text.length).toBeLessThanOrEqual(8000)
    expect(text).toContain('[error] drc clearance · too close 0')
    expect(text).toContain('· at (1.00, 2.00) mm · ctl/U1')
    expect(text).toMatch(/and \d+ more findings\n/)
    expect(text.endsWith('Write this into ctl/board.py:\nb.keep_route("VBUS")')).toBe(true)
  })
})
