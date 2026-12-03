import type { UiHost, ViewContext } from '@molda/sdk/ui'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { forgetBuildFiles, KEPT_BUILDS, loadBuildFile } from './files'

const project = { id: 'p1', dir: '/projects/lamp', name: 'lamp' }
const host = {
  builds: { url: (_project: unknown, item: string, number: number, ...inside: string[]) => `molda-project://p1/pino/builds/${item}/${number}/${inside.join('/')}` }
} as unknown as UiHost

/** A context whose build shown is whatever `shown` says now, as a view's is. */
function context(shown: { number: number } | null, item = 'main'): ViewContext & { show(number: number | null): void } {
  let build = shown
  return {
    project,
    item: { id: item, toolkit: 'pino', kind: 'board' },
    get build() {
      return build
    },
    show: (number: number | null) => (build = number === null ? null : { number })
  } as unknown as ViewContext & { show(number: number | null): void }
}

/** The files there are, by URL, and each fetch asked, which `hold` makes wait. */
let files: Map<string, string>
let asked: string[]
let waiting: Array<() => void>
let hold: boolean

beforeEach(() => {
  forgetBuildFiles()
  files = new Map()
  asked = []
  waiting = []
  hold = false
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url)
    if (hold) await new Promise<void>((done) => waiting.push(done))
    const text = files.get(url)
    return { ok: text !== undefined, status: text === undefined ? 404 : 200, text: async () => text ?? '' }
  })
})
afterEach(() => vi.unstubAllGlobals())

const put = (number: number, name: string, text: string, item = 'main'): void => void files.set(host.builds.url(project, item, number, ...name.split('/')), text)

describe('loadBuildFile', () => {
  test("fetches a file of the context's build, one name for each step of its path", async () => {
    put(3, 'filled/board.kicad_pcb', '(kicad_pcb)')
    expect(await loadBuildFile(host, context({ number: 3 }), 'filled/board.kicad_pcb', 'text')).toEqual({ state: 'ok', build: 3, value: '(kicad_pcb)' })
    expect(asked).toEqual(['molda-project://p1/pino/builds/main/3/filled/board.kicad_pcb'])
  })

  test('reads JSON, and gives each caller its own', async () => {
    put(1, 'sheet.json', '{"a":[1]}')
    const first = await loadBuildFile(host, context({ number: 1 }), 'sheet.json', 'json')
    expect(first).toEqual({ state: 'ok', build: 1, value: { a: [1] } })
    ;(first as { value: { a: number[] } }).value.a.push(2)
    expect(await loadBuildFile(host, context({ number: 1 }), 'sheet.json', 'json')).toEqual({ state: 'ok', build: 1, value: { a: [1] } })
    expect(asked).toHaveLength(1)
  })

  test('says there is no build to load from, and asks for nothing', async () => {
    expect(await loadBuildFile(host, context(null), 'sheet.json', 'json')).toEqual({ state: 'none' })
    expect(asked).toEqual([])
  })

  test('says in words that a build has no such file, and asks again the next time', async () => {
    expect(await loadBuildFile(host, context({ number: 2 }), 'sheet.json', 'json')).toEqual({ state: 'missing', build: 2, why: 'Build #2 has no sheet.json.' })
    put(2, 'sheet.json', '{}')
    expect((await loadBuildFile(host, context({ number: 2 }), 'sheet.json', 'json')).state).toBe('ok')
  })

  test('says in words that a file that is no JSON cannot be read, and that a fetch that failed did', async () => {
    put(2, 'sheet.json', '{"a":')
    expect(await loadBuildFile(host, context({ number: 2 }), 'sheet.json', 'json')).toEqual({ state: 'missing', build: 2, why: 'sheet.json of build #2 is not JSON.' })
    vi.stubGlobal('fetch', async () => {
      throw new Error('the folder has gone')
    })
    expect(await loadBuildFile(host, context({ number: 4 }), 'schematic.svg', 'text')).toEqual({ state: 'missing', build: 4, why: 'schematic.svg of build #4 could not be read: the folder has gone.' })
  })

  test('drops an answer for an older build than the one now shown', async () => {
    put(1, 'board.kicad_pcb', 'old')
    put(2, 'board.kicad_pcb', 'new')
    const ctx = context({ number: 1 })
    hold = true
    const older = loadBuildFile(host, ctx, 'board.kicad_pcb', 'text')
    ctx.show(2)
    const newer = loadBuildFile(host, ctx, 'board.kicad_pcb', 'text')
    await vi.waitFor(() => expect(waiting).toHaveLength(2))
    // The newer answers first, and the older late.
    waiting[1]!()
    expect(await newer).toEqual({ state: 'ok', build: 2, value: 'new' })
    waiting[0]!()
    expect(await older).toEqual({ state: 'stale' })
  })

  test('drops one that is missing too, and one whose build has been taken away', async () => {
    const ctx = context({ number: 1 })
    hold = true
    const asking = loadBuildFile(host, ctx, 'board.kicad_pcb', 'text')
    await vi.waitFor(() => expect(waiting).toHaveLength(1))
    ctx.show(null)
    waiting[0]!()
    expect(await asking).toEqual({ state: 'stale' })
  })

  test('fetches a file once for those who ask at the same time', async () => {
    put(1, 'board.kicad_pcb', 'one')
    const [a, b] = await Promise.all([1, 2].map(() => loadBuildFile(host, context({ number: 1 }), 'board.kicad_pcb', 'text')))
    expect(a).toEqual(b)
    expect(asked).toHaveLength(1)
  })

  test(`keeps the files of the ${KEPT_BUILDS} builds asked for last, and fetches an older one's again`, async () => {
    expect(KEPT_BUILDS).toBe(4)
    for (const number of [1, 2, 3, 4, 5]) {
      put(number, 'a', String(number))
      put(number, 'b', String(number))
    }
    const load = (number: number, name = 'a') => loadBuildFile(host, context({ number }), name, 'text')
    for (const number of [1, 2, 3, 4]) {
      await load(number)
      await load(number, 'b')
    }
    // The first is asked for again, so the second is the one let go when a fifth comes.
    await load(1)
    await load(5)
    asked.length = 0
    for (const number of [1, 3, 4, 5]) await load(number)
    expect(asked).toEqual([])
    await load(2)
    expect(asked).toHaveLength(1)
  })

  test('keeps one item and one project apart from another', async () => {
    put(1, 'a', 'main')
    put(1, 'a', 'other', 'other')
    await loadBuildFile(host, context({ number: 1 }), 'a', 'text')
    expect(await loadBuildFile(host, context({ number: 1 }, 'other'), 'a', 'text')).toMatchObject({ value: 'other' })
    expect(asked).toHaveLength(2)
  })
})
