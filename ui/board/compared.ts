// What one side of Compare marks on its board: the parts the diff says moved, where this build has them, and the words
// that say what the marks are.

import type { ViewContext } from '@molda/sdk/ui'
import { listedWords, movedParts } from '../compare'
import type { BBox } from './geom'
import type { Board } from './parse'
import { boxOfTarget, partOf } from './refs'

export interface ComparedParts {
  /** The parts marked, by designator. */
  parts: string[]
  /** The box of each, in the board file's frame. */
  boxes: BBox[]
  said: string[]
}

export function comparedOnBoard(compare: NonNullable<ViewContext['compare']>, build: number, board: Board): ComparedParts {
  const [from, to] = compare.side === 'from' ? [build, compare.other] : [compare.other, build]
  const between = `between #${from} and #${to}`
  const moved = movedParts(compare.data)
  if (!moved) return { parts: [], boxes: [], said: [`Which parts moved ${between} is not known.`] }

  const there = moved.parts.filter((ref) => partOf(board, ref))
  const lacking = moved.parts.filter((ref) => !partOf(board, ref))
  const said: string[] = []
  if (there.length) said.push(`Marked as moved ${between}: ${listedWords(there)}.`)
  else if (!lacking.length) said.push(`No part moved ${between}.`)
  if (lacking.length) said.push(`${listedWords(lacking)} ${lacking.length === 1 ? 'is' : 'are'} not on this board.`)
  if (moved.truncated) said.push('The list of changes was cut, so more may have moved.')
  const boxes = there.flatMap((ref) => boxOfTarget(board, { kind: 'part', ref }) ?? [])
  return { parts: there, boxes, said }
}
