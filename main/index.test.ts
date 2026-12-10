import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Engine, KindDef, MainHost,ReadinessCheck, RequirementCheckDef, SessionPart, ToolDef } from '@molda/sdk'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { activate, deactivate } from './index'
import { MAKE, ROUTER } from './ready'
import { type RawSpec, testEngine } from './testEngine'

const FAKE = fileURLToPath(new URL('../test/fake-engine.mjs', import.meta.url))
const TOOLKIT = fileURLToPath(new URL('..', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'molda-pino-index-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
afterEach(async () => {
  await deactivate()
  vi.unstubAllEnvs()
})

type Action = Parameters<MainHost['readiness']['onAction']>[1]
type Python = Parameters<MainHost['engine']['python']>[0]

/** The part of a host that activating uses. Its `python` runs the stand-in engine, as the app runs the real one. */
function fakeHost(env: Record<string, string> = {}, made = true, engineOver: Partial<MainHost['engine']> = {}) {
  const folder = mkdtempSync(join(root, 'host-'))
  const log = join(folder, 'log.jsonl')
  const cache = join(folder, 'cache')
  const actions = new Map<string, Action>()
  const optional: string[] = []
  const pythons: Python[] = []
  const processes: Engine[] = []
  let check!: () => Promise<ReadinessCheck[]>
  const kinds: KindDef[] = []
  const tools: ToolDef<any>[] = []
  const provided: object[] = []
  const parts: SessionPart[] = []
  /** The ids of the exports pino registered. */
  const exported: string[] = []
  const checks: RequirementCheckDef<any>[] = []
  const handlers = new Map<string, Parameters<MainHost['ui']['handle']>[1]>()
  const storage = join(folder, 'project', '.molda', 'pino')
  const sync = vi.fn(async (_spec: { project: string }, _say: (line: string) => void, _signal: AbortSignal) => {})
  const host = {
    toolkit: { id: 'pino', dir: TOOLKIT, version: '0.1.0' },
    readiness: {
      register: (run: typeof check, opts?: { optional?: string[] }) => {
        check = run
        optional.push(...(opts?.optional ?? []))
      },
      onAction: (id: string, run: Action) => actions.set(id, run)
    },
    cache: { dir: async () => cache },
    items: { registerKind: (kind: KindDef) => kinds.push(kind), list: () => [{ id: 'ctl', toolkit: 'pino', kind: 'board', dir: join(folder, 'project', 'ctl') }] },
    tools: { register: (tool: ToolDef<any>) => tools.push(tool) },
    exports: { register: (def: { id: string }) => exported.push(def.id) },
    provide: (api: object) => provided.push(api),
    views: { captureOptions: () => {} },
    session: { contribute: (part: SessionPart) => parts.push(part) },
    brief: { registerCheck: (check: RequirementCheckDef<any>) => checks.push(check) },
    library: { register: () => {} },
    ui: { handle: (op: string, fn: Parameters<MainHost['ui']['handle']>[1]) => void handlers.set(op, fn), send: () => {} },
    builds: { latest: () => [{ number: 1, status: 'ok' }], out: () => join(storage, 'builds', 'ctl', '1'), state: () => ({ status: 'ok' }), request: () => {} },
    jobs: { state: () => null, run: (_project: unknown, _spec: unknown, fn: (say: () => void, signal: AbortSignal) => Promise<unknown>) => ({ done: fn(() => {}, new AbortController().signal) }) },
    storage: { dir: async () => storage },
    engine: {
      start: (spec: RawSpec) => {
        const proc = testEngine.start(spec as never) as unknown as Engine
        processes.push(proc)
        return proc
      },
      python: (spec: Python) => {
        pythons.push(spec)
        return { command: [process.execPath, FAKE, ...(spec.args ?? [])], env: { FAKE_PINO_LOG: log, ...env } }
      },
      uv: async () => ({ found: true, version: '0.9.1' }),
      environment: async () => ({ made, current: made, dir: folder }),
      sync,
      ...engineOver
    }
  } as unknown as MainHost
  activate(host)
  const runs = (): string[][] =>
    existsSync(log)
      ? readFileSync(log, 'utf8').trim().split('\n').map((line) => (JSON.parse(line) as { argv?: string[] }).argv).filter((argv) => argv !== undefined)
      : []
  return { actions, optional, check: () => check(), pythons, processes, runs, cache, sync, kinds, tools, provided, parts, checks, handlers, exports: exported, storage, folder, log }
}

/** A build of a board `ctl` of this host, asked of the kind it registered. */
function buildOf(host: ReturnType<typeof fakeHost>, number = 1) {
  const dir = join(host.folder, 'project', 'ctl')
  const out = join(host.storage, 'builds', 'ctl', String(number))
  for (const one of [dir, out]) mkdirSync(one, { recursive: true })
  writeFileSync(join(dir, 'board.py'), '')
  return host.kinds[0].build!(
    { id: 'ctl', toolkit: 'pino', kind: 'board', dir },
    { project: { id: 'p', dir: join(host.folder, 'project'), name: 'lamp' }, number, signal: new AbortController().signal, out, sources: { 'board.py': 'a' }, shared: {}, skipped: [], reads: {}, progress: () => {} }
  )
}

const asked = (host: ReturnType<typeof fakeHost>) =>
  readFileSync(host.log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { op?: string; store?: string; cache?: string })

const gone = async (processes: Array<{ exited: Promise<unknown> }>) => {
  await Promise.all(processes.map((proc) => proc.exited))
}

describe('activate', () => {
  it('registers its check with the router and the older lock optional, and names the router in the tools that need it', () => {
    const host = fakeHost()
    expect([...host.optional].sort()).toEqual(['environment-current', 'libraries', 'router'])
    expect(host.tools.filter((tool) => tool.needs).map((tool) => [tool.name, tool.needs])).toEqual([
      ['route_start', ['router']],
      ['route_net', ['router']]
    ])
  })

  it("registers the board, which one engine builds into the toolkit's storage and cache", async () => {
    const host = fakeHost()
    expect(host.kinds.map((kind) => kind.kind)).toEqual(['board'])
    expect(host.processes).toHaveLength(0)
    expect((await buildOf(host, 1)).ok).toBe(true)
    expect((await buildOf(host, 2)).ok).toBe(true)
    expect(host.processes).toHaveLength(1)
    expect(asked(host).find((line) => line.op === 'build')).toMatchObject({ store: host.storage, cache: host.cache })
    expect(host.pythons).toEqual([expect.objectContaining({ module: 'pino_kernel.cli', args: ['serve'], sync: false })])
    await deactivate()
    await gone(host.processes)
  })

  it('registers the routing tools and the trials, which run on engines of their own, apart from the one that builds', async () => {
    const host = fakeHost({ FAKE_PINO_ROUTE_MS: '100' })
    expect(host.tools.map((tool) => tool.name)).toEqual(['route_start', 'route', 'route_net', 'nudge', 'keep', 'check', 'measure', 'nets', 'trace', 'ratsnest', 'parts'])
    // The fab files are an export, not a tool of the agent's.
    expect(host.exports).toEqual(['fab'])
    await buildOf(host)
    const project = { id: 'p', dir: join(host.folder, 'project'), name: 'lamp' }
    const call = (name: string, args: object) => host.tools.find((tool) => tool.name === name)!.run(args as never, { project, signal: new AbortController().signal })
    expect((await call('route_start', { item: 'ctl' })).refused).toBeUndefined()
    expect((await call('keep', { item: 'ctl', net: 'VBUS' })).refused).toBeUndefined()
    // The builder, the one that routes and the one that is asked. Whether the router is there is the app's to ask.
    expect(host.runs().filter((argv) => argv[0] === 'serve')).toHaveLength(3)
    expect(host.runs().filter((argv) => argv[0] === 'router')).toEqual([])
    await call('route', { item: 'ctl', action: 'cancel' })
    await deactivate()
    await gone(host.processes)
  }, 20_000)

  it('publishes the nets and the parts, adds to each prompt, and compares builds on the engine that is asked the rest', async () => {
    const host = fakeHost()
    expect(host.provided.map((api) => Object.keys(api))).toEqual([['nets', 'parts']])
    expect(host.parts.map((part) => Object.keys(part))).toEqual([['promptContext']])
    await buildOf(host)
    const item = { id: 'ctl', toolkit: 'pino', kind: 'board', dir: join(host.folder, 'project', 'ctl') }
    const side = { record: { number: 1 } as never, out: join(host.storage, 'builds', 'ctl', '1') }
    const ctx = { project: { id: 'p', dir: join(host.folder, 'project'), name: 'lamp' }, signal: new AbortController().signal }
    expect((await host.kinds[0].diff!(item, side, side, ctx)).lines).toHaveLength(1)
    // The builder, and the one that was asked.
    expect(host.processes).toHaveLength(2)
    await deactivate()
    await gone(host.processes)
  }, 20_000)

  it("answers its UI where the routing of a build stands, for a call that names a board and a build's number", async () => {
    const host = fakeHost()
    await buildOf(host, 1)
    const routing = host.handlers.get('routing')!
    const project = { id: 'p', dir: join(host.folder, 'project'), name: 'lamp' }
    expect(await routing({ item: 'ctl', build: 1 }, { project })).toMatchObject({ route: { state: 'none', last: null }, board: { layers: 2 } })
    for (const body of [null, {}, { item: 'ctl' }, { item: 'ctl', build: '1' }, { item: 'ctl', build: 0 }, { item: 4, build: 1 }]) {
      await expect(async () => routing(body, { project })).rejects.toThrow('routing takes an item and the number of a build')
    }
    await expect(async () => routing({ item: 'ctl', build: 1 }, { project: null })).rejects.toThrow('No project is open.')
  })

  it('registers the requirement the app can check of a board, and says what a ref of one has', () => {
    const host = fakeHost()
    expect(host.checks.map(({ id, kind }) => [id, kind])).toEqual([['fits-within', 'board']])
    expect(host.kinds[0].features).toBeTypeOf('function')
  })

  it("cancels an item's route when the kind forgets it", async () => {
    const host = fakeHost({ FAKE_PINO_ROUTE_MS: '200' })
    await buildOf(host)
    const project = { id: 'p', dir: join(host.folder, 'project'), name: 'lamp' }
    const call = (name: string, args: object) => host.tools.find((tool) => tool.name === name)!.run(args as never, { project, signal: new AbortController().signal })
    const route = (action: string) => call('route', { item: 'ctl', action })
    await call('route_start', { item: 'ctl' })
    await host.kinds[0].forget!({ id: 'ctl', toolkit: 'pino', kind: 'board', dir: join(project.dir, 'ctl') }, 'removed')
    await expect.poll(async () => (await route('cancel')).text).toBe('No route is running.')
  }, 20_000)

  it('makes a new board with nothing on it, named for the item', async () => {
    const host = fakeHost()
    const item = { id: 'ctl', toolkit: 'pino', kind: 'board', dir: join(host.folder, 'ctl') }
    const files = await host.kinds[0].create!(item, { project: { id: 'p', dir: host.folder, name: 'lamp' }, input: {} })
    expect(files['board.py']).toContain('b = Board("ctl", layers=2)\n')
  })

  it('on deactivate ends the engine that is building', async () => {
    const host = fakeHost({ FAKE_PINO_HANG: 'build' })
    const built = buildOf(host)
    await expect.poll(() => (existsSync(host.log) ? readFileSync(host.log, 'utf8') : '')).toContain('"op":"build"')
    await deactivate()
    expect((await built).ok).toBe(false)
    await gone(host.processes)
  }, 20_000)

  it("checks what pino needs with the toolkit's own engine, syncing nothing, and leaves none running", async () => {
    const host = fakeHost()
    const checks = await host.check()
    expect(checks.map((c) => [c.label, c.ok, c.found])).toEqual([
      ['uv', true, '0.9.1'],
      ['Python environment', true, 'pino-kernel 0.3.0-fake'],
      ['Python environment is up to date', true, undefined],
      ['KiCad', true, '10.0.6, with its libraries'],
      ['KiCad libraries', true, 'symbols in /usr/share/kicad/symbols'],
      ['Router', true, 'KiCadRoutingTools 0.17.7']
    ])
    for (const spec of host.pythons) expect(spec).toMatchObject({ project: 'engine', module: 'pino_kernel.cli', sync: false })
    expect(host.runs().sort()).toEqual([['router', 'status', '--cache', host.cache], ['serve'], ['version', '--cache', host.cache]])
    await gone(host.processes)
    expect(host.sync).not.toHaveBeenCalled()
  })

  it('runs no engine while the environment is not made', async () => {
    const host = fakeHost({}, false)
    expect((await host.check()).map((c) => c.ok)).toEqual([true, false, false, false, false, false])
    expect(host.processes).toHaveLength(0)
  })

  it("makes the environment from the engine's project", async () => {
    const host = fakeHost({}, false)
    const say = vi.fn()
    const stop = new AbortController()
    await host.actions.get(MAKE)!(say, stop.signal)
    expect(host.sync).toHaveBeenCalledWith({ project: 'engine' }, say, expect.any(AbortSignal))
  })

  it('says in the next check why the environment could not be made', async () => {
    const host = fakeHost({}, false)
    host.sync.mockRejectedValueOnce(new Error('no network'))
    await expect(host.actions.get(MAKE)!(() => {}, new AbortController().signal)).rejects.toThrow('no network')
    expect((await host.check())[1].fix).toBe("pino's Python environment could not be made: no network")
  })

  it("installs the router into the toolkit's cache folder, saying the engine's lines", async () => {
    const host = fakeHost({ FAKE_PINO_ROUTER: 'missing' })
    const routerCheck = async () => (await host.check()).find((one) => one.id === 'router')
    expect((await routerCheck())!.action).toEqual({ id: ROUTER, label: 'Install the router' })
    const said: string[] = []
    await host.actions.get(ROUTER)!((line) => said.push(line), new AbortController().signal)
    expect(said[0]).toMatch(/^Fetches KiCadRoutingTools 0\.17\.7 .* from github\.com\//)
    expect(said.slice(1)).toEqual(['fetching KiCadRoutingTools 0.17.7', 'downloading the router core', 'The router is installed.'])
    expect(host.runs()).toContainEqual(['router', 'install', '--cache', host.cache, '--events'])
    expect(await routerCheck()).toEqual({ id: 'router', label: 'Router', ok: true, found: 'KiCadRoutingTools 0.17.7' })
  })

  it('ends an install that is cancelled', async () => {
    const host = fakeHost({ FAKE_PINO_HANG: 'install' })
    const stop = new AbortController()
    const said: string[] = []
    const run = host.actions.get(ROUTER)!((line) => {
      said.push(line)
      if (line === 'waiting') stop.abort()
    }, stop.signal)
    await expect(run).rejects.toThrow()
    await gone(host.processes)
  }, 20_000)

  it('on deactivate ends what is running: an install, and the checks', async () => {
    const host = fakeHost({ FAKE_PINO_HANG: 'install' })
    let waiting!: () => void
    const heard = new Promise<void>((done) => (waiting = done))
    const run = host.actions.get(ROUTER)!((line) => line === 'waiting' && waiting(), new AbortController().signal)
    const ended = expect(run).rejects.toThrow()
    await heard
    const checking = host.check()
    await deactivate()
    await ended
    await checking
    await gone(host.processes)
  }, 20_000)

  describe('in a container', () => {
    const image = { ref: `ghcr.io/luisg0nc/pino-engine@sha256:${'0'.repeat(64)}`, megabytes: 600 }
    const contained = (env: Record<string, string> = {}, here = true) => {
      const uv = vi.fn(async () => ({ found: true, version: '0.9.1' }))
      const host = fakeHost(env, here, {
        where: () => 'container',
        runtime: async () => ({ found: true, kind: 'docker', version: '29.8.1', usable: true }),
        uv,
        environment: async () =>
          (here ? { made: true, current: true, dir: '/nowhere', image } : { made: false, current: false, dir: '/nowhere', problem: 'The image is not here yet: press Get the image.', image }) as never
      })
      return { ...host, uv }
    }

    it('asks for Docker and the image in place of uv, and gets the image with the same action', async () => {
      const host = contained({}, false)
      const checks = await host.check()
      expect(checks.map((one) => one.id)).toEqual(['container', 'image', 'environment', 'environment-current', 'kicad', 'libraries', 'router'])
      expect(checks[1]).toMatchObject({ ok: false, setup: true, action: { id: MAKE, label: 'Get the image, about 600 MB' } })
      expect(host.uv).not.toHaveBeenCalled()
      expect(host.processes).toHaveLength(0)
      await host.actions.get(MAKE)!(() => {}, new AbortController().signal)
      expect(host.sync).toHaveBeenCalledWith({ project: 'engine' }, expect.any(Function), expect.any(AbortSignal))
    })

    it("once the image is here, asks the engine in it, and says which parts have 3D models", async () => {
      const host = contained()
      const checks = await host.check()
      expect(checks.map((one) => [one.id, one.ok])).toEqual([
        ['container', true],
        ['image', true],
        ['environment', true],
        ['environment-current', true],
        ['kicad', true],
        ['libraries', true],
        ['models', true],
        ['router', true]
      ])
      expect(checks.find((one) => one.id === 'router')).not.toHaveProperty('action')
      await gone(host.processes)
    })

    it('installs no router: the one in the image is the one pino runs', async () => {
      const host = contained()
      await expect(host.actions.get(ROUTER)!(() => {}, new AbortController().signal)).rejects.toThrow("The router came with the engine's image")
      expect(host.runs()).not.toContainEqual(expect.arrayContaining(['install']))
    })

    it('starts no engine again by itself once one has gone: MOLDA ends one at the close of the project it sees', async () => {
      const host = contained()
      expect((await buildOf(host)).ok).toBe(true)
      expect(host.processes).toHaveLength(1)
      await host.processes[0]!.dispose()
      await new Promise((done) => setTimeout(done, 300))
      expect(host.processes).toHaveLength(1)
      expect((await buildOf(host, 2)).ok).toBe(true)
      expect(host.processes).toHaveLength(2)
    })
  })

  it('on this computer starts the engine that builds again at once when it has gone', async () => {
    const host = fakeHost()
    expect((await buildOf(host)).ok).toBe(true)
    await host.processes[0]!.dispose()
    await expect.poll(() => host.processes.length).toBe(2)
    await deactivate()
    await gone(host.processes)
  })

  it('hears of the stand-in engine of a test of the app only under MOLDA_TEST', async () => {
    vi.stubEnv('MOLDA_PINO_KERNEL', FAKE)
    vi.stubEnv('MOLDA_TEST', '')
    const plain = fakeHost()
    await plain.check()
    expect(plain.pythons.length).toBeGreaterThan(0)

    vi.stubEnv('MOLDA_TEST', '1')
    const host = fakeHost({}, false)
    expect((await host.check()).map((c) => [c.ok, c.found])).toEqual([
      [true, 'a stand-in'],
      [true, 'pino-kernel 0.3.0-fake'],
      [true, undefined],
      [true, '10.0.6, with its libraries'],
      [true, 'symbols in /usr/share/kicad/symbols'],
      [true, 'KiCadRoutingTools 0.17.7']
    ])
    expect(host.pythons).toHaveLength(0)
  })
})

describe("pino's tools that ask the engine for a job", () => {
  it("ask it on the engine that runs routes, not the builder's", async () => {
    const host = fakeHost()
    await buildOf(host)
    const parts = host.tools.find((tool) => tool.name === 'parts')!
    const said = await parts.run({ lcsc: 'C25804' } as never, { project: { id: 'p', dir: host.folder, name: 'lamp' }, signal: new AbortController().signal })
    expect(said.text).toContain('C25804 · basic')
    expect(host.processes).toHaveLength(2)
    await deactivate()
    await Promise.all(host.processes.map((one) => one.exited))
  })
})

describe('the skill', () => {
  const read = (path: string): string => readFileSync(join(TOOLKIT, path), 'utf8')
  const folder = (JSON.parse(read('toolkit.json')) as { skill: string }).skill

  it("is the one the manifest points at, named as its folder, and names only tools pino and the app have", () => {
    const said = read(join(folder, 'pino-board', 'SKILL.md'))
    expect(said).toMatch(/^---\nname: pino-board\ndescription: .{1,1000}\n---\n/)
    const registered = fakeHost().tools.map((tool) => `pino_${tool.name}`)
    const named = [...said.matchAll(/mcp__molda__(pino_[a-z_]+)/g)].map((m) => m[1])
    expect(named.filter((name) => !registered.includes(name))).toEqual([])
    expect([...new Set(named)].sort()).toEqual(registered.sort())
  })

  it('says to search the KiCad libraries before a footprint or a symbol is drawn by hand, with the id the library has', () => {
    const said = read(join(folder, 'pino-board', 'SKILL.md'))
    expect(said).toContain('mcp__molda__library')
    expect(said.replace(/\s+/g, ' ')).toContain('`toolkit` `pino`, `library` `kicad`')
    expect(said).toMatch(/before you (draw|write) a footprint/)
  })

  it("says nothing of what MOLDA does not have, or pino's old names", () => {
    expect(read(join(folder, 'pino-board', 'SKILL.md'))).not.toMatch(/\bBrief\b|brief\.md|add_card|\bcards?\b|resolve_mark|mcp__molda__resolve|\.pino\b|\bh\d+\b|mcp__pino/)
  })
})
