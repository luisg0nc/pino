// pino's main side. Its engine is the Python package in `engine/`, spoken to by `client.ts`. This registers what it
// needs on this computer, the board's kind and its tools (those that read a board, routing and the trials), its export
// of fab files, what the agent is told with each prompt, and what pino publishes.

import { join } from 'node:path'
import { containerChecks, type MainHost } from '@molda/sdk'
import { EngineClient, type EngineSpec, runEngine } from './client'
import { boardDiff } from './diff'
import { fabExport } from './exports'
import { fitsWithin } from './fits'
import { boardKind } from './kind'
import { registerLibrary } from './library'
import { boardsPrompt } from './prompt'
import { pinoApi } from './publish'
import { checkReady, installRouter, MAKE, OPTIONAL, type ReadyDeps, ROUTER } from './ready'
import { newestGood } from './refs'
import { type RoutingDeps, routeTools } from './routing'
import { registerTools } from './tools'
import { trialTools } from './trials'
import { boardUi } from './uiBoard'
import { ItemWork } from './work'

const ENGINE = 'engine'
const MODULE = 'pino_kernel.cli'
/**
 * How long each question of a check has. They are asked at once, and with the 4 s the app may take to end an engine
 * this is within the time it gives a check. The engine's own steps give up sooner (`PROBE_TIMEOUT_S` of its `cli.py`).
 */
const PROBE_MS = 15_000

/** What deactivating ends: the engines that are running, and every run of the engine's commands and of uv's sync. */
const clients = new Set<EngineClient>()
const running = new Set<Promise<unknown>>()
let leaving = new AbortController()

/**
 * For the tests of the app: a Node program that speaks as the engine does (`test/fake-engine.mjs`), run in its place.
 * It is heard under `MOLDA_TEST=1` alone.
 */
const standIn = (): string | undefined => (process.env.MOLDA_TEST === '1' ? process.env.MOLDA_PINO_KERNEL : undefined)

export function activate(host: MainHost): void {
  leaving = new AbortController()
  const left = leaving.signal
  const cwd = join(host.toolkit.dir, ENGINE)
  const stand = standIn()
  /**
   * What one command of the engine is run with. With nothing synced, nothing is ever downloaded by it: until the
   * environment is made, by the person's action, the app refuses, in words. `process.execPath` is the app's own
   * Electron, which runs as Node when told to.
   */
  const spec = (...args: string[]): EngineSpec =>
    stand
      ? { command: [process.execPath, stand, ...args], env: { ELECTRON_RUN_AS_NODE: '1' } }
      : host.engine.python({ project: ENGINE, module: MODULE, args, sync: false })
  /**
   * Where the engines run now, asked each time: the person may change it while pino runs. In a container an engine is
   * given the folders of the project open when it starts, which are every path pino hands it (the board's folder, the
   * build's, the storage, the export set's, the cache and a preview's), so none needs `reads` or `writes`. MOLDA ends
   * it when that project closes, and at a project's open one that sees no project.
   */
  const contained = (): boolean => host.engine.where?.() === 'container'
  /**
   * An engine that answers in order, started when first asked. A build that is cancelled ends the builder, so nothing
   * that must outlive a build is asked of it. In a container one that has gone is started again only when next asked,
   * so that it is given the project open then.
   */
  const serving = (): EngineClient => {
    const client = new EngineClient({ engine: host.engine, spec: () => spec('serve'), cwd, restartAtOnce: () => !contained() })
    clients.add(client)
    return client
  }
  const builder = serving()
  // The one that is asked the rest: what routing and the trials ask in order, and what changed between two builds.
  const asks = serving()
  /** What the kind's `forget` cancels: an item's builds, its route and its trials. */
  const work = new ItemWork()
  host.items.registerKind(
    boardKind({
      engine: builder,
      diff: boardDiff(asks),
      work,
      newest: (project, item) => newestGood(host.builds, project, item)?.out ?? null,
      folders: async (project) => ({ store: await host.storage.dir(project), cache: await host.cache.dir() })
    })
  )

  // The requirement of a board that the app can check.
  host.brief.registerCheck(fitsWithin)

  boardUi(host)

  // KiCad's symbols and footprints, searched before one is drawn by hand: asked of an engine of its own, which a late or
  // cancelled search may end without touching the ones that build and route.
  registerLibrary(host, serving())

  // What a toolkit that depends on pino reads of a board, and what the agent is told of the boards with each prompt.
  host.provide(pinoApi(host))
  host.session.contribute({ promptContext: (project) => boardsPrompt(host, project) })

  /** Why the environment could not be made the last time it was tried. */
  let failed: string | undefined

  const kept = <T>(work: Promise<T>): Promise<T> => {
    running.add(work)
    const done = (): void => void running.delete(work)
    work.then(done, done)
    return work
  }

  /** What one run of a command of the engine printed last. */
  const asked = async (...args: string[]): Promise<Record<string, unknown>> =>
    (await kept(runEngine(host.engine, spec(...args), { cwd, timeoutMs: PROBE_MS, signal: left }))).last

  // Routing and the trials, on two engines of their own: one runs routes, which a late ordered request would end with
  // it, and one is asked the rest.
  const routing: RoutingDeps = {
    host,
    routes: serving(),
    asks,
    work
  }
  const [routeStart, route, routingView] = routeTools(routing)
  host.tools.register(routeStart)
  host.tools.register(route)
  // The Routing panel asks of the build it shows.
  host.ui.handle('routing', (body, { project }) => {
    const { item, build } = (body ?? {}) as { item?: unknown; build?: unknown }
    if (typeof item !== 'string' || !Number.isInteger(build) || (build as number) < 1) {
      throw new Error('routing takes an item and the number of a build')
    }
    if (!project) throw new Error('No project is open.')
    return routingView(project, item, build as number)
  })
  const [routeNet, nudge, keep] = trialTools(routing)
  host.tools.register(routeNet)
  host.tools.register(nudge)
  host.tools.register(keep)
  // Parts and fab files are jobs too: they run beside a route, and no cancelled build ends them.
  registerTools(host, { engine: routing.routes })
  host.exports.register(fabExport(host, routing.routes))

  const ping = async (): Promise<{ kernel: string }> => {
    left.throwIfAborted()
    const client = new EngineClient({ engine: host.engine, spec: () => spec('serve'), cwd })
    clients.add(client)
    try {
      return await client.ping({ timeoutMs: PROBE_MS })
    } finally {
      await client.dispose()
      clients.delete(client)
    }
  }

  const deps = async (): Promise<ReadyDeps> => {
    const engine = {
      ping,
      version: async () => asked('version', '--cache', await host.cache.dir()),
      router: async () => asked('router', 'status', '--cache', await host.cache.dir()),
      failed
    }
    // The stand-in needs no uv and no environment.
    if (stand) return { ...engine, uv: { found: true, version: 'a stand-in' }, environment: { made: true, current: true } }
    // In a container Docker or Podman and the image are asked about, and the action that makes the environment gets
    // the image: `host.engine.sync` pulls it there.
    const container = await containerChecks(host, { imageAction: MAKE })
    if (container.length > 0) return { ...engine, container, uv: { found: false }, environment: { made: false, current: false } }
    return { ...engine, uv: await host.engine.uv(), environment: await host.engine.environment() }
  }

  host.readiness.register(async () => checkReady(await deps()), { optional: OPTIONAL })

  host.readiness.onAction(MAKE, async (say, signal) => {
    const ends = AbortSignal.any([signal, left])
    failed = undefined
    try {
      await kept(host.engine.sync({ project: ENGINE }, say, ends))
    } catch (e) {
      if (!ends.aborted) failed = e instanceof Error ? e.message : String(e)
      throw e
    }
  })

  host.readiness.onAction(ROUTER, async (say, signal) => {
    // The image's router is the one pino runs there, and the check offers no button for it: one pressed before the
    // person chose the container installs nothing into it.
    if (contained()) throw new Error("The router came with the engine's image, so there is nothing to install. To install it on this computer, run the engine on this computer.")
    return kept(
      installRouter(
        async (onLine, ends, timeoutMs) => {
          const command = spec('router', 'install', '--cache', await host.cache.dir(), '--events')
          return runEngine(host.engine, command, { cwd, timeoutMs, signal: ends, onLine })
        },
        say,
        AbortSignal.any([signal, left])
      )
    )
  })
}

export async function deactivate(): Promise<void> {
  leaving.abort()
  await Promise.all([...clients].map((client) => client.dispose()))
  await Promise.allSettled([...running])
  clients.clear()
}
