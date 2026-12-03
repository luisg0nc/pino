// The export `fab`, a board's files for JLCPCB: the engine's `release` job, which writes them into the folder the app
// made for the set, and refuses what is not ready to be made. The app runs it as the board's job, with its Cancel, keeps
// the set, and answers one made earlier from the same build by itself. The engine numbers no releases: one is called by
// its build's number, which no file's name has. What a release said of a build is written in pino's own storage, in
// `released/<item>/<build number>.said.json`, which `check` lists: a refused release has no set.
//
// Sets that an older pino wrote into a folder of its own in its storage are left as they are: nothing here reads,
// writes or removes them.

import { randomUUID } from 'node:crypto'
import { lstat, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ExportDef, ItemInfo, MainHost, ProjectRef } from '@molda/sdk'
import type { EngineClient } from './client'
import { type Finding, problemOf } from './kind'
import { findingLine } from './tools/findings'
import { routingOf } from './tools/model'
import type { Released } from './tools/read'
import { capped } from './tools/reply'

/** For the parts' stock asked again, KiCad's check of the routed board and its exports. */
const RELEASE_TIMEOUT_MS = 300_000
/** The most findings a set carries as problems, as a build's. */
const MOST_PROBLEMS = 200
/** More records than the app keeps of an item, so that all of them are asked for. */
const ALL_RECORDS = 1000
/** The folder of what releases said, in pino's storage. */
const SAID = 'released'

/** What the engine answers a `release` job with, as far as it is read here (pino.release/2). */
interface ReleaseResult {
  state: 'released' | 'refused' | 'failed' | 'cancelled' | 'busy'
  /** From pino's storage. */
  folder: string | null
  files: Array<{ path: string; bytes: number }>
  findings: Finding[]
  truncated: number
  headline: string
}

const saidName = (build: number): string => `${build}.said.json`

const isFinding = (value: unknown): value is Finding => {
  const finding = value as Finding | null
  return [finding?.source, finding?.code, finding?.severity, finding?.message].every((one) => typeof one === 'string')
}

/** Writes what a release said into `folder`, whole or not at all. */
async function keepSaid(folder: string, build: number, findings: Finding[]): Promise<void> {
  const path = join(folder, saidName(build))
  const made = `${path}.${randomUUID()}.new`
  try {
    await writeFile(made, `${JSON.stringify({ findings })}\n`, { flag: 'wx' })
    await rename(made, path)
  } finally {
    await rm(made, { force: true })
  }
}

/** What the last release of a build said, read from its file; nothing without one that can be read. */
async function readSaid(path: string): Promise<Finding[]> {
  try {
    if (!(await lstat(path)).isFile()) return []
    const { findings } = JSON.parse(await readFile(path, 'utf8')) as { findings?: unknown }
    return Array.isArray(findings) ? findings.filter(isFinding) : []
  } catch {
    return []
  }
}

/** What a release said of a build, for `check`. */
export const releasedOf =
  (host: MainHost): Released =>
  async (project, item, build) =>
    readSaid(join(await host.storage.dir(project), SAID, item, saidName(build)))

const refusal = (words: string): Error => new Error(`Release refused: ${words}`)

/** Throws, in words, unless this build may be released: it is a good one of what board.py and its files now say. */
async function mayRelease(host: MainHost, project: ProjectRef, item: ItemInfo, number: number): Promise<void> {
  const records = host.builds.latest(project, item.id, ALL_RECORDS)
  const newest = records[0]
  if (newest && newest.number !== number && newest.status === 'failed') throw refusal("board.py's build failed: fix it first")
  const record = records.find((one) => one.number === number && one.status === 'ok')
  if (!record) throw refusal(`${item.id} has no good build #${number}`)
  if (!(await host.builds.current(project, item.id, record))) throw refusal('board.py or a file it reads changed since the last build: build again')
}

/**
 * What the page is told of a build: `fab` is the one export of a board, and it is suggested only where the record says
 * the board is routed with nothing left open and no error, so that nothing is offered that a release would refuse for
 * that. The release still has its own checks, of the parts' stock too.
 */
function advise(host: MainHost, project: ProjectRef, item: ItemInfo, number: number): Awaited<ReturnType<NonNullable<ExportDef['advice']>>> {
  const record = host.builds.latest(project, item.id, ALL_RECORDS).find((one) => one.number === number && one.status === 'ok')
  const routing = record && routingOf(record)
  if (!record || record.counts.error > 0 || routing?.state !== 'current' || routing.complete !== true) return null
  if (routing.unrouted || routing.drc_errors || routing.copper_errors) return null
  return { line: 'Routed with no errors: the files JLCPCB takes, and a README of what to upload.', suggest: { options: {}, pieces: 'all' } }
}

/** `engine` runs the release: not the builder's, as a cancelled build ends that one, and its jobs with it. */
export function fabExport(host: MainHost, engine: Pick<EngineClient, 'job'>): ExportDef<Record<never, never>> {
  return {
    id: 'fab',
    kind: 'board',
    name: 'Fab files for JLCPCB',
    line: 'Gerbers and drill files, BOM, CPL and a README of what to upload, of a routed board. It orders nothing.',
    options: {},
    advice: async (item, { project, build }) => advise(host, project, item, build.number),
    make: async (item, _options, { project, build, out, signal, say }) => {
      await mayRelease(host, project, item, build.number)
      const store = await host.storage.dir(project)
      const body = { project: item.dir, out: build.out, store, cache: await host.cache.dir(), dest: out, options: { network: true, version: String(build.number) } }
      const result = await engine.job<ReleaseResult>('release', body, {
        signal,
        timeoutMs: RELEASE_TIMEOUT_MS,
        onEvent: (event) => void (typeof event.step === 'string' && say(`step ${event.step}`))
      })
      // A release that was made stays made when what it said cannot be written.
      await host.storage
        .dir(project, SAID, item.id)
        .then((folder) => keepSaid(folder, build.number, result.findings))
        .catch((e) => host.log(`what the release of ${item.id} #${build.number} said was not kept: ${String(e)}`))
      if (result.state !== 'released' || result.folder === null) {
        const findings = capped(
          result.findings.map((f) => findingLine(item.id, f)),
          (left) => `and ${left} more`
        )
        const left = result.truncated ? [`The engine left out ${result.truncated} more findings.`] : []
        throw new Error([result.headline, ...findings, ...left].join('\n'))
      }
      const from = `${result.folder}/`
      return {
        verdict: result.headline,
        // The engine names its files from pino's storage, and the app from the set's folder.
        files: result.files.map(({ path }) => (path.startsWith(from) ? path.slice(from.length) : path)),
        problems: result.findings.slice(0, MOST_PROBLEMS).map((finding) => problemOf(item.id, finding))
      }
    }
  }
}
