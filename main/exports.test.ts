// The export `fab`: the engine's release of a build into the folder the app made, its refusals, what it keeps of what
// was said for `check`, and the older sets under `fab/`, which pino leaves alone.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ExportDef, MainHost, ToolDef } from '@molda/sdk'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { fabExport } from './exports'
import { registerTools } from './tools/index'
import { type BoardSetup, setUpTools } from './tools/testTools'

const root = mkdtempSync(join(tmpdir(), 'molda-pino-fab-'))
const made: BoardSetup[] = []
const setUp = (env?: Record<string, string>): BoardSetup => {
  const one = setUpTools(root, env)
  made.push(one)
  return one
}
afterEach(async () => {
  await Promise.all(made.splice(0).map((one) => one.client.dispose()))
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

const asked = (t: BoardSetup, op: string): Array<Record<string, unknown>> =>
  (existsSync(t.log) ? readFileSync(t.log, 'utf8') : '')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((request) => request.op === op)

const routed = async (): Promise<BoardSetup> => {
  const t = setUp()
  await t.build('ctl')
  await t.route('ctl')
  await t.build('ctl')
  return t
}

/** Every file under a folder, by its path from it, with the hash of its bytes. */
function tree(folder: string): Record<string, string> {
  return Object.fromEntries(
    (readdirSync(folder, { recursive: true }) as string[])
      .filter((path) => statSync(join(folder, path)).isFile())
      .sort()
      .map((path) => [path, createHash('sha256').update(readFileSync(join(folder, path))).digest('hex')])
  )
}

describe("pino's export of fab files", () => {
  it('is the export `fab` of a board, with no options and no pieces', () => {
    const def: ExportDef = fabExport({} as MainHost, { job: async () => undefined as never })
    expect(def).toMatchObject({ id: 'fab', kind: 'board', name: 'Fab files for JLCPCB', options: {} })
    expect(def.line).toContain('Gerbers')
    expect(def.pieces).toBeUndefined()
  })

  it('is suggested for a build that is routed with no errors', async () => {
    const t = await routed()
    expect(await t.advise('ctl', 2)).toEqual({ line: 'Routed with no errors: the files JLCPCB takes, and a README of what to upload.', suggest: { options: {}, pieces: 'all' } })
  })

  it('is not suggested for a board that is not routed, nor for a build there is no record of', async () => {
    const t = setUp()
    await t.build('ctl')
    expect(await t.advise('ctl', 1)).toBeNull()
    expect(await t.advise('ctl', 9)).toBeNull()
  })

  it('is not suggested for a routed board with errors, or with a net left open', async () => {
    const t = await routed()
    const [newest] = t.host.builds.latest(t.project, 'ctl', 1)
    const data = newest!.data as { routing: Record<string, unknown> }
    const routing = data.routing
    for (const wrong of [{ complete: false }, { unrouted: 2 }, { drc_errors: 1 }, { copper_errors: 1 }, { state: 'stale' }]) {
      data.routing = { ...routing, ...wrong }
      expect([wrong, await t.advise('ctl', 2)]).toEqual([wrong, null])
    }
    data.routing = routing
    newest!.counts.error = 1
    expect(await t.advise('ctl', 2)).toBeNull()
  })

  it("releases the build into the app's folder, and answers the headline and the files by their names in it", async () => {
    const t = await routed()
    const set = await t.fab('ctl')
    expect(set.answer.verdict).toBe('Release 2: JLC places 20 parts in 12 BOM lines, 1 by hand')
    expect(set.answer.files).toContain('README.md')
    expect(set.answer.files).toContain('manifest.json')
    expect(set.answer.files).toContain('gerbers/ctl-F_Cu.gtl')
    expect([...set.answer.files].sort()).toEqual(Object.keys(tree(set.out)))
    expect(set.answer.problems).toEqual([])
    expect(asked(t, 'release')).toEqual([
      expect.objectContaining({
        project: join(t.project.dir, 'ctl'),
        out: join(t.store, 'builds', 'ctl', '2'),
        store: t.store,
        cache: t.cache,
        dest: set.out,
        // The release is called by its build's number; the engine names the files of an export with no version.
        options: { network: true, version: '2' }
      })
    ])
    expect(set.said).toEqual(['step gates', 'step parts', 'step gerbers', 'step write'])
  })

  it('names its files the same from build to build', async () => {
    const t = await routed()
    const first = await t.fab('ctl')
    await t.build('ctl')
    const second = await t.fab('ctl')
    expect(second.answer.files).toEqual(first.answer.files)
  })

  it("refuses a board that is not routed, in the job's words, with what stands in the way, and makes no file", async () => {
    const t = setUp()
    await t.build('ctl')
    await expect(t.fab('ctl')).rejects.toThrow('Release refused: the board is not routed: route it first\n[error] release release_not_routed · the board is not routed: route it first')
    expect(readdirSync(join(t.store, 'exports', 'ctl', '1'), { recursive: true })).toHaveLength(1)
  })

  it('refuses when a source changed since the build, before it asks the engine', async () => {
    const t = await routed()
    t.is.current = false
    await expect(t.fab('ctl')).rejects.toThrow('Release refused: board.py or a file it reads changed since the last build: build again')
    expect(asked(t, 'release')).toEqual([])
  })

  it('refuses when the newest build failed', async () => {
    const t = await routed()
    await t.build('ctl', '# fake: fail\n')
    await expect(t.fab('ctl', { number: 2 })).rejects.toThrow("Release refused: board.py's build failed: fix it first")
    expect(asked(t, 'release')).toEqual([])
  })

  it('refuses a build the app has no good record of', async () => {
    const t = await routed()
    await expect(t.fab('ctl', { number: 9 })).rejects.toThrow('Release refused: ctl has no good build #9')
    expect(asked(t, 'release')).toEqual([])
  })

  it('says why an engine that stops gave nothing', async () => {
    const t = setUp({ FAKE_PINO_DIE: 'release' })
    await t.build('ctl')
    await expect(t.fab('ctl')).rejects.toThrow("pino's engine stopped: fake engine died at release")
  })

  it("is cancelled with the job's signal, in the engine's words", async () => {
    const t = setUp({ FAKE_PINO_RELEASE_MS: '200' })
    await t.build('ctl')
    const stop = new AbortController()
    const said: string[] = []
    const going = t.fab('ctl', { signal: stop.signal, say: (line) => said.push(line) })
    const refused = expect(going).rejects.toThrow('Release cancelled: nothing was written')
    await expect.poll(() => said.length).toBeGreaterThan(0)
    stop.abort()
    await refused
  }, 20_000)

  it('is no tool of the agent’s any more: it uses `export`', async () => {
    const t = setUp()
    expect([...t.tools.keys()]).not.toContain('fab')
  })
})

describe('what a release said', () => {
  /** The tools as a new run of the app has them: registered anew, with nothing held of the last. */
  const restarted = (t: BoardSetup): Map<string, ToolDef> => {
    const tools = new Map<string, ToolDef>()
    registerTools({ ...t.host, tools: { register: (tool: ToolDef) => void tools.set(tool.name, tool) } } as MainHost, { engine: t.client })
    return tools
  }
  const check = async (t: BoardSetup): Promise<string> =>
    (await restarted(t).get('check')!.run({ source: 'release' } as never, { project: t.project, signal: new AbortController().signal })).text
  const saidAt = (t: BoardSetup, build: number): string => join(t.store, 'released', 'ctl', `${build}.said.json`)

  it('is kept for `check`, apart from the set, which a refused release has none of', async () => {
    const t = setUp()
    await t.build('ctl')
    await expect(t.fab('ctl')).rejects.toThrow('refused')
    expect(JSON.parse(readFileSync(saidAt(t, 1), 'utf8'))).toMatchObject({ findings: [expect.objectContaining({ code: 'release_not_routed' })] })
    const said = await check(t)
    expect(said).toContain('Release: fail')
    expect(said).toContain('[error] release release_not_routed')
  })

  it('is listed while that build is the newest good one', async () => {
    const t = setUp()
    await t.build('ctl')
    await expect(t.fab('ctl')).rejects.toThrow('refused')
    await t.build('ctl')
    expect(await check(t)).toContain('No finding matches.')
  })

  it('is replaced by what the next release of that build says', async () => {
    const t = setUp()
    await t.build('ctl')
    await expect(t.fab('ctl')).rejects.toThrow('refused')
    await t.route('ctl')
    await t.fab('ctl')
    expect(JSON.parse(readFileSync(saidAt(t, 1), 'utf8'))).toEqual({ findings: [] })
    expect(await check(t)).toContain('No finding matches.')
  })

  it.each(['not JSON', '{"findings": "none"}', '{"findings": [null, 7, {"source": "release"}]}'])('is passed over when the file holds %j', async (held) => {
    const t = setUp()
    await t.build('ctl')
    mkdirSync(dirname(saidAt(t, 1)), { recursive: true })
    writeFileSync(saidAt(t, 1), held)
    expect(await check(t)).toContain('No finding matches.')
  })

  it('is read from no link', async () => {
    const t = setUp()
    await t.build('ctl')
    const elsewhere = join(t.project.dir, 'elsewhere.json')
    writeFileSync(elsewhere, JSON.stringify({ findings: [{ source: 'release', code: 'x', severity: 'error', message: 'from outside' }] }))
    mkdirSync(dirname(saidAt(t, 1)), { recursive: true })
    symlinkSync(elsewhere, saidAt(t, 1))
    expect(await check(t)).toContain('No finding matches.')
  })
})

describe('the older sets, under fab/', () => {
  /** What pino wrote before: a set of build 2, and what its release said. */
  function older(t: BoardSetup): string {
    const fab = join(t.store, 'fab', 'ctl')
    mkdirSync(join(fab, '2'), { recursive: true })
    writeFileSync(join(fab, '2', 'README.md'), 'an older set\n')
    writeFileSync(join(fab, '2', 'manifest.json'), '{"files": []}\n')
    writeFileSync(join(fab, '2.said.json'), JSON.stringify({ findings: [{ source: 'release', code: 'old_one', severity: 'error', message: 'said long ago' }] }))
    return join(t.store, 'fab')
  }

  it('are neither read, written nor removed by a release or by check', async () => {
    const t = await routed()
    const fab = older(t)
    const before = tree(fab)
    expect(await t.say('check', { source: 'release' })).toContain('No finding matches.')
    expect((await t.fab('ctl')).answer.files).toContain('README.md')
    await t.say('check', { source: 'release' })
    expect(tree(fab)).toEqual(before)
  })

  it("are named by no path in pino's code", () => {
    const main = dirname(fileURLToPath(import.meta.url))
    const sources = (readdirSync(main, { recursive: true }) as string[]).filter((path) => path.endsWith('.ts') && !/\.test\.ts$|(^|\/)test[A-Z]/.test(path))
    expect(sources).toContain('exports.ts')
    for (const path of sources) {
      const text = readFileSync(join(main, path), 'utf8')
      // A folder of that name in a path, however it is put together.
      expect(text, relative(main, join(main, path))).not.toMatch(/['"`/]fab\/|(?:join|resolve|storage\.dir)\([^)]*['"`]fab['"`]/)
    }
  })
})
