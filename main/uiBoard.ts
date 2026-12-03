// What pino's Board view needs of the main side: where a build's routed copper is kept, which only the build's record
// says, and the options `look` may pass to the view's `capture`. The routed board itself is read by the view, from the
// project's storage.

import { posix } from 'node:path'
import type { MainHost, ProjectRef } from '@molda/sdk'
import { z } from 'zod'
import type { BoardData } from './kind'

/** The copper a build has from a route: the route's number, and its folder in pino's storage, one name for each step. */
export interface BuildRoute {
  number: number
  folder: string[]
}

type Host = Pick<MainHost, 'toolkit' | 'ui' | 'views' | 'items' | 'builds'>

/** The name the engine gives a route's folder: its key. */
const KEY = /^[A-Za-z0-9_-]+$/

/** Of a record's data, which is read from a file in the project: only a current route's copper is the build's. */
function routeOf(item: string, data: unknown): BuildRoute | null {
  const routing = (data as BoardData | null | undefined)?.routing
  if (routing?.state !== 'current' || typeof routing.route !== 'string' || typeof routing.number !== 'number') return null
  const key = posix.basename(routing.route)
  return KEY.test(key) && routing.route === `routes/${item}/${key}` ? { number: routing.number, folder: ['routes', item, key] } : null
}

function buildRoute(host: Host, body: unknown, project: ProjectRef | null): BuildRoute | null {
  const { item, build } = (body ?? {}) as Record<string, unknown>
  if (typeof item !== 'string' || typeof build !== 'number') throw new Error('board.route takes an item and a build')
  const found = project && host.items.get(project, item)
  if (!project || found?.toolkit !== host.toolkit.id || found.kind !== 'board') return null
  const record = host.builds.latest(project, item, Number.MAX_SAFE_INTEGER).find((one) => one.number === build)
  return record ? routeOf(item, record.data) : null
}

export function boardUi(host: Host): void {
  host.ui.handle('board.route', (body, { project }) => buildRoute(host, body, project))
  host.views.captureOptions('board', 'board', {
    layer: z.string().max(20).optional().describe('The copper layer on top, such as F.Cu or B.Cu.'),
    net: z.string().max(200).optional().describe('A net to mark, by its name, such as GND.'),
    ref: z.string().max(200).optional().describe('A part, pad or net of the board to frame and mark, such as <item>/U1.'),
    ratsnest: z.boolean().optional().describe('Whether the connections still open are drawn.')
  })
}
