// Which board a tool is asked about, and its newest good build. A name may be pino's own (`U1`, `net:VBUS`) or a ref
// in the app's form (`ctl/U1`), whose item says the board.

import type { BuildRecord, ItemInfo, MainHost, ProjectRef } from '@molda/sdk'
import { holdsNoBoard, itemRef, type Name, netRef, splitRef } from '../refs'

/** How far back the newest good build is looked for: as many records as the app keeps. */
const MOST_RECORDS = 500

/** What of the app is asked which board is meant. */
export interface BoardsHost {
  toolkit: Pick<MainHost['toolkit'], 'id'>
  items: Pick<MainHost['items'], 'list'>
}

export type Picked = { board: ItemInfo; names: Array<Name | undefined> } | { error: string }

/**
 * The board a call is about: the one `item` or a ref among `written` names, else the project's only one. What is
 * before a `/` is a board only when it is one's id, so that a net with a `/` in its name stays whole.
 */
export function pickBoard(host: BoardsHost, project: ProjectRef, item: string | undefined, written: Array<string | undefined> = []): Picked {
  const boards = host.items.list(project).filter((one) => one.toolkit === host.toolkit.id && one.kind === 'board')
  const ids = boards.map((one) => one.id)
  const named = new Set<string>(item === undefined ? [] : [item])
  const names = written.map((value): Name | undefined => {
    if (value === undefined) return undefined
    const trimmed = value.trim()
    const { item: before, rest } = splitRef(trimmed)
    if (before === undefined || !ids.includes(before)) return { rest: trimmed, asRef: false }
    named.add(before)
    return { rest, asRef: true }
  })
  const there = !ids.length ? 'This project has no pino board yet.' : `The boards: ${ids.join(', ')}.`
  if (item !== undefined && !ids.includes(item)) return { error: `${item} is not a pino board. ${there}` }
  if (named.size > 1) return { error: `${[...named].join(' and ')} are two boards: ask about one at a time.` }
  const id = [...named][0] ?? (ids.length === 1 ? ids[0] : undefined)
  const board = boards.find((one) => one.id === id)
  if (board) return { board, names }
  if (!ids.length) return { error: there }
  return { error: `This project has more than one board: ${ids.join(', ')}. Say which with item, or write a ref such as ${ids[0]}/U1.` }
}

/** A part, pad or net of a board as a ref; null for a name a ref cannot hold. */
export const partRef = (item: string, name: string): string | null => (/\s/.test(name) ? null : `${item}/${name}`)
/** A net's ref; for a net that has none, its ref being too long, `net:<name>` whole, which the tools take too. */
export const netRefOf = (item: string, name: string): string => itemRef(item, netRef(name)) ?? `net:${name}`

export interface Drawn {
  /** The newest good build, and its folder. */
  good: BuildRecord
  out: string
  /** The newest build, which is `good` unless it failed. */
  newest: BuildRecord
}

/** Why there is no build of a board to read: none was made, or the newest made holds no board yet. */
export function noBuild(host: { builds: Pick<MainHost['builds'], 'latest'> }, project: ProjectRef, id: string): string {
  const good = host.builds.latest(project, id, MOST_RECORDS).find((record) => record.status === 'ok')
  return good && holdsNoBoard(good) ? `${id} has no board yet: board.py has no parts and no outline.` : `${id} has no build to check yet.`
}

export function drawn(host: { builds: Pick<MainHost['builds'], 'latest' | 'out'> }, project: ProjectRef, id: string): Drawn | null {
  const records = host.builds.latest(project, id, MOST_RECORDS)
  const good = records.find((record) => record.status === 'ok')
  const out = good && !holdsNoBoard(good) ? host.builds.out(project, id, good.number) : null
  return good && out !== null ? { good, out, newest: records[0] } : null
}

/** What to say when what a tool read is not of the newest save. */
export function newerNote(host: MainHost, project: ProjectRef, id: string, { good, newest }: Drawn): string | undefined {
  const { status } = host.builds.state(project, id)
  if (status === 'pending' || status === 'building') return `A newer build is on its way (build_wait waits for it): this is of #${good.number}.`
  return newest.number === good.number ? undefined : `#${newest.number} failed: this is of #${good.number}.`
}
