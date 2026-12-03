import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Engine, LibraryDef, MainHost, ReadinessCheck } from '@molda/sdk'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { activate, deactivate } from './index'
import { type RawSpec, testEngine } from './testEngine'

const FAKE = fileURLToPath(new URL('../test/fake-engine.mjs', import.meta.url))
const TOOLKIT = fileURLToPath(new URL('..', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'molda-pino-library-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
afterEach(async () => {
  await deactivate()
})

/** The part of a host that activating uses, with the library kept. Its engine is the stand-in. */
function fakeHost(env: Record<string, string> = {}) {
  const folder = mkdtempSync(join(root, 'host-'))
  const libraries: LibraryDef[] = []
  const optional: string[] = []
  let check!: () => Promise<ReadinessCheck[]>
  const host = {
    toolkit: { id: 'pino', dir: TOOLKIT, version: '0.1.0' },
    readiness: {
      register: (run: typeof check, opts?: { optional?: string[] }) => {
        check = run
        optional.push(...(opts?.optional ?? []))
      },
      onAction: () => {}
    },
    cache: { dir: async () => join(folder, 'cache') },
    items: { registerKind: () => {}, list: () => [] },
    tools: { register: () => {} },
    exports: { register: () => {} },
    provide: () => {},
    views: { captureOptions: () => {} },
    session: { contribute: () => {} },
    brief: { registerCheck: () => {} },
    ui: { handle: () => {}, send: () => {} },
    builds: { latest: () => [], out: () => null, state: () => null, request: () => {} },
    jobs: { state: () => null, run: () => ({ done: Promise.resolve() }) },
    storage: { dir: async () => join(folder, 'storage') },
    library: { register: (def: LibraryDef) => void libraries.push(def) },
    engine: {
      start: (spec: RawSpec) => testEngine.start(spec as never) as unknown as Engine,
      python: (spec: { args?: string[] }) => ({ command: [process.execPath, FAKE, ...(spec.args ?? [])], env }),
      uv: async () => ({ found: true, version: '0.9.1' }),
      environment: async () => ({ made: true, current: true, dir: folder }),
      sync: async () => {}
    }
  } as unknown as MainHost
  activate(host)
  return { libraries, optional, check: () => check(), folder }
}

const signal = () => new AbortController().signal
const library = (env?: Record<string, string>) => {
  const host = fakeHost(env)
  const [one] = host.libraries
  return { host, one }
}

describe("pino's library", () => {
  it('registers one library, of KiCad symbols and footprints, that needs the libraries check, which is optional', () => {
    const { host, one } = library()
    expect(host.libraries).toHaveLength(1)
    expect(one).toMatchObject({ id: 'kicad', name: 'KiCad libraries', needs: ['libraries'] })
    expect(host.optional).toContain('libraries')
  })

  it('is searched by name: an entry has the name board.py writes, a line, and a group', async () => {
    const { one } = library()
    const found = await one.search('0603', { limit: 50, signal: signal() })
    expect(found.entries).toEqual([
      { id: 'footprint:Resistor_SMD:R_0603_1608Metric', name: 'Resistor_SMD:R_0603_1608Metric', line: 'Footprint. Resistor SMD 0603 (1608 Metric)', group: 'Footprints' },
      { id: 'footprint:Capacitor_SMD:C_0603_1608Metric', name: 'Capacitor_SMD:C_0603_1608Metric', line: 'Footprint. Capacitor SMD 0603 (1608 Metric)', group: 'Footprints' }
    ])
    expect(found.more ?? 0).toBe(0)
  })

  it('is searched by group, and says how many matched beyond the limit', async () => {
    const { one } = library()
    const symbols = await one.search('symbols', { limit: 50, signal: signal() })
    expect(symbols.entries.map((entry) => entry.group)).toEqual(['Symbols', 'Symbols'])
    const cut = await one.search('', { limit: 2, signal: signal() })
    expect(cut.entries).toHaveLength(2)
    expect(cut.more).toBe(3)
  })

  it('asks the engine for the host limit, which is at most 50', async () => {
    const { one } = library()
    const found = await one.search('', { limit: 500, signal: signal() })
    expect(found.entries).toHaveLength(5)
  })

  it('describes an entry in words, and how board.py names it', async () => {
    const { one } = library()
    const said = await one.describe('symbol:Device:R', signal())
    expect(said.words).toContain('Device:R')
    expect(said.use).toContain('symbol="Device:R"')
  })

  it('refuses an entry that is not there in the engine words', async () => {
    const { one } = library()
    await expect(one.describe('footprint:Nope:X', signal())).rejects.toThrow('no footprint Nope:X in the libraries')
  })

  it("previews an entry as an SVG under 1 MiB, inside the folder it is handed", async () => {
    const { one, host } = library()
    const out = join(host.folder, 'out')
    mkdirSync(out)
    const preview = await one.preview!('footprint:Resistor_SMD:R_0603_1608Metric', out, signal())
    expect(preview).toEqual({ image: join(out, 'preview.svg') })
    const file = (preview as { image: string }).image
    expect(readFileSync(file, 'utf8').startsWith('<svg xmlns=')).toBe(true)
    expect(statSync(file).size).toBeLessThan(1024 * 1024)
  })

  it('previews nothing for an entry the engine has not', async () => {
    const { one, host } = library()
    const out = join(host.folder, 'out2')
    mkdirSync(out)
    expect(await one.preview!('footprint:Nope:X', out, signal())).toBeNull()
    expect(existsSync(join(out, 'preview.svg'))).toBe(false)
  })

  it('is not ready, with pino words, when no libraries are found: the check it needs fails and says how to set them', async () => {
    const { host } = library({ FAKE_PINO_NO_KICAD: 'libraries' })
    const checks = await host.check()
    const found = checks.find((check) => check.id === 'libraries')!
    expect(found).toMatchObject({ ok: false, label: 'KiCad libraries' })
    expect(found.fix).toContain('PINO_KICAD_SYMBOL_DIR')
    expect(found.fix).toContain('PINO_KICAD_FOOTPRINT_DIR')
  })

  it('is ready when they are found', async () => {
    const { host } = library()
    expect((await host.check()).find((check) => check.id === 'libraries')).toMatchObject({ ok: true })
  })

  it('says in its engine words when the engine finds none, which the app shows as a library that did not answer', async () => {
    const { one } = library({ FAKE_PINO_NO_KICAD: 'libraries' })
    await expect(one.search('r', { limit: 5, signal: signal() })).rejects.toThrow("KiCad's symbols and footprints libraries were not found")
  })
})
