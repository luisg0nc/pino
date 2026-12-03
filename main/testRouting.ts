// For the tests of routing and the trials: the stand-in engine on real clients, and the part of a host they use. Its
// `jobs.run` keeps the app's rules as far as a toolkit can tell: one job for an item, refused in the app's words, a
// signal that aborts when the person cancels, and the lines the job says. MOLDA's own tests hold it to the rest.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { BuildRecord, ItemInfo, JobEnd, MainHost, ProjectRef, ToolDef, ToolReply } from '@molda/sdk'
import { z } from 'zod'
import { EngineClient } from './client'
import type { RoutingDeps } from './routing'
import { testEngine } from './testEngine'
import { ItemWork } from './work'

const FAKE = fileURLToPath(new URL('../test/fake-engine.mjs', import.meta.url))

export interface Job {
  item: string
  label: string
  lines: string[]
  end?: JobEnd
  /** The person's Cancel in the status line. */
  cancel(): void
  done: Promise<JobEnd>
}

export function routingSetUp(root: string, env: Record<string, string> = {}) {
  const folder = mkdtempSync(join(root, 'project-'))
  const log = join(folder, 'engine.log')
  const store = join(folder, '.molda', 'pino')
  const cache = join(folder, 'cache')
  const project: ProjectRef = { id: 'p', dir: folder, name: 'lamp' }
  const engineEnv = { FAKE_PINO_LOG: log, ...env }
  const clients: EngineClient[] = []
  const client = (): EngineClient => {
    const one = new EngineClient({ engine: testEngine, spec: () => ({ command: [process.execPath, FAKE, 'serve'], env: engineEnv }), cwd: folder })
    clients.push(one)
    return one
  }
  const items: ItemInfo[] = []
  const records = new Map<string, BuildRecord[]>()
  const requested: string[] = []
  const coming = new Set<string>()
  const jobs: Job[] = []
  /** What the toolkit sent its UI. */
  const sent: Array<{ event: string; body: unknown }> = []

  const run: MainHost['jobs']['run'] = async (_project, { item, label }, fn) => {
    const running = jobs.find((job) => job.item === item && !job.end)
    if (running) throw new Error(`${item} is already running ${running.label}.`)
    const stop = new AbortController()
    let done!: (end: JobEnd) => void
    const job: Job = { item, label, lines: [], cancel: () => stop.abort(), done: new Promise((resolve) => (done = resolve)) }
    jobs.push(job)
    const ended = fn((line) => job.lines.push(line), stop.signal).then((end) => {
      job.end = end
      done(end)
      return end
    })
    ended.catch(() => {})
    return { done: ended }
  }

  const host = {
    toolkit: { id: 'pino' },
    items: { list: () => items },
    builds: {
      latest: (_: ProjectRef, id: string, most = 1) => (records.get(id) ?? []).slice(0, most),
      out: (_: ProjectRef, id: string, number: number) => {
        const out = join(store, 'builds', id, String(number))
        return existsSync(out) ? out : null
      },
      state: (_: ProjectRef, id: string) => ({ item: id, status: coming.has(id) ? 'building' : 'ok', number: null, stale: false }),
      request: (_: ProjectRef, id: string) => void requested.push(id)
    },
    jobs: { run, state: () => null },
    ui: { send: (event: string, body: unknown) => void sent.push({ event, body }) },
    storage: { dir: async () => store },
    cache: { dir: async () => cache }
  } as unknown as RoutingDeps['host']

  const work = new ItemWork()
  const deps: RoutingDeps = {
    host,
    routes: client(),
    asks: client(),
    work
  }

  const addItem = (id: string, toolkit = 'pino', kind = 'board'): ItemInfo => {
    const item = { id, toolkit, kind, dir: join(folder, id) }
    mkdirSync(item.dir, { recursive: true })
    items.push(item)
    return item
  }

  /** One more build of the item, made by the stand-in from this board.py; a failed one leaves a failed record. */
  const build = async (id = 'ctl', board = ''): Promise<{ number: number; out: string }> => {
    const item = items.find((one) => one.id === id) ?? addItem(id)
    writeFileSync(join(item.dir, 'board.py'), board)
    const mine = records.get(id) ?? []
    const number = (mine[0]?.number ?? 0) + 1
    const out = join(store, 'builds', id, String(number))
    mkdirSync(out, { recursive: true })
    const builder = client()
    const { result } = await builder.request<{ result: { verdict: string; headline: string } }>('build', { project: item.dir, out, store, cache, number })
    await builder.dispose()
    const record = { item: id, number, status: result.verdict === 'failed' ? 'failed' : 'ok', verdict: result.headline, kept: true } as BuildRecord
    records.set(id, [record, ...mine])
    return { number, out }
  }

  /** What the engine was asked, one for each request line. */
  const asked = (): Array<Record<string, unknown> & { op: string }> =>
    existsSync(log)
      ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown> & { op: string }).filter((line) => line.op !== undefined)
      : []

  return {
    project,
    deps,
    work,
    store,
    cache,
    log,
    jobs,
    sent,
    requested,
    coming,
    records,
    addItem,
    build,
    asked,
    dispose: () => Promise.all(clients.map((one) => one.dispose()))
  }
}

/** A tool's text and whether it refused, called as the app calls it: with arguments its shape accepts. */
export async function callTool(
  tool: ToolDef<any>,
  project: ProjectRef,
  args: Record<string, unknown>,
  signal: AbortSignal = new AbortController().signal
): Promise<ToolReply> {
  return tool.run(z.strictObject(tool.input as z.ZodRawShape).parse(args) as never, { project, signal })
}
