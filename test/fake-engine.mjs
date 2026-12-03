// Stands in for pino's engine in tests: `pino-kernel serve` over JSON lines (protocol 4, engine/README.md), drawing
// every build from the fixture in fixtures/reference-build/ (what the real engine wrote for the reference board). As
// the engine, it writes only into the folders a request names: a build into `out`, routes and trials into `store`, the
// router into `cache`. It also answers `version` and `router status|install --cache DIR`. It comes from pino's
// app/test/fake-kernel.mjs.
//
//   ping, build, route_status, keep, nudge without routing, fab_profiles, release_status, diff, library_search,
//   library_describe, library_preview, shutdown
//                       answered in the order they came
//   route, route_net, nudge with route, parts, release
//                       jobs: {id, event} lines, then {id, ok, result}. `cancel` is answered at once.
//
// What a board.py says for one build, so that a test of the app can set it by saving the file:
//   # fake: fail              the build fails: board.py, "invalid syntax", line 12
//   # fake: move <ref> <dx> <dy>   that footprint stands dx, dy board millimetres (y up) from where the fixture has it
//   # fake: remove <ref>      the build has no such part: not in the board files, circuit.json, sheet.json or
//                             placement.json. KiCad's drawing, schematic.svg, still shows it. One line for each part
//   # fake: no-findings       the build's findings are those of the `finding` and `flood` lines alone
//   # fake: finding <json>    one more finding, as the engine writes one; one of severity `error` makes the verdict `errors`
//   # fake: flood <n>         n more findings, each a warning. The fake caps none: the real engine stops at 200
//   # fake: no-glb [why]      KiCad is there and no board.glb is made; with `why`, its glb export failed with those words
//   # fake: no-kicad          built with no kicad-cli: no board.glb, `kicad_cli` null and the engine's warning
// A board.py of comments, the import and a `Board(<name>, layers=<n>)` alone is no board yet, as a new one is: its
// build is ok, says `empty`, and writes result.json alone.
//
// Switches:
//   FAKE_PINO_LOG=<file>      every request line, and each run's arguments as {"argv": [...]}, is added to the file
//   FAKE_PINO_DELAY_MS=<ms>   how long a build takes
//   FAKE_PINO_HANG=<op>       that op is never answered; of `version`, `router` and `install`, the run never ends
//   FAKE_PINO_DIE=start|<op>  exits 1 with a line on stderr, at start or when that op is read; with `net`, in the middle
//                             of a route, after its first `net` event
//   FAKE_PINO_DIE_ONCE=<file> with FAKE_PINO_DIE: only while the file is not there, which dying makes
//   FAKE_PINO_ROUTE_MS=<ms>   between two `net` events of a route
//   FAKE_PINO_RELEASE_MS=<ms> between two steps of a release
//   FAKE_PINO_JOB_START_MS=<ms>   before a job is started, in which no cancel finds it
//   FAKE_PINO_ROUTER=missing|broken   the router is not installed (until `router install` ran), or does not start
//   FAKE_PINO_INSTALL=fail    `router install` fails
//   FAKE_PINO_NO_KICAD=cli|libraries  `version` answers that kicad-cli, or the libraries, are not there; with
//                             `libraries`, the library ops refuse in the engine's words for it

import { createHash } from 'node:crypto'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE = resolve(HERE, 'fixtures', 'reference-build')
const FILES = ['board.kicad_pcb', 'filled/board.kicad_pcb', 'schematic.svg', 'sheet.json', 'circuit.json', 'placement.json', 'drc.json', 'board.glb']
const VERSION = '0.3.0-fake'
const ROUTER = { router: 'KiCadRoutingTools', version: '0.17.7', commit: 'bc48cce8ac603d5300b24eebddd993098a20d0e4' }
const env = process.env
const argv = process.argv.slice(2)

const fixture = (name) => readFileSync(join(FIXTURE, name), 'utf8')
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const log = (text) => env.FAKE_PINO_LOG && appendFileSync(env.FAKE_PINO_LOG, `${text}\n`)
const never = () => new Promise(() => setInterval(() => {}, 60_000))

function die(when) {
  if (env.FAKE_PINO_DIE !== when) return
  if (env.FAKE_PINO_DIE_ONCE) {
    if (existsSync(env.FAKE_PINO_DIE_ONCE)) return
    writeFileSync(env.FAKE_PINO_DIE_ONCE, '')
  }
  process.stderr.write(`fake engine died at ${when}\n`)
  process.exit(1)
}

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(`${path}.tmp`, text)
  renameSync(`${path}.tmp`, path)
}

function readJson(path, otherwise) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return otherwise
  }
}

/** What the stand-in remembers of a board between runs of it, in the project's storage. */
const memoryPath = ({ project, store }) => join(store, 'fake-engine', `${basename(project)}.json`)
const memoryOf = (folders) => readJson(memoryPath(folders), { route: null, routes: 0, trials: 0 })
const remember = (folders, memory) => write(memoryPath(folders), JSON.stringify(memory))

function foldersOf(req, names = ['project', 'out', 'store', 'cache']) {
  for (const name of names) {
    if (typeof req[name] !== 'string' || !isAbsolute(req[name])) throw new Error(`${req.op} needs ${name}, a folder's absolute path`)
  }
  if (names.includes('project') && !existsSync(req.project)) throw new Error(`no project folder at ${req.project}`)
  return req
}

const said = (project) => {
  try {
    return readFileSync(join(project, 'board.py'), 'utf8')
  } catch {
    return ''
  }
}

function moveIn(text) {
  const m = /^# fake: move (\S+) (-?[\d.]+) (-?[\d.]+)$/m.exec(text)
  return m ? { ref: m[1], dx: Number(m[2]), dy: Number(m[3]) } : null
}

const round = (v) => Math.round(v * 1e6) / 1e6

/** The board with the footprint of the given reference moved; the file's y is down. */
function movedBoard(board, move) {
  return board
    .split(/\n(?=\t\(footprint )/)
    .map((block) => {
      if (!block.includes(`(property "Reference" "${move.ref}"`)) return block
      return block.replace(/(\n\t\t\(at )(-?[\d.]+) (-?[\d.]+)/, (_, head, x, y) => `${head}${round(Number(x) + move.dx)} ${round(Number(y) - move.dy)}`)
    })
    .join('\n')
}

function movedPlacement(move) {
  const placement = JSON.parse(fixture('placement.json'))
  const pose = move ? placement.poses[move.ref] : undefined
  if (pose) {
    pose.x = round(pose.x + move.dx)
    pose.y = round(pose.y + move.dy)
  }
  return placement
}

const removedIn = (text) => new Set([...text.matchAll(/^# fake: remove (\S+)$/gm)].map((m) => m[1]))

/** A file of the fixture as a build has it, with what the board.py moves and leaves out. */
function drawnFile(name, move, removed) {
  if (!move && !removed.size) return readFileSync(join(FIXTURE, name))
  if (name.endsWith('.kicad_pcb')) {
    // A footprint is a list of the board's own level, which closes on a line of one tab.
    const board = fixture(name).replace(/\n\t\(footprint [\s\S]*?\n\t\)(?=\n)/g, (block) =>
      [...removed].some((ref) => block.includes(`(property "Reference" "${ref}"`)) ? '' : block
    )
    return move ? movedBoard(board, move) : board
  }
  if (name === 'placement.json') {
    const placement = movedPlacement(move)
    for (const ref of removed) delete placement.poses[ref]
    return JSON.stringify(placement, null, 1)
  }
  if (removed.size && (name === 'circuit.json' || name === 'sheet.json')) {
    const data = JSON.parse(fixture(name))
    if (name === 'sheet.json') data.symbols = data.symbols.filter((s) => !removed.has(s.ref))
    else {
      data.parts = data.parts.filter((p) => !removed.has(p.ref))
      for (const net of data.nets) net.pins = net.pins.filter(([ref]) => !removed.has(ref))
    }
    return JSON.stringify(data, null, 1)
  }
  return readFileSync(join(FIXTURE, name))
}

function addFinding(result, finding) {
  result.counts[`${finding.severity}s`] += 1
  result.findings = [...result.findings, finding]
  result.verdict = result.counts.errors ? 'errors' : 'ok'
}

/** The findings a board.py asks for, put on the result with the counts and verdict that go with them. */
function withFindings(result, text) {
  if (/^# fake: no-findings$/m.test(text)) {
    result.findings = []
    Object.assign(result.counts, { errors: 0, warnings: 0, infos: 0 })
  }
  const more = [...text.matchAll(/^# fake: finding (\{.*\})$/gm)].map((m) => JSON.parse(m[1]))
  const flood = Number(/^# fake: flood (\d+)$/m.exec(text)?.[1] ?? 0)
  for (let i = 0; i < flood; i++) more.push({ source: 'drc', code: 'flood', severity: 'warning', message: `flood ${i + 1}` })
  for (const finding of more) result.counts[`${finding.severity}s`] += 1
  result.findings = [...result.findings, ...more]
  result.verdict = result.counts.errors ? 'errors' : 'ok'
  return result
}

const netsOf = () => [...new Set(JSON.parse(fixture('placement.json')).edges.map((e) => e[0]))].sort()
const keyOf = (placement) => createHash('sha256').update(JSON.stringify(placement.poses)).digest('hex').slice(0, 12)
const keyOfBuild = (out) => keyOf(readJson(join(out, 'placement.json'), { poses: {} }))

/** The result of the build that finished in `out`; null when none did. */
function finished(out) {
  const result = readJson(join(out, 'result.json'), null)
  return result && result.verdict !== 'failed' && existsSync(join(out, 'board.kicad_pcb')) ? result : null
}

const running = new Map() // job id -> { op, project, cancelled }
const routingNow = (project) => [...running.values()].some((j) => j.op === 'route' && j.project === project && !j.cancelled)

function routingOf(folders, key) {
  const base = { state: 'none', key, route: null, route_key: null, number: null, stale_because: [], complete: null, unrouted: null, router_share: null, router_seconds: null, drc_errors: null, copper_errors: null, verdict: null }
  const { route } = memoryOf(folders)
  const isRunning = routingNow(folders.project)
  if (!route) return isRunning ? { ...base, state: 'running' } : base
  const of = { ...base, route: `routes/${basename(folders.project)}/${route.key}`, route_key: route.key, number: route.number }
  if (route.key === key) return { ...of, state: 'current', complete: true, unrouted: 0, router_share: 1, router_seconds: route.seconds, drc_errors: 0, copper_errors: 0, verdict: 'ok' }
  return isRunning ? { ...of, state: 'running' } : { ...of, state: 'stale', stale_because: ['parts moved'] }
}

function withRouting(result, routing) {
  result.routing = routing
  if (routing.state === 'current') result.counts.unrouted = 0
  result.waiting =
    routing.state === 'current' ? [] : [routing.state === 'stale' ? 'routing: stale (parts moved)' : routing.state === 'running' ? 'routing: running' : 'routing: not started']
  const { errors, warnings, unrouted } = result.counts
  const clause = routing.state === 'current' ? `; routed r${routing.number}, 0 left, DRC clean` : routing.state === 'stale' ? '; copper stale (parts moved)' : ''
  const prefix = result.number === null ? '' : `On #${result.number}: `
  result.headline = `${prefix}${errors} errors, ${warnings} warnings${unrouted ? `, ${unrouted} unrouted` : ''}${clause}`
  return result
}

function failed(number) {
  const finding = { source: 'board.py', code: 'syntax_error', severity: 'error', message: 'invalid syntax', at: { space: 'source', file: 'board.py', line: 12 } }
  return {
    ...JSON.parse(fixture('result.json')),
    number,
    verdict: 'failed',
    headline: `${number === null ? '' : `On #${number}: `}board.py failed at line 12: invalid syntax`,
    counts: { errors: 1, warnings: 0, infos: 0, parts: 0, nets: 0, unrouted: 0, crossings: 0 },
    findings: [finding],
    artifacts: {},
    placement: null,
    waiting: [],
    routing: null
  }
}

/** A Board with nothing on it and no outline, and no other statement; here, line by line. */
function isNoBoardYet(text) {
  const code = text.split('\n').filter((line) => line.trim() !== '' && !line.startsWith('#'))
  return code.length === 2 && code[0] === 'from pino import Board' && /^b = Board\("[^"]*", layers=\d\)$/.test(code[1])
}

function emptyBuild(number) {
  return {
    ...JSON.parse(fixture('result.json')),
    number,
    verdict: 'ok',
    headline: `${number === null ? '' : `On #${number}: `}Nothing to show yet: board.py has no parts and no outline`,
    counts: { errors: 0, warnings: 0, infos: 0, parts: 0, nets: 0, unrouted: 0, crossings: 0 },
    findings: [],
    artifacts: {},
    placement: null,
    waiting: [],
    routing: null,
    empty: true
  }
}

async function build(req) {
  const folders = foldersOf(req)
  if (env.FAKE_PINO_DELAY_MS) await sleep(Number(env.FAKE_PINO_DELAY_MS))
  const text = said(folders.project)
  const number = req.number ?? null
  const sources = createHash('sha256').update(text).digest('hex')
  if (isNoBoardYet(text)) {
    const result = { ...emptyBuild(number), sources }
    write(join(folders.out, 'result.json'), `${JSON.stringify(result, null, 1)}\n`)
    return { ok: true, result }
  }
  if (/^# fake: fail$/m.test(text)) {
    const result = { ...failed(number), sources }
    write(join(folders.out, 'result.json'), `${JSON.stringify(result, null, 1)}\n`)
    return { ok: true, result }
  }
  const move = moveIn(text)
  const noGlb = /^# fake: no-glb(?: (.*))?$/m.exec(text)
  const noKicad = /^# fake: no-kicad$/m.test(text)
  const removed = removedIn(text)
  for (const name of FILES) {
    if (name === 'board.glb' && (noGlb || noKicad)) continue
    mkdirSync(dirname(join(folders.out, name)), { recursive: true })
    writeFileSync(join(folders.out, name), drawnFile(name, move, removed))
  }
  const result = withFindings({ ...JSON.parse(fixture('result.json')), number, sources }, text)
  if (noGlb?.[1]) addFinding(result, { source: 'kernel', code: 'kicad_cli_failed', severity: 'error', message: `kicad-cli glb failed: ${noGlb[1]}` })
  if (noKicad) {
    result.kicad_cli = null
    addFinding(result, { source: 'kernel', code: 'kicad_cli_missing', severity: 'warning', message: 'kicad-cli not found, so the 3D model was skipped.' })
  }
  withRouting(result, routingOf(folders, keyOf(movedPlacement(move))))
  write(join(folders.out, 'result.json'), `${JSON.stringify(result, null, 1)}\n`)
  return { ok: true, result }
}

/** One F.Cu segment for each line of the ratsnest, in the file's frame. */
const copper = () =>
  JSON.parse(fixture('placement.json'))
    .edges.map(([net, a, b], i) => {
      const at = ([x, y]) => `${round(x + 100)} ${round(100 - y)}`
      return `\t(segment\n\t\t(start ${at(a)})\n\t\t(end ${at(b)})\n\t\t(width 0.25)\n\t\t(layer "F.Cu")\n\t\t(net "${net}")\n\t\t(uuid "dddddddd-0000-4000-8000-${String(i + 1).padStart(12, '0')}")\n\t)\n`
    })
    .join('')

const routerMissingAt = (cache) => env.FAKE_PINO_ROUTER === 'missing' && !existsSync(join(cache, 'krt', 'fake-installed'))
const finding = (code, message) => ({ source: 'router', code, severity: 'error', message })
const NOT_INSTALLED = 'KiCadRoutingTools 0.17.7 is not installed. pino needs it to route: press Install the router in the Toolkits room.'

function routeResult(state, number, key, buildNumber, nets, seconds, over = {}) {
  const done = state === 'done'
  return {
    schema: 'pino.route/2', kernel_version: VERSION, router: ROUTER, key, build: buildNumber, number, state, verdict: done ? 'ok' : 'failed',
    headline: done ? `Route r${number}: router ${nets}/${nets} nets in ${seconds} s, 0 left, DRC clean` : `Route r${number}: ${state} after ${seconds} s`,
    complete: done, counts: { nets, unrouted: done ? 0 : nets, tracks: done ? nets : 0, vias: 0, track_mm: done ? 100 : 0, drc_errors: 0, drc_warnings: 0, copper_errors: 0, copper_warnings: 0 },
    share: null, findings: [], truncated: 0, steps: [], timings: [], artifacts: {}, cached: false, reused: null, ...over
  }
}

async function route(req, job, event) {
  const folders = foldersOf(req)
  const last = finished(folders.out)
  if (!last) throw new Error('no build yet: save board.py first')
  const memory = memoryOf(folders)
  const number = memory.routes + 1
  const nets = netsOf()
  if (req.options?.install === false && routerMissingAt(folders.cache)) {
    const missing = finding('router_missing', NOT_INSTALLED)
    return routeResult('failed', number, null, last.number, nets.length, 0, { headline: `Route r${number}: ${NOT_INSTALLED}`, findings: [missing] })
  }
  const started = Date.now()
  const seconds = () => Math.round((Date.now() - started) / 100) / 10
  const key = keyOfBuild(folders.out)
  event({ event: 'step', step: 'signals', index: 1, of: 1 })
  for (const [i, net] of nets.entries()) {
    await sleep(Number(env.FAKE_PINO_ROUTE_MS ?? 0) || 1)
    if (job.cancelled) return routeResult('cancelled', number, null, last.number, nets.length, seconds())
    event({ event: 'net', step: 'signals', index: i + 1, of: nets.length, net })
    // In the middle of a route, once what it has said has been read.
    if (env.FAKE_PINO_DIE === 'net') await sleep(50)
    die('net')
  }
  event({ event: 'step_done', step: 'signals', routed: nets.length })
  const folder = join(folders.store, 'routes', basename(folders.project), key)
  for (const name of ['board.kicad_pcb', 'filled/board.kicad_pcb']) {
    const board = readFileSync(join(folders.out, 'filled', 'board.kicad_pcb'), 'utf8')
    write(join(folder, name), `${board.slice(0, board.lastIndexOf(')'))}${copper()})\n`)
  }
  mkdirSync(folder, { recursive: true })
  copyFileSync(join(FIXTURE, 'board.glb'), join(folder, 'board.glb'))
  const result = routeResult('done', number, key, last.number, nets.length, seconds())
  result.artifacts.glb = `routes/${basename(folders.project)}/${key}/board.glb`
  write(join(folder, 'route.json'), `${JSON.stringify(result, null, 1)}\n`)
  remember(folders, { ...memoryOf(folders), routes: number, route: { key, number, seconds: seconds() } })
  return result
}

function trial(kind, req) {
  const folders = foldersOf(req)
  const last = finished(folders.out)
  if (!last) throw new Error('no build yet: save board.py first')
  // As the engine: a trial that routes installs a router that is missing, unless it is told not to, and then it takes
  // no number.
  if ((kind === 'route_net' || (kind === 'nudge' && req.route === true)) && routerMissingAt(folders.cache)) {
    if (req.options?.install !== false) write(join(folders.cache, 'krt', 'fake-installed'), '')
    else {
      return {
        schema: 'pino.trial/2', kind, base: { build: null, route: null }, number: 0, ok: false,
        headline: 'KiCadRoutingTools missing: press Install the router in the Toolkits room',
        before: {}, after: {}, findings: [finding('router_missing', NOT_INSTALLED)], truncated: 0, snippet: '', replaces_line: null,
        artifacts: {}, seconds: 0
      }
    }
  }
  const memory = memoryOf(folders)
  const number = memory.trials + 1
  remember(folders, { ...memory, trials: number })
  mkdirSync(join(folders.store, 'trials', String(number)), { recursive: true })
  const subject = kind === 'nudge' ? req.part : req.net
  const snippet =
    kind === 'route_net' ? `b.route_hint("${req.net}"${req.layers ? `, layers=${JSON.stringify(req.layers)}` : ''})`
    : kind === 'nudge' ? `b.place(b.part("${req.part}"), at=(1, 2), rot=0)`
    : `b.keep_route("${req.net}", frm=b.part("J1")["VBUS"], to=b.part("U2")["VIN"], layer="F.Cu", width=0.5, points=[(1, 2), (3, 2)])`
  return {
    schema: 'pino.trial/2', kind, base: { build: last.number, route: null }, number, ok: true, headline: `${kind} ${subject}: done`,
    before: kind === 'nudge' ? { crossings: 4, length_mm: 190, score: 12 } : { net_complete: false, unrouted_nets: 3, drc_errors: 0 },
    after: kind === 'nudge' ? { crossings: 3, length_mm: 184, score: 11 } : { net_complete: true, unrouted_nets: 2, drc_errors: 0 },
    findings: [], truncated: 0, snippet, replaces_line: kind === 'nudge' ? 91 : null, artifacts: { folder: `trials/${number}` }, seconds: 0.2
  }
}

const PARTS = {
  C25804: { lcsc: 'C25804', mfr: '0603WAF1002T5E', package: '0603', description: '10kΩ 100mW Thick Film Resistor ±1% 0603 Chip Resistor - Surface Mount ROHS', stock: 1234567, price: 0.0024, class: 'basic', checked_at: '2026-11-26T05:00:00.000Z', fetched_at: '2026-11-26T06:00:00+00:00' },
  C51118: { lcsc: 'C51118', mfr: 'AP2112K-3.3TRG1', package: 'SOT-25-5', description: '3.3V 600mA Linear Voltage Regulator', stock: null, price: 0.09, class: 'extended', checked_at: '2026-11-03T22:33:00.000Z', fetched_at: '2026-11-26T06:00:00+00:00' }
}

function parts(req) {
  foldersOf(req, req.action === 'refresh' ? ['out', 'cache'] : ['cache'])
  const found = req.action === 'search' ? Object.values(PARTS).slice(0, req.limit ?? 8) : [PARTS[String(req.lcsc).toUpperCase()]].filter(Boolean)
  const resolved = req.action === 'search' ? [] : found.map((p) => (p.lcsc === 'C25804' ? { lcsc: p.lcsc, how: 'kicad-rule', symbol: 'Device:R', footprint: 'Resistor_SMD:R_0603_1608Metric', notes: [] } : { lcsc: p.lcsc, how: null, symbol: null, footprint: null, notes: ['no KiCad mapping: pass symbol= and footprint= in board.py'] }))
  const headline = req.action === 'search' ? `Parts: ${found.length} found for ${req.q}, stock from jlcsearch now` : found[0] ? `Parts: ${found[0].lcsc} is ${found[0].class}, ${found[0].package}` : `Parts: JLC has no part ${req.lcsc}`
  return { schema: 'pino.parts/1', kind: req.action, query: {}, parts: found, resolved, findings: [], source: { url: 'https://jlcsearch.tscircuit.com', fresh: true, fetched_at: found[0]?.fetched_at ?? null }, headline }
}

function readiness(req) {
  const folders = foldersOf(req)
  const last = finished(folders.out)
  const { route } = memoryOf(folders)
  const routed = !!route && !!last && route.key === keyOfBuild(folders.out)
  const blockers = !last
    ? [{ source: 'release', code: 'release_no_build', severity: 'error', message: 'no build yet: save board.py first' }]
    : routed ? [] : [{ source: 'release', code: 'release_not_routed', severity: 'error', message: 'the board is not routed: route it first' }]
  return { ready: blockers.length === 0, build: last?.number ?? null, route: routed ? { number: route.number, key: route.key } : null, blockers, warnings: [] }
}

async function release(req, job, event) {
  const status = readiness(req)
  const { dest, store, project } = foldersOf(req, ['dest', 'store', 'project'])
  const board = basename(project)
  // As the engine, of what the app asks: the folder it made for a set of an export, which is empty.
  const folder = dest.slice(store.length + 1)
  if (!dest.startsWith(`${store}/`) || !new RegExp(`^exports/${board}/[0-9]+/[^/]+$`).test(folder)) {
    throw new Error(`a release is written into store/exports/${board}/<build>/<set>/, not ${dest}`)
  }
  if (existsSync(dest) && readdirSync(dest).length > 0) throw new Error(`${folder} is already there: pino never writes over a release`)
  const version = req.options?.version ?? basename(dest)
  const result = (state, over) => ({
    schema: 'pino.release/2', kernel_version: VERSION, state, version, build: status.build, route: status.route, folder: null, files: [],
    counts: { assembled: 20, bom_lines: 12, hand_fit: 1, dnp: 1, basic: 9, preferred: 0, extended: 3, easyeda: 0, gerbers: 9, drills: 2 },
    findings: [], truncated: 0, headline: '', timings: [], ...over
  })
  for (const step of ['gates', 'parts', 'gerbers', 'write']) {
    event({ event: 'step', step })
    await sleep(Number(env.FAKE_PINO_RELEASE_MS ?? 0) || 1)
    if (job.cancelled) return result('cancelled', { headline: 'Release cancelled: nothing was written' })
  }
  if (!status.ready) return result('refused', { findings: status.blockers, headline: `Release refused: ${status.blockers[0].message}` })
  const entry = (name, data) => ({ path: `${folder}/${name}`, bytes: Buffer.byteLength(data), sha256: createHash('sha256').update(data).digest('hex') })
  // As the engine, in an export folder: no name has the version in it.
  const contents = [
    ['README.md', `# fake ${version}, fab files for JLCPCB\n`],
    [`${board}-gerbers.zip`, 'fake zip\n'],
    [`gerbers/${board}-F_Cu.gtl`, 'fake copper\n']
  ]
  for (const [name, text] of contents) write(join(dest, name), text)
  // As the engine: the manifest lists every file of the set but itself, and the result lists it last.
  const files = contents.map(([name, text]) => entry(name, text))
  const manifest = `${JSON.stringify({ schema: 'pino.fab/2', version, files }, null, 1)}\n`
  write(join(dest, 'manifest.json'), manifest)
  return result('released', { folder, headline: `Release ${version}: JLC places 20 parts in 12 BOM lines, 1 by hand`, files: [...files, entry('manifest.json', manifest)] })
}

function diff(req) {
  const [from, to] = [req.from, req.to].map((folder) => (typeof folder === 'string' && isAbsolute(folder) ? folder : null))
  if (!from || !to) return { ok: false, error: 'diff needs two build folders, from and to, as absolute paths' }
  for (const [which, folder] of [['the first build', from], ['the second build', to]]) {
    if (!existsSync(join(folder, 'board.kicad_pcb'))) return { ok: false, error: `${which} has no board to compare` }
  }
  const [a, b] = [from, to].map((folder) => readJson(join(folder, 'placement.json'), { poses: {} }).poses)
  const moved = Object.keys(b).filter((ref) => a[ref] && JSON.stringify(a[ref]) !== JSON.stringify(b[ref]))
  const [was, now] = [from, to].map((folder) => readJson(join(folder, 'circuit.json'), { parts: [] }).parts.map((p) => p.ref))
  const circuit = [...now.filter((ref) => !was.includes(ref)).map((ref) => `adds ${ref}`), ...was.filter((ref) => !now.includes(ref)).map((ref) => `removes ${ref}`)]
  const changes = { circuit, layout: moved.length ? [`moves ${moved.length} part${moved.length > 1 ? 's' : ''}: ${moved.join(', ')}`] : [] }
  const data = { moved: moved.map((ref) => ({ ref, from: a[ref], to: b[ref] })), nets: [], truncated: false }
  return { ok: true, changes, data }
}

/** A small stand-in for KiCad's libraries: what `library_search` lists, in the engine's own words. */
const CATALOG = [
  { kind: 'symbol', lib: 'Device', name: 'R', says: 'Resistor' },
  { kind: 'symbol', lib: 'Device', name: 'C', says: 'Unpolarized capacitor' },
  { kind: 'footprint', lib: 'Resistor_SMD', name: 'R_0603_1608Metric', says: 'Resistor SMD 0603 (1608 Metric)' },
  { kind: 'footprint', lib: 'Resistor_SMD', name: 'R_0805_2012Metric', says: 'Resistor SMD 0805 (2012 Metric)' },
  { kind: 'footprint', lib: 'Capacitor_SMD', name: 'C_0603_1608Metric', says: 'Capacitor SMD 0603 (1608 Metric)' }
]
const NO_LIBRARIES =
  "KiCad's symbols and footprints libraries were not found. Tried: /usr/share/kicad/symbols. Install KiCad 10's libraries or set PINO_KICAD_SYMBOL_DIR and PINO_KICAD_FOOTPRINT_DIR."
const entryOf = ({ kind, lib, name }) => `${kind}:${lib}:${name}`

function library(req) {
  if (env.FAKE_PINO_NO_KICAD === 'libraries') return { ok: false, error: NO_LIBRARIES }
  if (req.op === 'library_search') {
    const words = String(req.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
    const group = (one) => (one.kind === 'symbol' ? 'Symbols' : 'Footprints')
    const hits = CATALOG.filter((one) => words.every((w) => `${one.lib}:${one.name} ${group(one)}`.toLowerCase().includes(w)))
    const entries = hits.slice(0, req.limit).map((one) => ({ id: entryOf(one), name: `${one.lib}:${one.name}`, line: `${group(one).slice(0, -1)}. ${one.says}`, group: group(one) }))
    return { ok: true, entries, more: hits.length - entries.length }
  }
  const one = CATALOG.find((each) => entryOf(each) === req.entry)
  if (!one) return { ok: false, error: `no ${String(req.entry).split(':')[0]} ${String(req.entry).split(':').slice(1).join(':')} in the libraries` }
  if (req.op === 'library_describe') return { ok: true, words: `${one.kind === 'symbol' ? 'Symbol' : 'Footprint'} ${one.lib}:${one.name}.\n${one.says}`, use: `Name it in board.py as ${one.kind}="${one.lib}:${one.name}".` }
  if (!isAbsolute(req.out ?? '')) return { ok: false, error: 'library_preview needs out, a folder\'s absolute path' }
  write(join(req.out, 'preview.svg'), `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 12 8"><rect width="12" height="8" fill="#20262b"/><rect x="2" y="3" width="3" height="2" fill="#d0654a"/><rect x="7" y="3" width="3" height="2" fill="#d0654a"/></svg>\n`)
  return { ok: true, file: 'preview.svg' }
}

async function answer(req) {
  switch (req.op) {
    case 'library_search':
    case 'library_describe':
    case 'library_preview':
      return library(req)
    case 'ping':
      return { ok: true, pong: { kernel: VERSION, schema: 'pino.build/2', serve: 4, route_schema: 'pino.route/2', trial_schema: 'pino.trial/2', parts_schema: 'pino.parts/1', release_schema: 'pino.release/2' } }
    case 'build':
      return build(req)
    case 'diff':
      return diff(req)
    case 'route_status': {
      const folders = foldersOf(req)
      if (!finished(folders.out)) return { ok: false, error: 'no build yet: save board.py first' }
      return { ok: true, status: routingOf(folders, keyOfBuild(folders.out)) }
    }
    case 'keep':
    case 'nudge':
      return { ok: true, result: trial(req.op, req) }
    case 'fab_profiles':
      return { ok: true, profiles: JSON.parse(readFileSync(resolve(HERE, 'fixtures', 'fab-profiles.json'), 'utf8')) }
    case 'release_status':
      return { ok: true, status: readiness(req) }
    default:
      return { ok: false, error: `unknown op '${req.op}'` }
  }
}

const JOBS = { route, parts, release, route_net: (req) => trial('route_net', req), nudge: (req) => trial('nudge', req) }
const isJob = (req) => req.op in JOBS && (req.op !== 'nudge' || req.route === true)

function serve() {
  die('start')
  let queue = Promise.resolve() // ordered ops are answered in the order they came
  const jobs = new Set()
  const stop = async (id) => {
    for (const job of running.values()) job.cancelled = true
    await Promise.all(jobs)
    if (id !== undefined) send({ id, ok: true })
    process.stdout.write('', () => process.exit(0))
  }
  const lines = createInterface({ input: process.stdin })
  lines.on('line', (line) => {
    if (!line.trim()) return
    log(line)
    let req
    try {
      req = JSON.parse(line)
    } catch (error) {
      send({ id: null, ok: false, error: `that line is not JSON: ${error.message}` })
      return
    }
    if (req.op === 'cancel') {
      const job = running.get(req.job)
      if (job) job.cancelled = true
      send({ id: req.id, ok: true, cancelled: !!job })
      return
    }
    // As the engine: a job's line waits behind the ordered ops before it, and until it starts no cancel finds it.
    queue = queue.then(async () => {
      die(req.op)
      if (isJob(req) && env.FAKE_PINO_JOB_START_MS) await sleep(Number(env.FAKE_PINO_JOB_START_MS))
      if (env.FAKE_PINO_HANG === req.op) return isJob(req) ? undefined : never()
      if (req.op === 'shutdown') return stop(req.id)
      if (isJob(req)) {
        const job = { op: req.op, project: req.project, cancelled: false }
        running.set(req.id, job)
        const done = (async () => JOBS[req.op](req, job, (event) => send({ id: req.id, event })))()
          .then((result) => send({ id: req.id, ok: true, result }))
          .catch((error) => send({ id: req.id, ok: false, error: `${req.op} job stopped: ${error.message}` }))
          .finally(() => running.delete(req.id))
        jobs.add(done)
        void done.finally(() => jobs.delete(done))
        return
      }
      try {
        send({ id: req.id, ...(await answer(req)) })
      } catch (error) {
        send({ id: req.id, ok: false, error: error.message })
      }
    })
  })
  lines.on('close', () => void queue.then(() => stop(undefined)))
}

/** What `pino-kernel version` prints. */
function version() {
  const missing = env.FAKE_PINO_NO_KICAD
  const libraries = missing === 'libraries' ? null : { KICAD10_SYMBOL_DIR: '/usr/share/kicad/symbols' }
  send({ kernel: VERSION, schema: 'pino.build/2', kicad_cli: missing ? null : '10.0.6', libraries })
}

/** `router status|install --cache DIR [--events]`. */
async function router(action, cache) {
  if (env.FAKE_PINO_HANG === (action === 'install' ? 'install' : 'router')) {
    send({ event: 'log', line: 'waiting' })
    await never()
  }
  const status = { ...ROUTER, installed: false, root: null, problems: [] }
  if (action === 'install') {
    send({ event: 'log', line: 'fetching KiCadRoutingTools 0.17.7' })
    send({ event: 'log', line: 'downloading the router core' })
    if (env.FAKE_PINO_INSTALL !== 'fail') write(join(cache, 'krt', 'fake-installed'), '')
  }
  if (action === 'install' && env.FAKE_PINO_INSTALL === 'fail') {
    status.problems = [finding('router_missing', 'could not fetch KiCadRoutingTools: no network. press Install the router in the Toolkits room again when online.')]
  } else if (routerMissingAt(cache)) status.problems = [finding('router_missing', NOT_INSTALLED)]
  else {
    status.installed = true
    status.root = join(cache, 'krt', 'bc48cce8ac60', 'src')
    if (env.FAKE_PINO_ROUTER === 'broken') status.problems = [finding('router_missing', 'KiCadRoutingTools does not start: no module named numpy. Press Install the router in the Toolkits room again.')]
  }
  send(status)
  process.exitCode = status.installed && status.problems.length === 0 ? 0 : 1
}

log(JSON.stringify({ argv, bytecode: env.PYTHONDONTWRITEBYTECODE ?? null }))
const command = argv[0] ?? 'serve'
const cacheAt = argv.indexOf('--cache')
if (command === 'serve') serve()
else if (command === 'version') {
  if (env.FAKE_PINO_HANG === 'version') await never()
  version()
} else if (command === 'router' && cacheAt > 0) await router(argv[1], argv[cacheAt + 1])
else {
  process.stderr.write(`fake engine: unknown command ${argv.join(' ')}\n`)
  process.exit(2)
}
