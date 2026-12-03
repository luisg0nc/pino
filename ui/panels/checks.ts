// The Checks panel: the problems of the build on show, by severity, each with the number the app gives it. A press goes
// where the problem is.

import type { BuildProblem } from '@molda/sdk'
import type { UiHost, ViewContext } from '@molda/sdk/ui'
import { builtNothing, NOTHING_BUILT } from '../files'
import { frame, NO_BUILD, node, pressable, quiet } from './dom'

/** What a build's record keeps of its problems, at most. */
const MOST_KEPT = 100

type Severity = NonNullable<BuildProblem['severity']>

const GROUPS: ReadonlyArray<[severity: Severity, words: string]> = [
  ['error', 'Errors'],
  ['warning', 'Warnings'],
  ['info', 'Notes']
]

const words = (e: unknown): string => (e instanceof Error ? e.message : String(e))

function mount(host: UiHost, el: HTMLElement, ctx: ViewContext): () => void {
  const panel = frame(el)
  let mounted = true
  /** Each load and each press counts it up: an answer to an earlier one is let be. */
  let turn = 0

  function list(build: number, problems: BuildProblem[]): void {
    if (!problems.length) return panel.draw(quiet(el, `Build #${build} has no problems.`))
    /** Why the last press showed nothing. */
    const refused = node(el, 'p', 'pino-warning')
    refused.setAttribute('role', 'status')

    async function show(number: number, problem: BuildProblem): Promise<void> {
      refused.textContent = ''
      const mine = ++turn
      try {
        // A problem with a place goes to its view. One with a ref alone is selected on the board. The app takes a
        // number as one of the newest build's, so the list's build is named: it refuses where a newer one has come.
        await host.show({ view: problem.at ? ctx.item.id : `${ctx.item.id}/board`, problem: number, build })
      } catch (e) {
        if (mounted && mine === turn) refused.textContent = words(e)
      }
    }

    const line = (problem: BuildProblem, number: number): HTMLElement => {
      const inside = [node(el, 'span', 'pino-name pino-mono', String(number)), node(el, 'span', '', problem.message)]
      // The app shows only what says where it is, and in Compare a press would leave the comparison.
      return (problem.at || problem.ref) && !ctx.compare
        ? pressable(el, 'molda-button molda-button-quiet pino-problem', () => void show(number, problem), ...inside)
        : node(el, 'p', 'pino-problem', ...inside)
    }

    const numbered = problems.map((problem, at) => ({ problem, number: at + 1 }))
    const groups = GROUPS.flatMap(([severity, name]) => {
      const mine = numbered.filter(({ problem }) => (problem.severity ?? 'error') === severity)
      if (!mine.length) return []
      return [
        node(el, 'h4', `pino-heading pino-${severity}`, `${name}: ${mine.length}`),
        node(el, 'ul', '', ...mine.map(({ problem, number }) => node(el, 'li', '', line(problem, number))))
      ]
    })
    const full = problems.length >= MOST_KEPT ? [quiet(el, `A build keeps its first ${MOST_KEPT} problems.`)] : []
    panel.draw(refused, ...groups, ...full)
  }

  async function load(): Promise<void> {
    const mine = ++turn
    const build = ctx.build?.number
    if (build === undefined) return panel.draw(quiet(el, NO_BUILD))
    panel.draw(quiet(el, 'Reading the problems.'))
    try {
      const problems = await host.builds.problems(ctx.project, ctx.item.id, build)
      const nothing = !problems.length && (await builtNothing(host, ctx))
      if (!mounted || mine !== turn) return
      if (nothing) panel.draw(quiet(el, NOTHING_BUILT))
      else list(build, problems)
    } catch (e) {
      if (mounted && mine === turn) panel.draw(quiet(el, words(e)))
    }
  }

  const off = ctx.onBuild(() => void load())
  void load()
  return () => {
    mounted = false
    off()
    panel.unmount()
  }
}

export const checksPanel = (host: UiHost): Parameters<UiHost['panels']['register']>[2] => ({
  mount: (el, ctx) => mount(host, el, ctx)
})
