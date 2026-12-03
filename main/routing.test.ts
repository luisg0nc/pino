import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { NO_BOARD_TO_ROUTE, routeTools } from './routing'
import { callTool, routingSetUp } from './testRouting'

const root = mkdtempSync(join(tmpdir(), 'molda-pino-routing-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const done: Array<() => Promise<unknown>> = []
afterEach(async () => {
  await Promise.all(done.splice(0).map((end) => end()))
})

/** A project with a built board `ctl`, unless `built` is false, and the tools `route_start` and `route` over it. */
async function setUp(env: Record<string, string> = {}, built = true) {
  const at = routingSetUp(root, env)
  done.push(at.dispose)
  if (built) await at.build()
  else at.addItem('ctl')
  const tools = routeTools(at.deps)
  const [starter, tool] = tools
  /** `start` is `route_start`; the rest are what `route` takes as its action. */
  const route = (action: string, item = 'ctl') =>
    action === 'start' ? callTool(starter, at.project, { item }) : callTool(tool, at.project, { item, action })
  const status = async () => (await route('status')).text
  const routed = async () => {
    expect((await route('start')).refused).toBeUndefined()
    return at.jobs.at(-1)!.done
  }
  return { ...at, tools, route, status, routed }
}

const STARTED =
  'Routing ctl #1 started. It takes minutes; the status line shows it, with Cancel. The next prompt says how it ended, and route with status says how it stands.'

describe('route_start', () => {
  it("starts the engine's route of the newest good build as the job Routing, never installing the router", async () => {
    const { route, jobs, asked, deps, store, cache, build } = await setUp()
    const second = await build()
    await build('ctl', '# fake: fail')
    expect(await route('start')).toEqual({ text: STARTED.replace('#1', '#2') })
    expect(jobs).toHaveLength(1)
    expect(jobs[0]).toMatchObject({ item: 'ctl', label: 'Routing' })
    await jobs[0].done
    const sent = asked().find((line) => line.op === 'route')!
    expect(sent).toMatchObject({ project: deps.host.items.list({ id: 'p' } as never)[0].dir, out: second.out, store, cache, options: { install: false } })
  })

  it('says the steps and nets as lines of the job', async () => {
    const { routed, jobs } = await setUp()
    await routed()
    expect(jobs[0].lines[0]).toBe('step signals (1 of 1)')
    expect(jobs[0].lines[1]).toMatch(/^net 1 of \d+: \S+ \(signals\)$/)
    expect(jobs[0].lines.length).toBeGreaterThan(2)
    expect(jobs[0].lines.every((line) => /^(step|net) /.test(line))).toBe(true)
  })

  it("ends with pino's routing verdict, and the board is built again", async () => {
    const { routed, requested } = await setUp()
    const end = await routed()
    expect(end.verdict).toMatch(/^Route r1: router (\d+)\/\1 nets in [\d.]+ s, 0 left, DRC clean$/)
    expect(end.problems).toEqual([])
    expect(requested).toEqual(['ctl'])
  })

  it("gives the route's findings as problems, with their places on the board", async () => {
    // The stand-in's route that is not done is the one with findings: no router, asked for with no install.
    const { jobs, route, requested } = await setUp({ FAKE_PINO_ROUTER: 'missing' })
    await route('start')
    const end = await jobs[0].done
    expect(end.verdict).toMatch(/^Route r1: KiCadRoutingTools 0\.17\.7 is not installed/)
    expect(end.problems).toEqual([expect.objectContaining({ severity: 'error', code: 'router/router_missing' })])
    expect(requested).toEqual([])
  })

  it('places a finding on the board and names its net or part', async () => {
    const { deps, jobs, route } = await setUp()
    const finding = { source: 'route', code: 'net_unrouted', severity: 'warning', message: 'SDA is open', nets: ['SDA'], at: { space: 'board', x: 1.5, y: -2, layer: 'F.Cu' } }
    deps.routes = { job: async <T>() => ({ state: 'done', headline: 'Route r1: 1 left', findings: [finding] }) as T }
    await route('start')
    expect((await jobs[0].done).problems).toEqual([
      { message: 'SDA is open', severity: 'warning', code: 'route/net_unrouted', ref: 'ctl/net:SDA', at: { view: 'ctl/board', data: { x: 1.5, y: -2, layer: 'F.Cu' } } }
    ])
  })

  it('refuses a second route in the words of the app', async () => {
    const { route, jobs } = await setUp({ FAKE_PINO_ROUTE_MS: '200' })
    await route('start')
    expect(await route('start')).toEqual({ text: 'ctl is already running Routing.', refused: true })
    expect(jobs).toHaveLength(1)
    await route('cancel')
  })

  it("refuses a board with no good build, in pino's words", async () => {
    const { route, jobs, build } = await setUp({}, false)
    expect(await route('start')).toEqual({ text: NO_BOARD_TO_ROUTE, refused: true })
    await build('ctl', '# fake: fail')
    expect(await route('start')).toEqual({ text: NO_BOARD_TO_ROUTE, refused: true })
    expect(await route('status')).toEqual({ text: NO_BOARD_TO_ROUTE, refused: true })
    expect(jobs).toEqual([])
  })

  it('names the router in what it needs, so that the app refuses it while there is none; route needs nothing', async () => {
    const [starter, tool] = (await setUp()).tools
    expect([starter, tool].map((one) => [one.name, one.needs])).toEqual([['route_start', ['router']], ['route', undefined]])
  })

  it('is the only way to start a route: route takes status and cancel', async () => {
    const { tools, project, jobs } = await setUp()
    await expect(callTool(tools[1], project, { item: 'ctl', action: 'start' })).rejects.toThrow()
    expect(jobs).toEqual([])
  })

  // Before the first answer of the readiness check the app refuses nothing: the engine says it, and fetches nothing.
  it("with no router and nothing refused yet, ends in the engine's words and installs nothing", async () => {
    const { route, jobs, asked, cache } = await setUp({ FAKE_PINO_ROUTER: 'missing' })
    expect((await route('start')).refused).toBeUndefined()
    expect((await jobs[0].done).verdict).toContain('press Install the router in the Toolkits room')
    expect(asked().find((line) => line.op === 'route')!.options).toEqual({ install: false })
    expect(existsSync(join(cache, 'krt'))).toBe(false)
  })

  it('refuses what is no board of the project', async () => {
    const { route, addItem } = await setUp()
    expect(await route('start', 'nope')).toEqual({ text: 'nope is not a pino board. The boards: ctl.', refused: true })
    addItem('lid', 'torno', 'part')
    expect(await route('start', 'lid')).toEqual({ text: 'lid is not a pino board. The boards: ctl.', refused: true })
  })

  it('says so when a newer build is on its way', async () => {
    const { route, coming } = await setUp()
    coming.add('ctl')
    expect((await route('start')).text).toBe(`${STARTED} A newer build of ctl is on its way: this routes #1.`)
  })
})

describe('a route that does not end well', () => {
  it('is cancelled by route cancel, which waits for it to end, and nothing is built', async () => {
    const { route, jobs, requested, status } = await setUp({ FAKE_PINO_ROUTE_MS: '200' })
    expect(await route('cancel')).toEqual({ text: 'No route is running.' })
    await route('start')
    await expect.poll(() => jobs[0].lines.length).toBeGreaterThan(0)
    expect(await route('cancel')).toEqual({ text: 'The route is cancelled.' })
    expect(jobs[0].end!.verdict).toMatch(/^Route r1: cancelled after [\d.]+ s$/)
    expect(requested).toEqual([])
    expect(await status()).toBe(`ctl #1 is not routed. The last route: ${jobs[0].end!.verdict}. Call route_start.`)
    expect(await route('cancel')).toEqual({ text: 'No route is running.' })
  })

  it("is cancelled by the person's Cancel, even before the engine has started it", async () => {
    const { route, jobs, requested } = await setUp({ FAKE_PINO_JOB_START_MS: '150', FAKE_PINO_ROUTE_MS: '100' })
    await route('start')
    jobs[0].cancel()
    expect((await jobs[0].done).verdict).toContain('cancelled')
    expect(requested).toEqual([])
  })

  it("is cancelled when the item's work is: the kind's forget", async () => {
    const { route, jobs, work, deps, project } = await setUp({ FAKE_PINO_ROUTE_MS: '200' })
    await route('start')
    work.cancel(deps.host.items.list(project)[0].dir)
    expect((await jobs[0].done).verdict).toContain('cancelled')
  })

  it('ends in words when the engine dies in the middle of it, and the board is not routed', async () => {
    const { route, jobs, requested, status, build } = await setUp({ FAKE_PINO_DIE: 'net' })
    await route('start')
    const end = await jobs[0].done
    expect(end.verdict).toBe("Routing stopped: pino's engine stopped: fake engine died at net")
    expect(end.problems).toEqual([{ message: end.verdict }])
    expect(requested).toEqual([])
    await build()
    expect(await status()).toBe(`ctl #2 is not routed. The last route: ${end.verdict}. Call route_start.`)
  })

  it('ends in words when the engine gives no route result', async () => {
    const { route, jobs, deps } = await setUp()
    deps.routes = { job: async <T>() => ({}) as T }
    await route('start')
    expect((await jobs[0].done).verdict).toBe("Routing stopped: pino's engine gave no route result")
  })
})

describe("what the Routing panel is told", () => {
  /** The stand-in's records say nothing of a build's data: this gives one what the engine would. */
  const told = async (at: Awaited<ReturnType<typeof setUp>>, number: number) => at.tools[2](at.project, 'ctl', number)

  it("is that a built board is not routed, with the board's size, layers, parts and nets", async () => {
    const at = await setUp()
    const view = await told(at, 1)
    expect(view.route).toEqual({ state: 'none', last: null })
    expect(view.board).toEqual({ width: expect.any(Number), height: expect.any(Number), layers: 2, parts: expect.any(Number), nets: expect.any(Number), copper: null })
    expect(view.board!.width).toBeGreaterThan(0)
    expect(view.board!.parts).toBeGreaterThan(0)
  })

  it("takes the parts and nets from the build's record where it has them", async () => {
    const at = await setUp()
    Object.assign(at.records.get('ctl')![0]!, { data: { counts: { parts: 7, nets: 5 }, routing: null } })
    expect((await told(at, 1)).board).toMatchObject({ parts: 7, nets: 5 })
  })

  it('follows a route as it runs, without asking the engine, and the toolkit hears of each change', async () => {
    const at = await setUp({ FAKE_PINO_ROUTE_MS: '200' })
    await at.route('start')
    await expect.poll(() => at.jobs[0].lines.length).toBeGreaterThan(1)
    const view = await told(at, 1)
    expect(view.route).toMatchObject({ state: 'running', build: 1, step: 'signals', of: expect.any(Number), index: expect.any(Number), seconds: expect.any(Number) })
    expect(at.asked().filter((line) => line.op === 'route_status')).toEqual([])
    expect(at.sent.length).toBeGreaterThan(1)
    expect(at.sent[0]).toEqual({ event: 'routing', body: { project: 'p', item: 'ctl' } })
    const before = at.sent.length
    await at.route('cancel')
    // The end is told once the route no longer counts as running.
    expect(at.sent.length).toBeGreaterThan(before)
    expect((await told(at, 1)).route).toEqual({ state: 'none', last: at.jobs[0].end!.verdict })
  })

  it('is the finished route of a build whose copper is current, with the routed copper and vias', async () => {
    const at = await setUp()
    await at.routed()
    const second = await at.build()
    const route = (await at.deps.asks.request<{ status: { route: string } }>('route_status', {
      project: at.deps.host.items.list(at.project)[0]!.dir, out: second.out, store: at.store, cache: at.cache
    })).status.route
    Object.assign(at.records.get('ctl')![0]!, { data: { counts: { parts: 22, nets: 14 }, routing: { state: 'current', number: 1, route } } })
    const view = await told(at, 2)
    expect(view.route).toEqual({ state: 'current', number: 1, open: [], unrouted: 0, drcErrors: 0, share: 1, seconds: expect.any(Number) })
    expect(view.board!.copper!.mm).toBeGreaterThan(0)
    expect(view.board!.copper!.vias).toBeGreaterThanOrEqual(0)
  })

  it('is copper that no longer fits, with why', async () => {
    const at = await setUp()
    await at.routed()
    await at.build('ctl', '# fake: move U2 1 0')
    expect((await told(at, 2)).route).toEqual({ state: 'stale', number: 1, because: ['parts moved'] })
  })

  it('says why when the engine cannot say where the route stands, and keeps what the board holds', async () => {
    const at = await setUp({ FAKE_PINO_DIE: 'route_status' })
    const view = await told(at, 1)
    expect(view.route).toEqual({ state: 'unknown', why: expect.stringContaining('fake engine died at route_status') })
    expect(view.board).not.toBeNull()
  })

  it('refuses what is no board of the project, and a build whose folder is not there', async () => {
    const at = await setUp()
    await expect(at.tools[2](at.project, 'nope', 1)).rejects.toThrow('nope is not a pino board. The boards: ctl.')
    await expect(told(at, 9)).rejects.toThrow('ctl #9 has no build folder to read.')
  })
})

describe('route status', () => {
  it('says the board is not routed, then routed, as the engine says it of the newest good build', async () => {
    const { status, routed, build, asked } = await setUp()
    expect(await status()).toBe('ctl #1 is not routed. Call route_start.')
    await routed()
    await build()
    expect(await status()).toMatch(/^ctl #2 is routed \(route r1\): every connection made, 0 DRC errors, the router did 100 % in [\d.]+ s\.$/)
    expect(asked().filter((line) => line.op === 'route_status')).toHaveLength(2)
  })

  it('says that the copper no longer fits, and why', async () => {
    const { status, routed, build } = await setUp()
    await routed()
    await build('ctl', '# fake: move U2 1 0')
    expect(await status()).toBe('The copper of r1 no longer fits ctl #2: parts moved. Call route_start.')
  })

  it('says how far a running route is', async () => {
    const { route, status } = await setUp({ FAKE_PINO_ROUTE_MS: '100' })
    await route('start')
    await expect.poll(status).toMatch(/^Routing ctl #1 in the background: net \d+ of \d+ \(\S+\), step signals, \d+ s so far\.$/)
    await route('cancel')
  })

  it('names the nets the current route left open, from its route.json', async () => {
    const { status, deps, store } = await setUp()
    mkdirSync(join(store, 'routes', 'ctl', 'k'), { recursive: true })
    writeFileSync(join(store, 'routes', 'ctl', 'k', 'route.json'), JSON.stringify({ findings: [{ code: 'net_unrouted', nets: ['SDA'] }, { code: 'net_unrouted', nets: ['SDA', 'SCL'] }, { code: 'other', nets: ['VBUS'] }] }))
    deps.asks = { request: async <T>() => ({ status: { state: 'current', number: 3, unrouted: 2, drc_errors: 1, router_share: 0.9, router_seconds: 52, route: 'routes/ctl/k', stale_because: [] } }) as T }
    expect(await status()).toBe('ctl #1 is routed (route r3): 2 nets left open, 1 DRC error, the router did 90 % in 52 s. Open: SDA, SCL.')
  })

  it("refuses in the engine's words when it cannot say", async () => {
    const { route, build } = await setUp({ FAKE_PINO_DIE: 'route_status' })
    await build()
    expect(await route('status')).toEqual({ text: "pino's engine stopped: fake engine died at route_status", refused: true })
  })
})
