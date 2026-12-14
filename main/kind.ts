// The kind `board`: `board.py` in the item's folder, and what it reads, built by the engine through KiCad into the
// folder the app gives the build. Everything the engine writes of a build stays there (engine/README.md, "The build
// folder"). What is answered is the build as the person and the agent read it: pino's headline, its findings as
// problems with their places, what the scene draws of it, and in `data` what the tools need of what `result.json` does
// not hold: routing and the parts check are added to the answer the engine gives, not to the file.

import { dirname, join, resolve } from 'node:path'
import type { BuildAnswer, BuildContext, BuildProblem, ItemInfo, KindDef, ProjectRef } from '@molda/sdk'
import { BUILD_TIMEOUT_MS, type EngineClient, EngineError } from './client'
import { boardFeatures } from './features'
import { boardNeeds } from './needs'
import { BOARD, describeRest, DESIGNATOR, itemRef, lasts, netRef, readCircuit } from './refs'
import { boardScene } from './scene'
import { ItemWork } from './work'

/** The engine's own digest of a board counts these (`sources_digest`, engine/src/pino_kernel/build.py). */
const SOURCES = ['**/*.py', '**/*.json']
const MAIN = 'board.py'
/** The most findings the engine answers, and so the most problems. */
const MOST_PROBLEMS = 200
/** What of the parts check and of the routing state a record keeps: it may hold 64 KB in all. */
const MOST_PARTS_KEPT = 20
const MOST_NAMES_KEPT = 20

export interface Finding {
  source: string
  code: string
  severity: 'error' | 'warning' | 'info'
  message: string
  at?: { space: 'board' | 'sheet' | 'source'; x?: number; y?: number; layer?: string; file?: string; line?: number }
  refs?: string[]
  pins?: string[]
  nets?: string[]
}

/** What the engine answers a build with, as far as it is read here (engine/schema/build-result-1.schema.json). */
interface Result {
  verdict: 'ok' | 'errors' | 'failed'
  headline: string
  counts: Record<string, number>
  findings: Finding[]
  truncated: number
  /** kicad-cli's version; null when the build ran without it. */
  kicad_cli?: string | null
  routing: (Record<string, unknown> & { stale_because?: string[] }) | null
  /** board.py has no board in it yet: the build is ok, and made nothing. */
  empty?: boolean
}

/** What a build's record keeps of it beside its problems. */
export interface BoardData {
  /** The build is of a board.py with no board in it yet (`holdsNoBoard`). */
  empty?: true
  counts: Result['counts']
  /** How many findings were left out of the problems. */
  truncated: number
  routing: Result['routing']
  /** The first findings of the parts check, which `result.json` does not hold: stock changes by the day. */
  parts: Array<Pick<Finding, 'code' | 'severity' | 'message' | 'refs'>>
}

export interface BoardDeps {
  /** The engine that builds. An ordered request that is cancelled ends it, so nothing that must go on is on it. */
  engine: Pick<EngineClient, 'request'>
  /** The folder of the item's newest good build; null without one. */
  newest(project: ProjectRef, item: string): string | null
  /** The project's pino storage, which the boards of a project share, and this computer's cache. */
  folders(project: ProjectRef): Promise<{ store: string; cache: string }>
  /** What changed between two builds (`diff.ts`); without it the app has no words for that. */
  diff?: KindDef['diff']
  /** What `forget` cancels, when routing and the trials run work of an item too. */
  work?: ItemWork
}

const isResult = (value: unknown): value is Result => {
  const result = value as Result | null | undefined
  return (
    typeof result?.headline === 'string' &&
    (result.verdict === 'ok' || result.verdict === 'errors' || result.verdict === 'failed') &&
    Array.isArray(result.findings) &&
    typeof result.counts === 'object'
  )
}

/** The ref of a finding that names one designator, or one net and no part. */
function refOf(item: string, { refs = [], nets = [] }: Finding): string | undefined {
  if (refs.length === 1) return DESIGNATOR.test(refs[0]) ? itemRef(item, refs[0]) : undefined
  return refs.length === 0 && nets.length === 1 && nets[0] ? itemRef(item, netRef(nets[0])) : undefined
}

/** Where a finding stands in one of the item's views: on the board, in board mm, or on the sheet, in sheet mm. */
function placeOf(item: string, { at }: Finding): BuildProblem['at'] {
  if (!at || at.space === 'source' || !Number.isFinite(at.x) || !Number.isFinite(at.y)) return undefined
  const data = { x: at.x, y: at.y, ...(typeof at.layer === 'string' ? { layer: at.layer } : {}) }
  return { view: `${item}/${at.space === 'board' ? 'board' : 'schematic'}`, data }
}

/** A finding of a build or of a route as a problem of the item, with its place. */
export function problemOf(item: string, finding: Finding): BuildProblem {
  const { source, code, severity, message, at } = finding
  const where = at?.space === 'source' && at.line !== undefined ? `${at.file ?? MAIN} line ${at.line}: ` : ''
  const ref = refOf(item, finding)
  const place = placeOf(item, finding)
  return {
    message: `${where}${message}`,
    severity,
    code: `${source}/${code}`,
    ...(ref === undefined ? {} : { ref }),
    ...(place === undefined ? {} : { at: place })
  }
}

/** The folder of the route whose copper the build has, which the engine names from the project's storage. */
function routeFolder(store: string, item: string, routing: Result['routing']): string | undefined {
  if (routing?.state !== 'current' || typeof routing.route !== 'string') return undefined
  const folder = resolve(store, routing.route)
  return dirname(folder) === join(store, 'routes', item) ? folder : undefined
}

function dataOf(result: Result, left: number): BoardData {
  const { counts, routing } = result
  return {
    counts,
    truncated: result.truncated + left,
    routing: routing && { ...routing, stale_because: (routing.stale_because ?? []).slice(0, MOST_NAMES_KEPT) },
    parts: result.findings
      .filter((finding) => finding.source === 'parts')
      .slice(0, MOST_PARTS_KEPT)
      .map(({ code, severity, message, refs }) => ({ code, severity, message, ...(refs ? { refs: refs.slice(0, MOST_NAMES_KEPT) } : {}) }))
  }
}

const GLB_FAILED = 'kicad-cli glb failed: '

/** The error of a build that KiCad was there for and that has nothing to draw, with why. */
function noModel(result: Result): BuildProblem {
  const said = result.findings.find((finding) => finding.code === 'kicad_cli_failed' && finding.message.startsWith(GLB_FAILED))
  const why = said ? said.message.slice(GLB_FAILED.length) : 'kicad-cli wrote no board.glb'
  return { message: `The 3D model was not made: ${why}`, severity: 'error', code: 'kernel/model_missing' }
}

const failed = (words: string): BuildAnswer => ({ ok: false, verdict: words, problems: [{ message: words }] })
const CANCELLED: BuildAnswer = { ok: false, verdict: 'The build was cancelled' }

async function build(deps: BoardDeps, item: ItemInfo, signal: AbortSignal, { project, number, out, sources, skipped }: BuildContext): Promise<BuildAnswer> {
  // What the app did not read for this build is not built: the history would not hold what the engine ran.
  if (!Object.hasOwn(sources, MAIN)) {
    const why = skipped.find((one) => !one.shared && one.path === MAIN)?.why
    return failed(`${MAIN} is not a source of this build${why === undefined ? '' : `: ${why}`}`)
  }
  const folders = await deps.folders(project)
  let result: unknown
  try {
    const body = { project: item.dir, out, ...folders, number }
    result = (await deps.engine.request<{ result?: unknown }>('build', body, { signal, timeoutMs: BUILD_TIMEOUT_MS })).result
  } catch (e) {
    if (signal.aborted) return CANCELLED
    if (e instanceof EngineError) return failed(e.message)
    throw e
  }
  if (signal.aborted) return CANCELLED
  if (!isResult(result)) return failed("pino's engine gave no build result")
  // Nothing was made, so there is no model to look for and none to miss.
  if (result.empty) return { ok: true, verdict: result.headline, problems: [], data: { ...dataOf(result, 0), empty: true } }
  const scene = result.verdict === 'failed' ? undefined : await boardScene(out, routeFolder(folders.store, item.id, result.routing))
  if (signal.aborted) return CANCELLED
  // The app takes what it drew of the board away for one that is made and has no scene: this says why. It is first, so
  // that it is among the problems the app keeps.
  const unmade = !scene && result.verdict !== 'failed' && typeof result.kicad_cli === 'string' ? [noModel(result)] : []
  const said = result.findings.slice(0, MOST_PROBLEMS - unmade.length)
  const problems = [...unmade, ...said.map((finding) => problemOf(item.id, finding))]
  return {
    // A board with errors is made, and the app shows how many; only one that could not be made is not.
    ok: result.verdict !== 'failed',
    verdict: result.headline,
    problems,
    ...(scene ? { scene } : {}),
    data: dataOf(result, result.findings.length - said.length)
  }
}

/** What a new board's board.py holds: comments that say what goes there, and a board with nothing on it. */
const emptyBoard = (id: string): string => `# This board's circuit. Nothing is built from it yet.
#
# Write it here: the parts, each in a block, their nets, where things stand, and the outline, as
# outline=(width, height) in mm in the Board below. The pino-board skill has a worked example in
# example.py.
from pino import Board

b = Board(${JSON.stringify(id)}, layers=2)
`

export function boardKind(deps: BoardDeps): KindDef {
  const work = deps.work ?? new ItemWork()
  return {
    kind: 'board',
    name: 'Board',
    sources: SOURCES,
    atOnce: 1,
    create: async (item) => ({ [MAIN]: emptyBoard(item.id) }),
    build: (item, context) => work.run(item.dir, context.signal, (signal) => build(deps, item, signal, context)),
    forget: (item) => work.cancel(item.dir),
    describe: async (ref, item, { project }) => {
      const out = deps.newest(project, item.id)
      const circuit = out === null ? null : await readCircuit(out)
      // The item alone is its board.
      return circuit && describeRest(item.id, circuit, ref === item.id ? BOARD : ref.slice(item.id.length + 1))
    },
    lasting: lasts,
    features: (ref, item, { build: handed }) => boardFeatures(item.id, ref, handed.out),
    needs: (item, { build: handed, signal }) => boardNeeds(item.id, handed.out, signal),
    ...(deps.diff ? { diff: deps.diff } : {})
  }
}
