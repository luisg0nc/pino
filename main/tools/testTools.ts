// For the tests of the tools: a project whose boards are built by the `board` kind on the fake engine, and what the
// tools ask of the app, as far as they ask it. A record is made of a build's answer as the app makes one.

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BuildRecord, BuildState, ExportDef, ItemInfo, JobEnd, MainHost, ProjectRef, ToolDef, ToolReply } from '@molda/sdk'
import { z } from 'zod'
import { EngineClient } from '../client'
import { fabExport } from '../exports'
import { boardKind } from '../kind'
import { testEngine } from '../testEngine'
import { registerTools } from './index'

const FAKE = fileURLToPath(new URL('../../test/fake-engine.mjs', import.meta.url))

export interface BoardSetup {
  host: MainHost
  project: ProjectRef
  client: EngineClient
  tools: Map<string, ToolDef>
  /** Where the app keeps pino's files of the project, and of this computer. */
  store: string
  cache: string
  /** Every request of the engine's, as the fake logged it. */
  log: string
  /** A pino board, or another toolkit's item, in the project. */
  item(id: string, toolkit?: string, kind?: string): ItemInfo
  /** The jobs the tools asked the app to run. */
  jobs: Array<{ item: string; label: string; lines: string[]; cancel(): void; done: Promise<JobEnd> }>
  /** Set it, and the app runs no job and says this. */
  busy?: string
  /** Saves board.py and builds the item, as a save does. */
  build(id: string, board?: string): Promise<BuildRecord>
  /** The engine's route job on the item's newest build, as routing runs it. */
  route(id: string): Promise<void>
  /** What `host.builds.current` and `.state` answer next. */
  is: { current: boolean; status?: BuildState['status']; job?: ReturnType<MainHost['jobs']['state']> }
  /** The folder of a build is gone, as when the app prunes it. */
  prune(id: string, number: number): void
  /** Calls a tool with arguments held to its shape, as the app does. */
  call(name: string, input?: Record<string, unknown>, signal?: AbortSignal): Promise<ToolReply>
  say(name: string, input?: Record<string, unknown>): Promise<string>
  /**
   * Runs the export `fab` as the app runs it, into a new empty folder it made for a set, from the newest good build
   * unless a number is said.
   */
  fab(
    id: string,
    opts?: { number?: number; signal?: AbortSignal; say?(line: string): void }
  ): Promise<{ answer: Awaited<ReturnType<ExportDef['make']>>; out: string; said: string[] }>
  /** What the export `fab` advises of a build, as the app asks it. */
  advise(id: string, number: number): ReturnType<NonNullable<ExportDef['advice']>>
}

export function setUpTools(root: string, env: Record<string, string> = {}): BoardSetup {
  const dir = mkdtempSync(join(root, 'project-'))
  const project: ProjectRef = { id: 'p', dir, name: 'lamp' }
  const log = join(dir, 'engine.log')
  const store = join(dir, '.molda', 'pino')
  const cache = join(dir, 'cache')
  const client = new EngineClient({
    engine: testEngine,
    spec: () => ({ command: [process.execPath, FAKE, 'serve'], env: { FAKE_PINO_LOG: log, ...env } }),
    cwd: dir
  })
  const kind = boardKind({ engine: client, newest: () => null, folders: async () => ({ store, cache }) })
  const items: ItemInfo[] = []
  const records = new Map<string, BuildRecord[]>()
  const outs = new Map<string, string>()
  const tools = new Map<string, ToolDef>()
  const is: BoardSetup['is'] = { current: true }
  const jobs: BoardSetup['jobs'] = []
  const run: MainHost['jobs']['run'] = async (_project, { item, label }, fn) => {
    if (setup.busy !== undefined) throw new Error(setup.busy)
    const stop = new AbortController()
    const lines: string[] = []
    const done = (async () => fn((line) => lines.push(line), stop.signal))()
    done.catch(() => {})
    jobs.push({ item, label, lines, cancel: () => stop.abort(), done })
    return { done }
  }

  const folder = async (base: string, inside: string[]): Promise<string> => {
    const made = join(base, ...inside)
    mkdirSync(made, { recursive: true })
    return made
  }
  const host = {
    toolkit: { id: 'pino', dir: dirname(dirname(FAKE)), version: '0.1.0' },
    items: {
      list: () => items,
      get: (_: ProjectRef, id: string) => items.find((one) => one.id === id) ?? null
    },
    builds: {
      latest: (_: ProjectRef, id: string, most = 1) => (records.get(id) ?? []).slice(0, most),
      out: (_: ProjectRef, id: string, number: number) => outs.get(`${id}/${number}`) ?? null,
      current: async () => is.current,
      state: (_: ProjectRef, id: string): BuildState => {
        const newest = records.get(id)?.[0]
        return { item: id, status: is.status ?? newest?.status ?? 'idle', number: newest?.number ?? null, stale: false }
      }
    },
    storage: { dir: (_: ProjectRef, ...inside: string[]) => folder(store, inside) },
    cache: { dir: (...inside: string[]) => folder(cache, inside) },
    jobs: { state: () => is.job ?? null, run },
    log: () => {},
    tools: { register: (tool: ToolDef) => void tools.set(tool.name, tool) }
  } as unknown as MainHost

  registerTools(host, { engine: client })

  const item: BoardSetup['item'] = (id, toolkit = 'pino', kindName = 'board') => {
    const made = { id, toolkit, kind: kindName, dir: join(dir, id) }
    mkdirSync(made.dir, { recursive: true })
    items.push(made)
    return made
  }
  const itemOf = (id: string): ItemInfo => items.find((one) => one.id === id) ?? item(id)

  const build: BoardSetup['build'] = async (id, board = '') => {
    const one = itemOf(id)
    writeFileSync(join(one.dir, 'board.py'), board)
    const number = (records.get(id)?.[0]?.number ?? 0) + 1
    const out = join(store, 'builds', id, String(number))
    mkdirSync(out, { recursive: true })
    const answer = await kind.build!(one, {
      project,
      number,
      signal: new AbortController().signal,
      out,
      sources: { 'board.py': 'a'.repeat(64) },
      shared: {},
      skipped: [],
      reads: {},
      progress: () => {}
    })
    const problems = answer.problems ?? []
    const count = (severity: string): number => problems.filter((p) => (p.severity ?? 'error') === severity).length
    const record: BuildRecord = {
      item: id,
      number,
      status: answer.ok ? 'ok' : 'failed',
      startedAt: '2026-11-28T10:00:00.000Z',
      endedAt: '2026-11-28T10:00:05.000Z',
      verdict: answer.verdict,
      problems: problems.slice(0, 100),
      sources: {},
      data: answer.data,
      kept: true,
      counts: { error: count('error'), warning: count('warning'), info: count('info') }
    }
    records.set(id, [record, ...(records.get(id) ?? [])])
    outs.set(`${id}/${number}`, out)
    return record
  }

  const route: BoardSetup['route'] = async (id) => {
    const out = outs.get(`${id}/${records.get(id)![0].number}`)!
    await client.job('route', { project: itemOf(id).dir, out, store, cache })
  }

  const call: BoardSetup['call'] = async (name, input = {}, signal = new AbortController().signal) => {
    const tool = tools.get(name)
    if (!tool) throw new Error(`no tool ${name}`)
    return tool.run(z.strictObject(tool.input).parse(input) as never, { project, signal })
  }

  const exported = fabExport(host, client)
  let sets = 0
  const fab: BoardSetup['fab'] = async (id, opts = {}) => {
    const good = (records.get(id) ?? []).find((one) => one.status === 'ok')
    const number = opts.number ?? good!.number
    const out = join(store, 'exports', id, String(number), `fab-${++sets}`)
    mkdirSync(out, { recursive: true })
    const said: string[] = []
    const say = (line: string): void => void (said.push(line), opts.say?.(line))
    const signal = opts.signal ?? new AbortController().signal
    const build = { number, out: outs.get(`${id}/${number}`) ?? join(store, 'builds', id, String(number)) }
    const answer = await exported.make(itemOf(id), {}, { project, build, out, signal, say, pieces: [] })
    return { answer, out, said }
  }

  const advise: BoardSetup['advise'] = (id, number) => {
    const build = { number, out: outs.get(`${id}/${number}`) ?? join(store, 'builds', id, String(number)) }
    return exported.advice!(itemOf(id), { project, build, signal: new AbortController().signal })
  }

  const setup: BoardSetup = {
    advise,
    fab,
    jobs,
    host,
    project,
    client,
    tools,
    store,
    cache,
    log,
    item,
    build,
    route,
    is,
    prune: (id, number) => void outs.delete(`${id}/${number}`),
    call,
    say: async (name, input) => (await call(name, input)).text
  }
  return setup
}

/** One more finding of the next build, as the fake engine reads it from board.py. */
export const finding = (value: Record<string, unknown>): string =>
  `# fake: finding ${JSON.stringify({ source: 'drc', code: 'clearance', severity: 'warning', message: 'too close', ...value })}\n`
