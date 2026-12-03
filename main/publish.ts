// What pino publishes for the toolkits that depend on it (`host.use('pino')`): a board's nets and parts, read from
// the circuit of its newest good build. A toolkit that uses them declares the shape it needs, as it imports no file of
// pino's.

import type { MainHost, ProjectRef } from '@molda/sdk'
import { itemRef, netRef, newestGood } from './refs'
import type { Circuit, NetKind } from './tools/circuit'
import { circuitIn } from './tools/model'

export interface PinoNet {
  name: string
  /** `<item>/net:<name>`, encoded; null for a net whose ref would be too long. */
  ref: string | null
  kind: NetKind
  /** Each pin on the net, by its part's designator and the pin's number. */
  pins: Array<{ part: string; pin: string }>
}

export interface PinoPart {
  /** The designator, such as `U1`. */
  part: string
  /** `<item>/<designator>`. */
  ref: string | null
  value: string
  /** KiCad's, as `Library:Name`. */
  footprint: string
  /** JLC's part number; '' for a part with none. */
  lcsc: string
  description: string
  /** Not fitted. */
  dnp: boolean
}

/** Each answers null for an item that is no board of pino's, or has no good build whose folder is there. */
export interface PinoApi {
  nets(project: ProjectRef, itemId: string): Promise<PinoNet[] | null>
  parts(project: ProjectRef, itemId: string): Promise<PinoPart[] | null>
}

export function pinoApi(host: Pick<MainHost, 'toolkit' | 'items' | 'builds'>): PinoApi {
  const circuitOfBoard = async (project: ProjectRef, itemId: string): Promise<Circuit | null> => {
    const item = host.items.get(project, itemId)
    if (item?.toolkit !== host.toolkit.id || item.kind !== 'board') return null
    const good = newestGood(host.builds, project, itemId)
    return good && circuitIn(good.out)
  }
  const refOf = (item: string, rest: string): string | null => itemRef(item, rest) ?? null
  return {
    nets: async (project, itemId) =>
      (await circuitOfBoard(project, itemId))?.nets.map(({ name, kind, pins }) => ({
        name,
        ref: refOf(itemId, netRef(name)),
        kind,
        pins: pins.map(([part, pin]) => ({ part, pin }))
      })) ?? null,
    parts: async (project, itemId) =>
      (await circuitOfBoard(project, itemId))?.parts.map(({ ref, value, footprint, lcsc, description = '', dnp }) => ({
        part: ref,
        ref: refOf(itemId, ref),
        value,
        footprint,
        lcsc,
        description,
        dnp
      })) ?? null
  }
}
