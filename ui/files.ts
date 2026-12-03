// The one way the views and panels load a file of a build: from the folder of the build the context shows, kept for
// the next that asks, and never handed over once the view shows another build, so that an older answer that comes
// late never draws over a newer one.

import type { UiHost, ViewContext } from '@molda/sdk/ui'

/** How a file of a build came out. */
export type BuildFile<T> =
  | { state: 'ok'; build: number; value: T }
  /** The build has no such file, or it cannot be read: `why` says so in a sentence. */
  | { state: 'missing'; build: number; why: string }
  /** There is no build to load from. */
  | { state: 'none' }
  /** The view shows another build by now: draw nothing of this answer. The load of the one now shown is what draws. */
  | { state: 'stale' }

/** Of the builds asked for last, this many have their files kept: what Compare shows, and the ones just before. */
export const KEPT_BUILDS = 4

type Read = { text: string } | { why: string }

/** By build, the least lately asked first; and in each, each file by its name. A build's folder does not change. */
const kept = new Map<string, Map<string, Promise<Read>>>()

/** Lets every file go. */
export function forgetBuildFiles(): void {
  kept.clear()
}

/** The files held of a build, which is now the one asked for last. */
function filesOf(key: string): Map<string, Promise<Read>> {
  const files = kept.get(key) ?? new Map<string, Promise<Read>>()
  kept.delete(key)
  kept.set(key, files)
  while (kept.size > KEPT_BUILDS) kept.delete(kept.keys().next().value!)
  return files
}

const words = (e: unknown): string => (e instanceof Error ? e.message : String(e))

async function read(url: string, name: string, build: number): Promise<Read> {
  const unread = (why: string): Read => ({ why: `${name} of build #${build} could not be read: ${why}.` })
  try {
    const answer = await fetch(url)
    if (answer.status === 404) return { why: `Build #${build} has no ${name}.` }
    if (!answer.ok) return unread(`status ${answer.status}`)
    return { text: await answer.text() }
  } catch (e) {
    return unread(words(e))
  }
}

/** The text of a file of a build, fetched once for all who ask. One that was not had is asked for again next time. */
function textOf(key: string, name: string, url: string, build: number): Promise<Read> {
  const files = filesOf(key)
  let file = files.get(name)
  if (!file) {
    file = read(url, name, build)
    files.set(name, file)
    const asked = file
    void asked.then((result) => {
      if ('why' in result && files.get(name) === asked) files.delete(name)
    })
  }
  return file
}

/** What is said of a build of a board.py with no board in it yet. */
export const NOTHING_BUILT = 'Nothing built yet.'

/**
 * Whether the build the context shows made nothing, as its result.json says (`empty`): such a build wrote that file
 * alone, and no other is missing from it. False too where the result cannot be read, or the view has moved on.
 */
export async function builtNothing(host: UiHost, ctx: Asking): Promise<boolean> {
  const result = await loadBuildFile(host, ctx, 'result.json', 'json')
  return result.state === 'ok' && (result.value as { empty?: unknown } | null)?.empty === true
}

/** What is read of a view's context here. In Compare one that names the other side's build asks for that build's files. */
type Asking = Pick<ViewContext, 'project' | 'item' | 'build'>

/**
 * A file of the build `ctx.build` names now, `name` as its path in the build's folder, such as `filled/board.kicad_pcb`.
 * With `'json'` each caller gets a value of its own. It does not reject for a file that is not there.
 */
export function loadBuildFile(host: UiHost, ctx: Asking, name: string, as: 'text'): Promise<BuildFile<string>>
export function loadBuildFile(host: UiHost, ctx: Asking, name: string, as: 'json'): Promise<BuildFile<unknown>>
export async function loadBuildFile(host: UiHost, ctx: Asking, name: string, as: 'text' | 'json'): Promise<BuildFile<unknown>> {
  const build = ctx.build?.number
  if (build === undefined) return { state: 'none' }
  const url = host.builds.url(ctx.project, ctx.item.id, build, ...name.split('/'))
  const result = await textOf(`${ctx.project.id}/${ctx.item.id}/${build}`, name, url, build)
  if (ctx.build?.number !== build) return { state: 'stale' }
  if ('why' in result) return { state: 'missing', build, why: result.why }
  if (as === 'text') return { state: 'ok', build, value: result.text }
  try {
    return { state: 'ok', build, value: JSON.parse(result.text) as unknown }
  } catch {
    return { state: 'missing', build, why: `${name} of build #${build} is not JSON.` }
  }
}
