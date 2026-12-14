// What pino needs on this computer, found before it fails: uv, the engine's Python environment, KiCad with its
// libraries, and the router. The words come from pino's app/src/shared/ready.ts. Making the environment and installing
// the router are the person's actions: nothing else ever fetches either. This also holds what the router's action does.
// Two checks are optional: the router's, which only the tools that name it in `needs` stop for, and whether the
// environment was made from the lock there is now, which stops nothing, as the engine may still run in an older one.
//
// Where the person chose to run the engine in a container (since MOLDA 1.2), uv and the environment are not asked about:
// the SDK's checks say whether Docker or Podman answers and whether the image is here, the action that makes the
// environment gets the image, and KiCad, its libraries and the router are the image's, asked for from inside it. None
// of their words sends the person to install what came with the image, and a line says that the image has no 3D models.

import type { ReadinessCheck } from '@molda/sdk'
import { EngineError } from './client'

/** The id of the environment check's action. */
export const MAKE = 'make'
/** The id of the router check's action, whose label the engine's messages name. */
export const ROUTER = 'install-router'
/** The id of the router's check, which the tools that route name in `needs`. */
export const ROUTER_CHECK = 'router'
const CURRENT_CHECK = 'environment-current'
/** The id of the check of KiCad's symbol and footprint libraries, which pino's library names in `needs`. */
export const LIBRARIES_CHECK = 'libraries'
/** The checks that may fail with the rest of pino working. Every answer has all of them. */
export const OPTIONAL = [CURRENT_CHECK, ROUTER_CHECK, LIBRARIES_CHECK]

const MAKE_ACTION = { id: MAKE, label: 'Make it now' }
const ROUTER_ACTION = { id: ROUTER, label: 'Install the router' }

/** How long an install of the router has. */
export const INSTALL_MS = 15 * 60_000

/**
 * The action's first line. The versions and the sources are the engine's (`engine/src/pino_kernel/routing/krt.py` and
 * `krt-requirements.txt`), and a test holds them to these words.
 */
export const FETCHES =
  'Fetches KiCadRoutingTools 0.17.7 (commit bc48cce8ac60) and its prebuilt router core from ' +
  'github.com/drandyhaas/KiCadRoutingTools, and numpy 2.5.5, scipy 1.18.1 and shapely 2.2.0 from the Python package ' +
  'index. Each is checked against a SHA-256 kept in pino. If this computer has no Python 3.12, uv fetches one from ' +
  'github.com/astral-sh/python-build-standalone and checks it itself.'

const NO_UV = 'Not found on PATH. Install it from docs.astral.sh/uv, then reopen MOLDA.'
const NOT_MADE = "Not made yet. pino's engine needs Python 3.12 or later, which uv fetches if this computer has none, so the first time may need the network."
const AFTER_ENVIRONMENT = 'It is looked for once the Python environment is ready.'
const PRESS_INSTALL = 'Press Install the router in the Toolkits room.'
const NO_KICAD = 'KiCad was not found: pino needs kicad-cli and the KiCad libraries.'

export interface ReadyDeps {
  /** Whether uv is there, as the app tells it (`host.engine.uv`). */
  uv: { found: boolean; version?: string; bundled?: true }
  /** The engine's environment, as the app tells it (`host.engine.environment`). */
  environment: { made: boolean; current: boolean }
  /** Starts an engine, asks it who it is and ends it. */
  ping(): Promise<{ kernel: string }>
  /** What the engine's `version` prints: kicad-cli's version and the libraries, each null when not found, and why
   * KiCad cannot be run (`kicad_problem`) when it says. */
  version(): Promise<Record<string, unknown>>
  /** What the engine's `router status` prints. */
  router(): Promise<Record<string, unknown>>
  /** Why the environment could not be made, or the image got, the last time it was tried. */
  failed?: string
  /**
   * What the SDK's `containerChecks` answered: nothing where the engine runs on this computer, the runtime and the image
   * where it runs in a container. Then `uv` and `environment` are not read.
   */
  container?: ReadinessCheck[]
}

const lastLine = (words: string): string => words.trim().split('\n').at(-1)!.trim()
const said = (e: unknown): string => lastLine(e instanceof Error ? e.message : String(e))

/** The engine's first problem with the router, in its words. */
function problemOf(status: Record<string, unknown>): string | undefined {
  const [first] = Array.isArray(status.problems) ? (status.problems as Array<{ message?: unknown }>) : []
  return first === undefined ? undefined : String(first.message)
}

export async function checkReady(deps: ReadyDeps): Promise<ReadinessCheck[]> {
  if (deps.container && deps.container.length > 0) return checkContained(deps, deps.container)
  const { found, version, bundled } = deps.uv
  // Which uv is in use is said when it is not the computer's own.
  const says = version && bundled ? `${version}, comes with MOLDA` : version
  const uv: ReadinessCheck = { id: 'uv', label: 'uv', ok: found, ...(says ? { found: says } : {}), ...(found ? {} : { fix: NO_UV }) }
  // Not tried without them: `uv run` would make an empty environment where there is none.
  if (!found || !deps.environment.made) return [uv, unmade(deps), currentCheck(deps), ...waiting()]

  // All at once: together they have the time the app gives a check.
  const asked = await Promise.allSettled([deps.ping(), deps.version(), deps.router()])
  const [pong, versions, status] = asked
  const again = { action: MAKE_ACTION }
  if (pong.status === 'rejected') {
    const why = `pino's Python environment did not start: ${said(pong.reason)}`
    const fix = deps.failed === undefined ? why : `${why.replace(/\.$/, '')}. It could not be made again either: ${deps.failed}`
    return [uv, { id: 'environment', label: 'Python environment', ok: false, fix, ...again }, currentCheck(deps), ...waiting()]
  }
  const environment: ReadinessCheck = { id: 'environment', label: 'Python environment', ok: true, found: `pino-kernel ${pong.value.kernel}` }
  return [uv, environment, currentCheck(deps), kicadCheck(versions), librariesCheck(versions), routerCheck(status)]
}

const IN_IMAGE = "It came with the engine's image: get the image again, or run the engine on this computer."
/** The image holds no 3D models (`engine/Containerfile`), so this is said once the engine answers from inside it. */
const MODELS: ReadinessCheck = { id: 'models', label: 'KiCad 3D models', ok: true, found: "for the common parts alone, the families in pino's engine/image/3d-models.txt: other parts have no body in 3D" }

/** In a container: the SDK's checks first, then the engine asked from inside the image once they pass. */
async function checkContained(deps: ReadyDeps, given: ReadinessCheck[]): Promise<ReadinessCheck[]> {
  // Why the last press of the image's action failed says more than that the image is not here. With no button, MOLDA
  // could not ask about the image, and its own reason is the one that holds.
  const container = given.map((check) => (check.id === 'image' && !check.ok && check.action && deps.failed !== undefined ? { ...check, fix: `The image could not be got: ${deps.failed}` } : check))
  const failing = container.find((check) => check.id === 'image' && !check.ok) ?? container.find((check) => !check.ok)
  if (failing) {
    const later = { ok: false, waitsFor: failing.id }
    const IMAGE = 'It is looked for once the image is here.'
    return [
      ...container,
      { id: 'environment', label: 'Python environment', ...later, fix: 'It starts once the image is here.' },
      { id: CURRENT_CHECK, label: "Python environment's version is not known yet", ...later, fix: 'It is looked at once the image is here.' },
      { id: 'kicad', label: 'KiCad', ...later, fix: IMAGE },
      { id: LIBRARIES_CHECK, label: 'KiCad libraries', ...later, fix: IMAGE },
      { id: ROUTER_CHECK, label: 'Router, not looked for yet', ...later, fix: IMAGE }
    ]
  }
  const [pong, versions, status] = await Promise.allSettled([deps.ping(), deps.version(), deps.router()])
  // The image's check holds it to the lock already: once it passes, the environment is the lock's.
  const current: ReadinessCheck = { id: CURRENT_CHECK, label: 'Python environment is up to date', ok: true }
  if (pong.status === 'rejected') {
    return [...container, { id: 'environment', label: 'Python environment', ok: false, fix: `pino's engine did not start in its image: ${said(pong.reason)}` }, current, ...waiting()]
  }
  const environment: ReadinessCheck = { id: 'environment', label: 'Python environment', ok: true, found: `pino-kernel ${pong.value.kernel}, in the image` }
  return [...container, environment, current, kicadCheck(versions, true), librariesCheck(versions, true), MODELS, routerCheck(status, true)]
}

/** Whether the environment was made from the engine's lock as it is now. */
function currentCheck({ uv, environment: { made, current } }: ReadyDeps): ReadinessCheck {
  const check = { id: CURRENT_CHECK }
  if (!made) {
    return { ...check, label: "Python environment's version is not known yet", ok: false, fix: 'It is looked at once the Python environment is made.', waitsFor: 'environment' }
  }
  if (current) return { ...check, label: 'Python environment is up to date', ok: true }
  return { ...check, label: 'Python environment is made for an older version', ok: false, fix: 'Make it again.', ...(uv.found ? { action: MAKE_ACTION } : {}) }
}

function unmade({ uv, environment, failed }: ReadyDeps): ReadinessCheck {
  const check = { id: 'environment', label: 'Python environment' }
  if (environment.made) return { ...check, ok: false, fix: 'It starts once uv is there.' }
  const fix = failed === undefined ? NOT_MADE : `pino's Python environment could not be made: ${failed}`
  // With uv there, one that is not made is a first-run step the button does. With no uv there is nothing to press.
  return { ...check, ok: false, fix, ...(uv.found ? { setup: true as const, action: MAKE_ACTION } : {}) }
}

/** The two checks that ask the engine, while there is none to ask: they wait for the environment. */
const waiting = (): ReadinessCheck[] => {
  const later = { ok: false, fix: AFTER_ENVIRONMENT, waitsFor: 'environment' }
  return [
    { id: 'kicad', label: 'KiCad', ...later },
    { id: LIBRARIES_CHECK, label: 'KiCad libraries', ...later },
    { id: ROUTER_CHECK, label: 'Router, not looked for yet', ...later }
  ]
}

function kicadCheck(asked: PromiseSettledResult<Record<string, unknown>>, inImage = false): ReadinessCheck {
  const check = { id: 'kicad', label: 'KiCad' }
  if (asked.status === 'rejected') return { ...check, ok: false, fix: `KiCad could not be looked for: ${said(asked.reason)}` }
  const { kicad_cli: cli, libraries, kicad_problem: problem } = asked.value
  if (typeof problem === 'string') return { ...check, ok: false, fix: problem }
  if (typeof cli === 'string' && cli) return { ...check, ok: true, found: `${cli}, with its libraries${inImage ? ', in the image' : ''}` }
  // In the image KiCad is the image's: nothing the person installs mends it.
  if (inImage) return { ...check, ok: false, fix: `KiCad was not found in the engine's image. ${IN_IMAGE}` }
  // The engine asks kicad-cli its version only once it has the libraries: with none, nothing is known of kicad-cli.
  const which = libraries ? 'Its libraries are there, and kicad-cli was not found or did not answer.' : 'Its symbol and footprint libraries were not found.'
  return { ...check, ok: false, fix: `${NO_KICAD} ${which}` }
}

/** The words the engine's own `LibrariesNotFound` ends with, which say how to set them. */
const SET_LIBRARIES = "Install KiCad 10's libraries or set PINO_KICAD_SYMBOL_DIR and PINO_KICAD_FOOTPRINT_DIR."

/** Whether KiCad's symbol and footprint libraries were found, which pino's library needs. */
function librariesCheck(asked: PromiseSettledResult<Record<string, unknown>>, inImage = false): ReadinessCheck {
  const check = { id: LIBRARIES_CHECK, label: 'KiCad libraries' }
  if (asked.status === 'rejected') return { ...check, ok: false, fix: `KiCad's libraries could not be looked for: ${said(asked.reason)}` }
  const { libraries } = asked.value
  if (libraries && typeof libraries === 'object') {
    const symbols = (libraries as Record<string, unknown>).KICAD10_SYMBOL_DIR
    return { ...check, ok: true, ...(typeof symbols === 'string' ? { found: `symbols in ${symbols}` } : {}) }
  }
  if (inImage) return { ...check, ok: false, fix: `KiCad's symbol and footprint libraries were not found in the engine's image. ${IN_IMAGE}` }
  return { ...check, ok: false, fix: `KiCad's symbol and footprint libraries were not found. ${SET_LIBRARIES}` }
}

/** What the person reads, and the agent when a tool that needs the router is refused. */
function routerCheck(asked: PromiseSettledResult<Record<string, unknown>>, inImage = false): ReadinessCheck {
  const check = { id: ROUTER_CHECK }
  // In the image the router is the image's, which no install replaces: there is no button, and the words say so.
  const wrong = (label: string, fix: string): ReadinessCheck => ({ ...check, label, ok: false, fix, ...(inImage ? {} : { action: ROUTER_ACTION }) })
  if (asked.status === 'rejected') return wrong('Router, could not be looked for', said(asked.reason))
  const { installed, version } = asked.value
  const problem = problemOf(asked.value)
  /** The engine's words, with the button's name where they have none, or in the image what mends it there. */
  const toDo = (why: string): string => (inImage ? `${why.replace(/ ?Press Install the router[^.]*\.?/i, '')} ${IN_IMAGE}` : /install the router/i.test(why) ? why : `${why} ${PRESS_INSTALL}`)
  if (installed !== true) return wrong('Router, not installed', toDo(problem ?? 'The router is not installed.'))
  if (problem !== undefined) return wrong('Router, does not work', toDo(problem))
  return { ...check, label: 'Router', ok: true, found: `KiCadRoutingTools ${String(version)}${inImage ? ', in the image' : ''}` }
}

/** One run of the engine's `router install`, whose lines `onLine` is told as they come. */
export type InstallRun = (
  onLine: (line: Record<string, unknown>) => void,
  signal: AbortSignal,
  timeoutMs: number
) => Promise<{ last: Record<string, unknown> }>

/** What the button "Install the router" does. A throw is said by the app as the last line. */
export async function installRouter(run: InstallRun, say: (line: string) => void, signal: AbortSignal): Promise<void> {
  say(FETCHES)
  let status: Record<string, unknown>
  try {
    const done = await run(
      (line) => {
        if (line.event === 'log' && typeof line.line === 'string') say(line.line)
      },
      signal,
      INSTALL_MS
    )
    status = done.last
  } catch (e) {
    if (e instanceof EngineError && e.kind === 'timeout') throw new Error(`The install did not end in ${INSTALL_MS / 60_000} minutes, and was stopped.`)
    throw e
  }
  const problem = problemOf(status)
  if (status.installed !== true || problem !== undefined) throw new Error(problem ?? 'The router was not installed.')
  say('The router is installed.')
}
