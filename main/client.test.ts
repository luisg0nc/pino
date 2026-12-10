import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { type ClientOptions, EngineClient, EngineError, runEngine } from './client'
import { type RawSpec, testEngine } from './testEngine'

const FAKE = fileURLToPath(new URL('../test/fake-engine.mjs', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'molda-pino-client-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const clients: EngineClient[] = []
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.dispose()))
})

function folders(boardPy = '# a board\n') {
  const base = mkdtempSync(join(root, 'run-'))
  const named = { project: join(base, 'board'), out: join(base, 'out'), store: join(base, 'store'), cache: join(base, 'cache') }
  for (const dir of Object.values(named)) mkdirSync(dir)
  writeFileSync(join(named.project, 'board.py'), boardPy)
  return named
}

function make(env: Record<string, string> = {}, over: Partial<ClientOptions> = {}) {
  const log = join(mkdtempSync(join(root, 'log-')), 'requests.jsonl')
  const started: RawSpec[] = []
  const client = new EngineClient({
    engine: {
      start: ((spec: RawSpec) => {
        started.push(spec)
        return testEngine.start(spec as never)
      }) as never
    },
    spec: () => ({ command: [process.execPath, FAKE, 'serve'], env: { FAKE_PINO_LOG: log, ...env } }),
    cwd: root,
    ...over
  })
  clients.push(client)
  /** The request lines the engines read, of all that were started. */
  const sent = (): Array<Record<string, unknown>> => {
    try {
      return readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => !('argv' in line))
    } catch {
      return []
    }
  }
  return { client, started, sent }
}

const refusal = async (work: Promise<unknown>): Promise<EngineError> => {
  const error = await work.then(
    () => {
      throw new Error('it was answered')
    },
    (e: unknown) => e
  )
  expect(error).toBeInstanceOf(EngineError)
  return error as EngineError
}

const until = async (what: () => boolean, ms = 5000): Promise<void> => {
  const end = Date.now() + ms
  while (!what()) {
    if (Date.now() > end) throw new Error('it did not happen')
    await new Promise((done) => setTimeout(done, 10))
  }
}

describe('the engine client: ordered requests', () => {
  it('starts nothing until asked, then one engine that writes no bytecode', async () => {
    const { client, started } = make()
    expect(started).toHaveLength(0)
    expect(await client.ping()).toMatchObject({ kernel: '0.3.0-fake', schema: 'pino.build/2', serve: 4 })
    await client.ping()
    expect(started).toHaveLength(1)
    expect(started[0]).toMatchObject({ cwd: root,env: { PYTHONDONTWRITEBYTECODE: '1' } })
  })

  it('answers each with its own answer, in the order they were asked', async () => {
    const { client, sent } = make({ FAKE_PINO_DELAY_MS: '100' })
    const at = folders()
    const order: string[] = []
    const [built, pong, status] = await Promise.all([
      client.request<{ result: { number: number; verdict: string } }>('build', { ...at, number: 4 }).finally(() => order.push('build')),
      client.ping().finally(() => order.push('ping')),
      client.request<{ status: { state: string } }>('route_status', { ...at }).finally(() => order.push('route_status'))
    ])
    expect(order).toEqual(['build', 'ping', 'route_status'])
    expect(built.result).toMatchObject({ number: 4, verdict: 'ok' })
    expect(pong.serve).toBe(4)
    expect(status.status.state).toBe('none')
    expect(sent().map((line) => line.op)).toEqual(['build', 'ping', 'route_status'])
  })

  it("starts a request's time when the engine is asked, not while it waits behind another", async () => {
    const { client } = make({ FAKE_PINO_DELAY_MS: '400' })
    const answers = [1, 2, 3].map((number) => client.request('build', { ...folders(), number }, { timeoutMs: 1000 }))
    await expect(Promise.all(answers)).resolves.toHaveLength(3)
  })

  it('carries what a request says through as it is, and no id or op of the body', async () => {
    const { client, sent } = make()
    const at = folders()
    await client.request('build', { ...at, number: 1, options: { parts_network: false }, id: 99, op: 'shutdown' })
    expect(sent()).toEqual([{ ...at, number: 1, options: { parts_network: false }, id: expect.any(Number), op: 'build' }])
    expect(sent()[0].id).not.toBe(99)
  })

  it("refuses in the engine's words what the engine refuses", async () => {
    const { client } = make()
    const error = await refusal(client.request('nonsense'))
    expect(error).toMatchObject({ kind: 'refused', message: "unknown op 'nonsense'" })
  })

  it('refuses in words one it does not answer in time, and starts a new engine for the next', async () => {
    const { client, started } = make({ FAKE_PINO_HANG: 'route_status' })
    const asked = client.request('route_status', folders(), { timeoutMs: 200 })
    const behind = client.ping()
    expect(await refusal(asked)).toMatchObject({ kind: 'timeout', message: "pino's engine did not answer route_status in 0.2 s." })
    await expect(behind).resolves.toMatchObject({ serve: 4 })
    expect(started).toHaveLength(2)
  })

  it("gives a request that names no time the client's own", async () => {
    const { client } = make({ FAKE_PINO_HANG: 'ping' }, { requestTimeoutMs: 150 })
    expect((await refusal(client.ping())).message).toBe("pino's engine did not answer ping in 0.15 s.")
  })

  it('ends the engine for one cancelled while it is being answered, and answers once that engine has gone', async () => {
    const { client, started } = make({ FAKE_PINO_HANG: 'build' })
    const at = folders()
    const stop = new AbortController()
    const asked = client.request('build', at, { signal: stop.signal })
    await until(() => started.length === 1)
    let gone = false
    const first = client.running!
    void first.exited.then(() => (gone = true))
    stop.abort()
    expect(await refusal(asked)).toMatchObject({ kind: 'cancelled' })
    expect(gone).toBe(true)
    await expect(client.ping()).resolves.toMatchObject({ serve: 4 })
    expect(started).toHaveLength(2)
  }, 20_000)

  it('never sends one cancelled while it waits, nor one cancelled before', async () => {
    const { client, sent } = make({ FAKE_PINO_DELAY_MS: '200' })
    const first = client.request('build', folders())
    const stop = new AbortController()
    const waiting = client.request('route_status', folders(), { signal: stop.signal })
    stop.abort()
    expect(await refusal(waiting)).toMatchObject({ kind: 'cancelled' })
    expect(await refusal(client.request('keep', {}, { signal: stop.signal }))).toMatchObject({ kind: 'cancelled' })
    await first
    await client.ping()
    expect(sent().map((line) => line.op)).toEqual(['build', 'ping'])
  })
})

describe('the engine client: jobs', () => {
  const built = async (client: EngineClient) => {
    const at = folders()
    await client.request('build', { ...at, number: 2 })
    return at
  }

  it('streams the events of a job and answers its result, with its options carried through', async () => {
    const { client, sent } = make()
    const at = await built(client)
    const events: Array<Record<string, unknown>> = []
    const result = await client.job<{ state: string; build: number }>('route', { ...at, options: { install: false } }, { onEvent: (e) => events.push(e) })
    expect(result).toMatchObject({ state: 'done', build: 2 })
    expect(events[0]).toMatchObject({ event: 'step', step: 'signals' })
    expect(events.filter((e) => e.event === 'net').length).toBeGreaterThan(5)
    expect(events.at(-1)).toMatchObject({ event: 'step_done' })
    expect(sent().at(-1)).toMatchObject({ op: 'route', options: { install: false } })
  })

  it('goes on to the result when what hears the events throws', async () => {
    const { client } = make()
    const at = await built(client)
    const onEvent = () => {
      throw new Error('no')
    }
    await expect(client.job('route', at, { onEvent })).resolves.toMatchObject({ state: 'done' })
  })

  it('does not hold up an ordered request while it runs', async () => {
    const { client } = make({ FAKE_PINO_ROUTE_MS: '100' })
    const at = await built(client)
    let ended = false
    const stop = new AbortController()
    const job = client.job('route', at, { signal: stop.signal }).finally(() => (ended = true))
    await client.ping()
    expect(ended).toBe(false)
    stop.abort()
    await job
  })

  it('cancels a job, out of order while a build is being answered, and hears how it ended', async () => {
    const { client, sent } = make({ FAKE_PINO_ROUTE_MS: '100', FAKE_PINO_DELAY_MS: '600' })
    const at = await built(client)
    const stop = new AbortController()
    let heard = 0
    const job = client.job<{ state: string }>('route', at, { signal: stop.signal, onEvent: () => heard++ })
    await until(() => heard > 0)
    let builtAgain = false
    const build = client.request('build', folders()).finally(() => (builtAgain = true))
    await until(() => sent().filter((line) => line.op === 'build').length === 2)
    stop.abort()
    await expect(job).resolves.toMatchObject({ state: 'cancelled' })
    expect(builtAgain).toBe(false)
    const route = sent().find((line) => line.op === 'route')!
    expect(sent().find((line) => line.op === 'cancel')).toMatchObject({ job: route.id })
    await build
  })

  it('asks again to cancel a job the engine had not started when it was first asked', async () => {
    const { client, sent } = make({ FAKE_PINO_ROUTE_MS: '100', FAKE_PINO_JOB_START_MS: '200' }, { cancelRetryMs: 20 })
    const at = await built(client)
    const stop = new AbortController()
    const job = client.job<{ state: string }>('route', at, { signal: stop.signal })
    stop.abort() // the engine reads the cancel before it has started the job
    await expect(job).resolves.toMatchObject({ state: 'cancelled' })
    expect(sent().filter((line) => line.op === 'cancel').length).toBeGreaterThan(1)
  })

  it('never sends a job cancelled while it waits behind an ordered request', async () => {
    const { client, sent } = make({ FAKE_PINO_DELAY_MS: '200' })
    const build = client.request('build', folders())
    const stop = new AbortController()
    const job = client.job('route', folders(), { signal: stop.signal })
    stop.abort()
    expect(await refusal(job)).toMatchObject({ kind: 'cancelled' })
    await build
    await client.ping()
    expect(sent().map((line) => line.op)).toEqual(['build', 'ping'])
  })

  it('gives up on a cancelled job the engine says nothing more of', async () => {
    const { client } = make({ FAKE_PINO_HANG: 'parts' }, { cancelRetryMs: 20, cancelGraceMs: 200 })
    const stop = new AbortController()
    const job = client.job('parts', { action: 'get', lcsc: 'C25804', cache: root }, { signal: stop.signal })
    await new Promise((done) => setTimeout(done, 100))
    stop.abort()
    expect(await refusal(job)).toMatchObject({ kind: 'cancelled' })
  })

  it('refuses in words a job that does not end in time, cancels it, and keeps the engine', async () => {
    const { client, started, sent } = make({ FAKE_PINO_HANG: 'parts' })
    const job = client.job('parts', { action: 'get', lcsc: 'C25804', cache: root }, { timeoutMs: 200 })
    expect(await refusal(job)).toMatchObject({ kind: 'timeout', message: "pino's engine did not answer parts in 0.2 s." })
    await until(() => sent().some((line) => line.op === 'cancel'))
    await client.ping()
    expect(started).toHaveLength(1)
  })

  it("refuses in the engine's words a job that stops", async () => {
    const { client } = make()
    expect(await refusal(client.job('route', folders()))).toMatchObject({ kind: 'refused', message: 'route job stopped: no build yet: save board.py first' })
  })
})

describe('the engine client: an engine that goes', () => {
  const marker = (): string => join(mkdtempSync(join(root, 'die-')), 'died')

  it('fails what it was asked with its last words, starts one more, and that one answers what waited', async () => {
    const { client, started } = make({ FAKE_PINO_DIE: 'build', FAKE_PINO_DIE_ONCE: marker() })
    const asked = client.request('build', folders())
    const behind = client.ping()
    expect(await refusal(asked)).toMatchObject({ kind: 'crash', message: "pino's engine stopped: fake engine died at build" })
    await expect(behind).resolves.toMatchObject({ serve: 4 })
    expect(started).toHaveLength(2)
  })

  it('fails the jobs that ran on it', async () => {
    const { client } = make({ FAKE_PINO_DIE: 'ping', FAKE_PINO_DIE_ONCE: marker(), FAKE_PINO_ROUTE_MS: '100' })
    const at = folders()
    await client.request('build', at)
    const job = refusal(client.job('route', at))
    const ping = refusal(client.ping())
    expect(await job).toMatchObject({ kind: 'crash' })
    await ping
  })

  it('restarts it once, at once, though nothing waits for it', async () => {
    const { client, started } = make({ FAKE_PINO_DIE: 'start' })
    expect((await refusal(client.ping())).message).toBe("pino's engine stopped: fake engine died at start")
    await until(() => started.length === 2 && client.running === null)
    await new Promise((done) => setTimeout(done, 300))
    expect(started).toHaveLength(2)
  })

  // In a container an engine sees the project that was open when it started, and MOLDA ends it at that project's close:
  // one started at once then would see none.
  it('where it is not to be started again at once, starts one only for what is asked next', async () => {
    const { client, started } = make({}, { restartAtOnce: () => false })
    await client.ping()
    const proc = client.running!
    await proc.dispose()
    await until(() => client.running === null)
    await new Promise((done) => setTimeout(done, 300))
    expect(started).toHaveLength(1)
    await expect(client.ping()).resolves.toMatchObject({ serve: 4 })
    expect(started).toHaveLength(2)
  })

  it('after a second stop within 30 s fails what waited, and starts one again only for what is asked next', async () => {
    const { client, started } = make({ FAKE_PINO_DIE: 'build' })
    const three = [1, 2, 3].map(() => refusal(client.request('build', folders())))
    for (const error of await Promise.all(three)) expect(error).toMatchObject({ kind: 'crash' })
    expect(started).toHaveLength(2)
    await expect(client.ping()).resolves.toMatchObject({ serve: 4 })
    expect(started).toHaveLength(3)
  })

  it('restarts it again after a stop that came later than that', async () => {
    const { client, started } = make({ FAKE_PINO_DIE: 'build' }, { restartWindowMs: 1 })
    await refusal(client.request('build', folders()))
    await new Promise((done) => setTimeout(done, 20))
    await refusal(client.request('build', folders()))
    await until(() => started.length === 3)
  })

  it('says why none may be started, in the words of what stood in the way', async () => {
    const { client } = make({}, {
      spec: () => {
        throw new Error("pino's Python environment is not made: press Make it now in the Toolkits room.")
      }
    })
    expect(await refusal(client.ping())).toMatchObject({ kind: 'not_ready', message: "pino's Python environment is not made: press Make it now in the Toolkits room." })
  })

  it('on dispose fails what it was asked, ends the engine, and starts none again', async () => {
    const { client, started } = make({ FAKE_PINO_HANG: 'build' })
    const asked = refusal(client.request('build', folders()))
    const behind = refusal(client.ping())
    await until(() => started.length === 1)
    const proc = client.running!
    await client.dispose()
    await proc.exited
    expect(await asked).toMatchObject({ kind: 'cancelled' })
    expect(await behind).toMatchObject({ kind: 'cancelled' })
    expect(await refusal(client.ping())).toMatchObject({ kind: 'cancelled' })
    expect(started).toHaveLength(1)
  }, 20_000)
})

describe('runEngine: one run of a command of the engine', () => {
  const spec = (args: string[], env: Record<string, string> = {}) => ({ command: [process.execPath, FAKE, ...args], env })
  const engine = { start: testEngine.start }

  it('hears each JSON line it prints and its status, and gives it no bytecode to write', async () => {
    const log = join(mkdtempSync(join(root, 'log-')), 'argv.jsonl')
    const heard: unknown[] = []
    const done = await runEngine(engine, spec(['version'], { FAKE_PINO_LOG: log }), { cwd: root, timeoutMs: 5000, onLine: (line) => heard.push(line) })
    expect(done.code).toBe(0)
    expect(done.last).toMatchObject({ kicad_cli: '10.0.6' })
    expect(heard).toEqual([done.last])
    expect(JSON.parse(readFileSync(log, 'utf8').trim())).toEqual({ argv: ['version'], bytecode: '1' })
  })

  it('answers what a run that failed said last', async () => {
    const done = await runEngine(engine, spec(['router', 'status', '--cache', root], { FAKE_PINO_ROUTER: 'missing' }), { cwd: root, timeoutMs: 5000 })
    expect(done.code).toBe(1)
    expect(done.last).toMatchObject({ installed: false })
  })

  it('says in words that one printed nothing, with its last words', async () => {
    await expect(runEngine(engine, spec(['what']), { cwd: root, timeoutMs: 5000 })).rejects.toThrow('fake engine: unknown command what')
  })

  it('ends one that takes too long, or is cancelled', async () => {
    const slow = spec(['version'], { FAKE_PINO_HANG: 'version' })
    await expect(runEngine(engine, slow, { cwd: root, timeoutMs: 200 })).rejects.toMatchObject({ kind: 'timeout' })
    const stop = new AbortController()
    const run = runEngine(engine, slow, { cwd: root, timeoutMs: 5000, signal: stop.signal })
    setTimeout(() => stop.abort(), 100)
    await expect(run).rejects.toMatchObject({ kind: 'cancelled' })
  }, 20_000)
})
