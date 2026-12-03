// What pino adds to each prompt: how each board's newest build ended, and where its routing stands. The words come from
// pino's app/src/main/domain.ts. The app says for itself which builds ended since the last prompt, with their
// problems, which still run, how a job ended and what the person looks at, so none of that is said again here.

import type { BuildRecord, MainHost, ProjectRef } from '@molda/sdk'
import type { BoardData } from './kind'
import { holdsNoBoard } from './refs'

/** The most characters of all that is said, and of one board's verdict. */
export const PROMPT_LIMIT = 1200
const VERDICT_LIMIT = 180
const MOST_BOARDS = 5
/** All the app keeps of an item. */
const MOST_RECORDS = 500
/** The label of the job `routing.ts` runs. */
const ROUTING = 'Routing'

export type PromptHost = {
  toolkit: Pick<MainHost['toolkit'], 'id'>
  items: Pick<MainHost['items'], 'list'>
  builds: Pick<MainHost['builds'], 'latest'>
  jobs: Pick<MainHost['jobs'], 'state'>
}

const cut = (text: string, most: number): string => (text.length <= most ? text : `${text.slice(0, most - 1)}…`)

/** Where the copper stood when `record` was built, or where the route that runs now is; null with nothing to say. */
function routingLine(host: PromptHost, project: ProjectRef, item: string, record: BuildRecord): string | null {
  const job = host.jobs.state(project, item)
  if (job?.label === ROUTING) {
    // A step's line, or a net's: `net 3 of 14: VBUS (signals)`.
    const last = job.lines.at(-1)
    return last === undefined ? 'Routing: running.' : cut(`Routing: running, ${last}.`, VERDICT_LIMIT)
  }
  const routing = (record.data as BoardData | undefined)?.routing
  if (routing?.state === 'current') return `Routing: current, r${routing.number}.`
  if (routing?.state === 'stale') return cut(`Routing: stale (${(routing.stale_because ?? []).join(', ')}), copper from r${routing.number}.`, VERDICT_LIMIT)
  // The record is of the time it was built: that route has ended since, or was another run's of the app.
  if (routing?.state === 'running') return `Routing: a route ran while #${record.number} was built; route with status says where it stands.`
  return null
}

/** The lines of one board; none before its first build. */
function boardLines(host: PromptHost, project: ProjectRef, item: string): string[] {
  const records = host.builds.latest(project, item, MOST_RECORDS)
  const newest = records[0]
  if (!newest) return []
  const good = records.find((record) => record.status === 'ok')
  const verdict = `${item}: ${cut(newest.verdict, VERDICT_LIMIT)}`
  // With no board yet there is nothing the tools read, and no routing.
  if (!good || holdsNoBoard(good)) return [verdict]
  const read = good === newest ? verdict : `${verdict}. The tools read #${good.number}.`
  const routing = routingLine(host, project, item, good)
  return routing === null ? [read] : [read, routing]
}

/** The lines of a prompt about the project's boards, the first `MOST_BOARDS` with a build; '' for none. */
export function boardsPrompt(host: PromptHost, project: ProjectRef): string {
  const boards = host.items
    .list(project)
    .filter((one) => one.toolkit === host.toolkit.id && one.kind === 'board')
    .map((one) => boardLines(host, project, one.id))
    .filter((lines) => lines.length)
  const left = boards.length - MOST_BOARDS
  const more = left > 0 ? [`And ${left} more board${left === 1 ? '' : 's'}: check says how each stands.`] : []
  return cut([...boards.slice(0, MOST_BOARDS).flat(), ...more].join('\n'), PROMPT_LIMIT)
}
