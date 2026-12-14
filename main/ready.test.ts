import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { EngineError } from './client'
import { checkReady, FETCHES, INSTALL_MS, installRouter, MAKE, OPTIONAL, type ReadyDeps, ROUTER } from './ready'

const made = { made: true, current: true, dir: '/nowhere' }
const notMade = { made: false, current: false, dir: '/nowhere' }

function deps(over: Partial<ReadyDeps> = {}): ReadyDeps {
  return {
    uv: { found: true, version: '0.9.1' },
    environment: made,
    ping: async () => ({ kernel: '0.3.0' }),
    version: async () => ({ kicad_cli: '10.0.6', libraries: { KICAD10_SYMBOL_DIR: '/s' } }),
    router: async () => ({ version: '0.17.7', installed: true, problems: [] }),
    ...over
  }
}

const check = async (id: string, over: Partial<ReadyDeps> = {}) => (await checkReady(deps(over))).find((one) => one.id === id)!

const byId = (checks: Awaited<ReturnType<typeof checkReady>>, id: string) => checks.find((one) => one.id === id)!

const install = { id: ROUTER, label: 'Install the router' }
const make = { id: MAKE, label: 'Make it now' }

describe('checkReady', () => {
  it('says when the uv in use is the one that came with MOLDA', async () => {
    expect(await check('uv', { uv: { found: true, version: '0.13.10', bundled: true } })).toEqual({ id: 'uv', label: 'uv', ok: true, found: '0.13.10, comes with MOLDA' })
  })

  it('finds uv, the environment, KiCad with its version, and the router', async () => {
    expect(await checkReady(deps())).toEqual([
      { id: 'uv', label: 'uv', ok: true, found: '0.9.1' },
      { id: 'environment', label: 'Python environment', ok: true, found: 'pino-kernel 0.3.0' },
      { id: 'environment-current', label: 'Python environment is up to date', ok: true },
      { id: 'kicad', label: 'KiCad', ok: true, found: '10.0.6, with its libraries' },
      { id: 'libraries', label: 'KiCad libraries', ok: true, found: 'symbols in /s' },
      { id: 'router', label: 'Router', ok: true, found: 'KiCadRoutingTools 0.17.7' }
    ])
  })

  const AFTER = 'It is looked for once the Python environment is ready.'
  const waitingKicad = { id: 'kicad', label: 'KiCad', ok: false, fix: AFTER, waitsFor: 'environment' }
  const waitingLibraries = { id: 'libraries', label: 'KiCad libraries', ok: false, fix: AFTER, waitsFor: 'environment' }
  const waitingRouter = { id: 'router', label: 'Router, not looked for yet', ok: false, fix: AFTER, waitsFor: 'environment' }

  it('on a fresh computer, with uv and no environment, answers one first-run step and the rest waiting for it', async () => {
    const [ping, version, router] = [vi.fn(), vi.fn(), vi.fn()]
    expect(await checkReady(deps({ environment: notMade, ping, version, router }))).toStrictEqual([
      { id: 'uv', label: 'uv', ok: true, found: '0.9.1' },
      {
        id: 'environment',
        label: 'Python environment',
        ok: false,
        fix: "Not made yet. pino's engine needs Python 3.12 or later, which uv fetches if this computer has none, so the first time may need the network.",
        setup: true,
        action: make
      },
      { id: 'environment-current', label: "Python environment's version is not known yet", ok: false, fix: 'It is looked at once the Python environment is made.', waitsFor: 'environment' },
      waitingKicad,
      waitingLibraries,
      waitingRouter
    ])
    for (const run of [ping, version, router]) expect(run).not.toHaveBeenCalled()
  })

  it('with uv missing says where to get it, offers nothing to press and runs nothing', async () => {
    const [ping, version, router] = [vi.fn(), vi.fn(), vi.fn()]
    const checks = await checkReady(deps({ uv: { found: false }, environment: notMade, ping, version, router }))
    expect(checks).toEqual([
      { id: 'uv', label: 'uv', ok: false, fix: 'Not found on PATH. Install it from docs.astral.sh/uv, then reopen MOLDA.' },
      {
        id: 'environment',
        label: 'Python environment',
        ok: false,
        fix: "Not made yet. pino's engine needs Python 3.12 or later, which uv fetches if this computer has none, so the first time may need the network."
      },
      { id: 'environment-current', label: "Python environment's version is not known yet", ok: false, fix: 'It is looked at once the Python environment is made.', waitsFor: 'environment' },
      waitingKicad,
      waitingLibraries,
      waitingRouter
    ])
    expect(checks[1]).not.toHaveProperty('setup')
    for (const run of [ping, version, router]) expect(run).not.toHaveBeenCalled()
  })

  it("says why KiCad cannot be run, in the engine's words", async () => {
    const version = async () => ({ kicad_cli: null, libraries: { KICAD10_SYMBOL_DIR: '/s' }, kicad_problem: 'no ASCII home' })
    expect(await check('kicad', { version })).toEqual({ id: 'kicad', label: 'KiCad', ok: false, fix: 'no ASCII home' })
  })

  it('offers to make an environment that is not made', async () => {
    expect(await check('environment', { environment: notMade })).toMatchObject({ ok: false, action: make })
  })

  it('does not start the engine of an environment that is made when uv is missing', async () => {
    const ping = vi.fn()
    expect(await check('environment', { uv: { found: false }, ping })).not.toHaveProperty('action')
    expect(ping).not.toHaveBeenCalled()
  })

  it('says why the environment could not be made the last time', async () => {
    expect((await check('environment', { environment: notMade, failed: 'no network' })).fix).toBe("pino's Python environment could not be made: no network")
  })

  it("says in pino's words that one whose engine does not answer did not start, and offers to make it again", async () => {
    const ping = async () => {
      throw new EngineError('crash', "pino's engine stopped: No module named pino_kernel")
    }
    const checks = await checkReady(deps({ ping }))
    expect(checks[1]).toEqual({
      id: 'environment',
      label: 'Python environment',
      ok: false,
      fix: "pino's Python environment did not start: pino's engine stopped: No module named pino_kernel",
      action: make
    })
    // What needs the engine is not judged by one that does not start.
    expect(byId(checks, 'kicad')).toEqual(waitingKicad)
    expect(byId(checks, 'libraries')).toEqual(waitingLibraries)
    expect(byId(checks, 'router')).toEqual(waitingRouter)
    // It is made and does not work: something to repair, not a first-run step.
    expect(checks[1]).not.toHaveProperty('setup')
  })

  // The engine may still run in one: the check that says so is optional, and no tool needs it.
  it('says of an environment made for an older lock that it is not current, in a check of its own, with the way to make it again', async () => {
    const checks = await checkReady(deps({ environment: { ...made, current: false } }))
    expect(byId(checks, 'environment')).toEqual({ id: 'environment', label: 'Python environment', ok: true, found: 'pino-kernel 0.3.0' })
    expect(byId(checks, 'environment-current')).toEqual({
      id: 'environment-current',
      label: 'Python environment is made for an older version',
      ok: false,
      fix: 'Make it again.',
      action: make
    })
  })

  it('offers nothing to press for an older one with uv missing', async () => {
    expect(await check('environment-current', { uv: { found: false }, environment: { ...made, current: false } })).not.toHaveProperty('action')
  })

  it('answers every optional check, in every state', async () => {
    const broken = async (): Promise<never> => Promise.reject(new Error('no'))
    const states: Array<Partial<ReadyDeps>> = [{}, { uv: { found: false } }, { environment: notMade }, { ping: broken }]
    for (const state of states) {
      const ids = (await checkReady(deps(state))).map((one) => one.id)
      for (const id of OPTIONAL) expect(ids).toContain(id)
    }
    expect([...OPTIONAL].sort()).toEqual(['environment-current', 'libraries', 'router'])
  })

  describe('the libraries check, which the library needs', () => {
    it('is ok where the engine found the libraries, and says where the symbols are', async () => {
      expect(await check('libraries')).toEqual({ id: 'libraries', label: 'KiCad libraries', ok: true, found: 'symbols in /s' })
    })

    it("is not ok, in pino's words for setting them, where the engine found none", async () => {
      const found = await check('libraries', { version: async () => ({ kicad_cli: null, libraries: null }) })
      expect(found).toEqual({
        id: 'libraries',
        label: 'KiCad libraries',
        ok: false,
        fix: "KiCad's symbol and footprint libraries were not found. Install KiCad 10's libraries or set PINO_KICAD_SYMBOL_DIR and PINO_KICAD_FOOTPRINT_DIR."
      })
    })

    it('says that it could not be looked for when the engine did not answer', async () => {
      const version = async (): Promise<never> => Promise.reject(new Error("pino's engine did not answer in 15 s."))
      expect(await check('libraries', { version })).toMatchObject({ ok: false, fix: "KiCad's libraries could not be looked for: pino's engine did not answer in 15 s." })
    })
  })

  const NO_KICAD = 'KiCad was not found: pino needs kicad-cli and the KiCad libraries.'

  it('says KiCad was not found when its libraries are not there', async () => {
    expect(await check('kicad', { version: async () => ({ kicad_cli: null, libraries: null }) })).toEqual({
      id: 'kicad',
      label: 'KiCad',
      ok: false,
      fix: `${NO_KICAD} Its symbol and footprint libraries were not found.`
    })
  })

  it('says KiCad was not found when the libraries are there and kicad-cli is not', async () => {
    expect((await check('kicad', { version: async () => ({ kicad_cli: null, libraries: { KICAD10_SYMBOL_DIR: '/s' } }) })).fix).toBe(
      `${NO_KICAD} Its libraries are there, and kicad-cli was not found or did not answer.`
    )
  })

  it('says why KiCad could not be looked for', async () => {
    const version = async () => {
      throw new Error("pino's engine did not answer in 15 s.")
    }
    expect(await check('kicad', { version })).toMatchObject({ ok: false, fix: "KiCad could not be looked for: pino's engine did not answer in 15 s." })
  })

  const NOT_INSTALLED = 'KiCadRoutingTools 0.17.7 is not installed. pino needs it to route: press Install the router in the Toolkits room.'

  it("says a router that is not installed is missing, in the engine's words, with the action that installs it", async () => {
    const router = async () => ({ version: '0.17.7', installed: false, problems: [{ message: NOT_INSTALLED }] })
    const checks = await checkReady(deps({ router }))
    expect(byId(checks, 'router')).toEqual({ id: 'router', label: 'Router, not installed', ok: false, fix: NOT_INSTALLED, action: install })
    // Everything else passes: only what names the router in `needs` is stopped.
    expect(checks.filter((one) => !one.ok).map((one) => one.id)).toEqual(['router'])
  })

  it('names the action when the engine does not', async () => {
    const router = async () => ({ version: '0.17.7', installed: false, problems: [{ message: 'PINO_KRT_DIR has no router.' }] })
    expect((await check('router', { router })).fix).toBe('PINO_KRT_DIR has no router. Press Install the router in the Toolkits room.')
    const silent = async () => ({ installed: false, problems: [] })
    expect((await check('router', { router: silent })).fix).toBe('The router is not installed. Press Install the router in the Toolkits room.')
  })

  it('fails a router that does not work, saying why, and offers to install it again', async () => {
    const router = async () => ({ version: '0.17.7', installed: true, problems: [{ message: 'KiCadRoutingTools does not start: no numpy.' }] })
    expect(await check('router', { router })).toEqual({
      id: 'router',
      label: 'Router, does not work',
      ok: false,
      fix: 'KiCadRoutingTools does not start: no numpy. Press Install the router in the Toolkits room.',
      action: install
    })
  })

  it('fails a router that could not be looked for', async () => {
    const router = async () => {
      throw new Error('no answer')
    }
    expect(await check('router', { router })).toEqual({ id: 'router', label: 'Router, could not be looked for', ok: false, fix: 'no answer', action: install })
  })
})

describe('the action Install the router', () => {
  const engine = (name: string) => readFileSync(fileURLToPath(new URL(`../engine/src/pino_kernel/routing/${name}`, import.meta.url)), 'utf8')

  it('says first what is fetched and from where, with the pins the engine keeps', () => {
    const krt = engine('krt.py')
    const commit = /^KRT_COMMIT = "([0-9a-f]{40})"/m.exec(krt)![1]
    const version = /^KRT_VERSION = "(.+)"/m.exec(krt)![1]
    expect([version, commit]).toEqual(['0.17.7', 'bc48cce8ac603d5300b24eebddd993098a20d0e4'])
    for (const word of [version, commit.slice(0, 12), 'github.com/drandyhaas/KiCadRoutingTools', 'router core', 'SHA-256', 'Python package index', 'github.com/astral-sh/python-build-standalone']) {
      expect(FETCHES).toContain(word)
    }
    const packages = [...engine('krt-requirements.txt').matchAll(/^([a-z0-9]+)==(\S+)/gm)]
    expect(packages).toHaveLength(3)
    for (const [, name, pinned] of packages) expect(FETCHES).toContain(`${name} ${pinned}`)
  })

  const ran = (last: Record<string, unknown>, lines: Array<Record<string, unknown>> = []) =>
    vi.fn(async (onLine: (line: Record<string, unknown>) => void, _signal: AbortSignal, _timeoutMs: number) => {
      for (const line of [...lines, last]) onLine(line)
      return { code: last.installed ? 0 : 1, last }
    })

  it('gives the install up to 15 minutes, and says its lines as they come', async () => {
    const said: string[] = []
    const run = ran({ installed: true, problems: [] }, [
      { event: 'log', line: 'fetching' },
      { event: 'log', line: 'downloading' }
    ])
    const stop = new AbortController()
    await installRouter(run, (line) => said.push(line), stop.signal)
    expect(said).toEqual([FETCHES, 'fetching', 'downloading', 'The router is installed.'])
    expect(INSTALL_MS).toBe(15 * 60_000)
    expect(run).toHaveBeenCalledWith(expect.any(Function), stop.signal, INSTALL_MS)
  })

  it("fails in the engine's words", async () => {
    const run = ran({ installed: false, problems: [{ message: 'could not fetch KiCadRoutingTools: no network.' }] })
    await expect(installRouter(run, () => {}, new AbortController().signal)).rejects.toThrow('could not fetch KiCadRoutingTools: no network.')
  })

  it('fails one that is installed and does not work', async () => {
    const run = ran({ installed: true, problems: [{ message: 'KiCadRoutingTools does not start.' }] })
    await expect(installRouter(run, () => {}, new AbortController().signal)).rejects.toThrow('KiCadRoutingTools does not start.')
  })

  it('says in words that one took too long', async () => {
    const run = async () => {
      throw new EngineError('timeout', "pino's engine did not answer in 900 s.")
    }
    await expect(installRouter(run, () => {}, new AbortController().signal)).rejects.toThrow('The install did not end in 15 minutes, and was stopped.')
  })
})

describe('checkReady in a container', () => {
  // What the SDK's containerChecks answers, as a host 1.2 gives it.
  const docker = { id: 'container', label: 'Docker is here', ok: true, found: '29.8.1' }
  const image = { id: 'image', label: "The engine's image is here", ok: true, found: '1,672 MB' }
  const notHere = {
    id: 'image',
    label: "The engine's image is not here yet",
    ok: false,
    fix: 'The image is not here yet: press Get the image.',
    action: { id: MAKE, label: 'Get the image, about 600 MB' },
    setup: true as const,
    waitsFor: 'container'
  }
  const contained = (over: Partial<ReadyDeps> = {}): ReadyDeps =>
    deps({ uv: { found: false }, environment: notMade, container: [docker, image], version: async () => ({ kicad_cli: '10.0.8', libraries: { KICAD10_SYMBOL_DIR: '/usr/share/kicad/symbols' } }), ...over })
  const models = { id: 'models', label: 'KiCad 3D models', ok: true, found: "for the common parts alone, the families in pino's engine/image/3d-models.txt: other parts have no body in 3D" }

  it('asks nothing of uv or of an environment of its own, and finds the engine, KiCad, its libraries and the router in the image', async () => {
    expect(await checkReady(contained())).toStrictEqual([
      docker,
      image,
      { id: 'environment', label: 'Python environment', ok: true, found: 'pino-kernel 0.3.0, in the image' },
      { id: 'environment-current', label: 'Python environment is up to date', ok: true },
      { id: 'kicad', label: 'KiCad', ok: true, found: '10.0.8, with its libraries, in the image' },
      { id: 'libraries', label: 'KiCad libraries', ok: true, found: 'symbols in /usr/share/kicad/symbols' },
      models,
      { id: 'router', label: 'Router', ok: true, found: 'KiCadRoutingTools 0.17.7, in the image' }
    ])
  })

  it('with no image yet, runs nothing and has the rest wait for it', async () => {
    const [ping, version, router] = [vi.fn(), vi.fn(), vi.fn()]
    const later = { ok: false, waitsFor: 'image' }
    const IMAGE = 'It is looked for once the image is here.'
    expect(await checkReady(contained({ container: [docker, notHere], ping, version, router }))).toStrictEqual([
      docker,
      notHere,
      { id: 'environment', label: 'Python environment', ...later, fix: 'It starts once the image is here.' },
      { id: 'environment-current', label: "Python environment's version is not known yet", ...later, fix: 'It is looked at once the image is here.' },
      { id: 'kicad', label: 'KiCad', ...later, fix: IMAGE },
      { id: 'libraries', label: 'KiCad libraries', ...later, fix: IMAGE },
      { id: 'router', label: 'Router, not looked for yet', ...later, fix: IMAGE }
    ])
    for (const run of [ping, version, router]) expect(run).not.toHaveBeenCalled()
  })

  it('with no runtime that answers, waits for it', async () => {
    const down = { id: 'container', label: 'Docker does not answer', ok: false, fix: 'Docker does not answer.' }
    const checks = await checkReady(contained({ container: [down, { ...notHere, setup: undefined }] }))
    expect(byId(checks, 'environment')).toMatchObject({ ok: false, waitsFor: 'image' })
    expect(byId(await checkReady(contained({ container: [down] })), 'environment')).toMatchObject({ ok: false, waitsFor: 'container' })
  })

  it('says why the image could not be got the last time', async () => {
    expect(byId(await checkReady(contained({ container: [docker, notHere], failed: 'manifest unknown' })), 'image')).toStrictEqual({
      ...notHere,
      fix: 'The image could not be got: manifest unknown'
    })
  })

  it('keeps its own reason for an image MOLDA could not ask about, whatever pull failed before', async () => {
    const couldNotAsk = { id: 'image', label: "MOLDA could not ask about the engine's image", ok: false, fix: 'MOLDA could not ask Docker about the image: permission denied' }
    expect(byId(await checkReady(contained({ container: [docker, couldNotAsk], failed: 'manifest unknown' })), 'image')).toStrictEqual(couldNotAsk)
  })

  it('says an engine that does not start in the image in its own words, with nothing to make', async () => {
    const checks = await checkReady(contained({ ping: async () => Promise.reject(new Error('exec /opt/venv/bin/python: no such file')) }))
    expect(byId(checks, 'environment')).toStrictEqual({
      id: 'environment',
      label: 'Python environment',
      ok: false,
      fix: "pino's engine did not start in its image: exec /opt/venv/bin/python: no such file"
    })
    expect(byId(checks, 'kicad')).toMatchObject({ ok: false, waitsFor: 'environment' })
  })

  it('sends no one to install KiCad, its libraries or the router: they came with the image', async () => {
    const AGAIN = "It came with the engine's image: get the image again, or run the engine on this computer."
    const none = contained({ version: async () => ({ kicad_cli: null, libraries: null }) })
    const checks = await checkReady(none)
    expect(byId(checks, 'kicad')).toStrictEqual({ id: 'kicad', label: 'KiCad', ok: false, fix: `KiCad was not found in the engine's image. ${AGAIN}` })
    expect(byId(checks, 'libraries')).toStrictEqual({ id: 'libraries', label: 'KiCad libraries', ok: false, fix: `KiCad's symbol and footprint libraries were not found in the engine's image. ${AGAIN}` })
    const broken = await checkReady(contained({ router: async () => ({ installed: true, version: '0.17.7', problems: [{ message: 'KiCadRoutingTools at /opt/krt/src does not start: no numpy.' }] }) }))
    expect(byId(broken, 'router')).toStrictEqual({ id: 'router', label: 'Router, does not work', ok: false, fix: `KiCadRoutingTools at /opt/krt/src does not start: no numpy. ${AGAIN}` })
    for (const one of [...checks, ...broken]) expect(JSON.stringify(one)).not.toMatch(/[Ii]nstall/)
  })

  it('has every optional check in each answer', async () => {
    for (const answer of [await checkReady(contained()), await checkReady(contained({ container: [docker, notHere] }))]) {
      for (const id of OPTIONAL) expect(answer.map((one) => one.id)).toContain(id)
    }
  })
})
