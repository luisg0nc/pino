// What one side of Compare marks on its schematic: the parts only its own circuit has, which on the newer side were
// added and on the older removed. The diff's data does not list them, so each side reads both builds' circuit.json.

import type { UiHost, ViewContext } from '@molda/sdk/ui'
import { listedWords, partsOnlyIn } from '../compare'
import { builtNothing, loadBuildFile } from '../files'
import { checkCircuit, type Circuit } from './ink'

export interface ComparedParts {
  change: 'added' | 'removed'
  /** The designators of the parts to mark. */
  parts: string[]
  said: string
}

/** A build's circuit, or why it is not had. */
async function circuitOf(host: UiHost, ctx: ViewContext, build: number): Promise<{ circuit: Circuit } | { why: string }> {
  const asked = { project: ctx.project, item: ctx.item, build: { number: build } }
  const file = await loadBuildFile(host, asked, 'circuit.json', 'json')
  // A build of no board yet has no part.
  if (file.state === 'missing' && (await builtNothing(host, asked))) return { circuit: checkCircuit({ parts: [], nets: [] })! }
  // Not `stale`: what is asked for is the build named, whatever the view shows.
  if (file.state !== 'ok') return { why: file.state === 'missing' ? file.why : `circuit.json of build #${build} was not read.` }
  const circuit = checkCircuit(file.value)
  return circuit ? { circuit } : { why: `circuit.json of build #${build} is not a circuit this view reads.` }
}

export async function comparedOnSheet(host: UiHost, ctx: ViewContext, compare: NonNullable<ViewContext['compare']>, build: number): Promise<ComparedParts> {
  const newer = compare.side === 'to'
  const change = newer ? 'added' : 'removed'
  const when = newer ? `since #${compare.other}` : `in #${compare.other}`
  const [mine, other] = await Promise.all([circuitOf(host, ctx, build), circuitOf(host, ctx, compare.other)])
  const why = 'why' in mine ? mine.why : 'why' in other ? other.why : null
  if (why !== null || !('circuit' in mine) || !('circuit' in other)) {
    return { change, parts: [], said: `Which parts were ${change} ${when} is not known. ${why}` }
  }
  const parts = partsOnlyIn(mine.circuit, other.circuit)
  const said = parts.length ? `${newer ? 'Added' : 'Removed'} ${when}: ${listedWords(parts)}.` : `No part was ${change} ${when}.`
  return { change, parts, said }
}
