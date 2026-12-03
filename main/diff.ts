// What changed between two builds of a board, as the app's Compare and the agent's `compare` say it: the engine's
// lines about the circuit and the layout, which it caps as pino did (50 of each, the rest counted), and in `data` the
// parts that moved and the nets that changed, for the board's views. The engine compares the two builds' own boards,
// whose copper is only what board.py keeps: a route's tracks are in no build's folder.

import type { KindDef } from '@molda/sdk'
import type { EngineClient } from './client'
import { itemRef, netRef } from './refs'

/** Less than the app gives a `diff` (30 s), so that these words of a timeout come first. */
const DIFF_REQUEST_MS = 25_000
export const NO_CHANGE = 'Nothing changed in the circuit or the layout.'

/** Where a part stands: millimetres from the outline's centre, y up; degrees; and which side. */
export interface PartPose {
  x: number
  y: number
  rot: number
  back: boolean
}

/** What a view is handed in Compare (`ViewContext.compare.data`). */
export interface BoardChanges {
  /** The parts both builds have that were moved, turned or put on the other side. */
  moved: Array<{ part: string; ref?: string; from: PartPose; to: PartPose }>
  /**
   * The nets whose connections differ, by part and pin: a net renamed and no more is none. `name` is the newer build's
   * (a removed net's the older's), `was` the older name of a changed net that was renamed too. A net has no `ref` when
   * its ref would be too long.
   */
  nets: Array<{
    name: string
    was?: string
    ref?: string
    change: 'added' | 'removed' | 'changed'
    gains: Array<[part: string, pin: string]>
    loses: Array<[part: string, pin: string]>
  }>
  /** The engine cut a list. */
  truncated: boolean
}

/** What the engine answers a `diff` with. */
interface Reply {
  changes?: { circuit?: unknown; layout?: unknown }
  data?: {
    moved: Array<{ ref: string; from: PartPose; to: PartPose }>
    nets: Array<Omit<BoardChanges['nets'][number], 'ref'>>
    truncated: boolean
  }
}

const isLines = (value: unknown): value is string[] => Array.isArray(value) && value.every((line) => typeof line === 'string')
const withRef = <T extends object>(one: T, ref: string | undefined): T & { ref?: string } => (ref === undefined ? one : { ...one, ref })

/** The kind's `diff`. `engine` is not the builder's: a request that is cancelled or late ends its engine. */
export function boardDiff(engine: Pick<EngineClient, 'request'>): NonNullable<KindDef['diff']> {
  return async (item, from, to, { signal }) => {
    const { changes, data } = await engine.request<Reply>('diff', { from: from.out, to: to.out }, { signal, timeoutMs: DIFF_REQUEST_MS })
    const circuit = changes?.circuit
    const layout = changes?.layout
    if (!isLines(circuit) || !isLines(layout) || !Array.isArray(data?.moved) || !Array.isArray(data.nets)) {
      throw new Error("pino's engine gave no list of changes")
    }
    const lines = [...circuit, ...layout]
    const found: BoardChanges = {
      moved: data.moved.map(({ ref, ...poses }) => withRef({ part: ref, ...poses }, itemRef(item.id, ref))),
      nets: data.nets.map((net) => withRef(net, itemRef(item.id, netRef(net.name)))),
      truncated: data.truncated === true
    }
    return { lines: lines.length ? lines : [NO_CHANGE], data: found }
  }
}
