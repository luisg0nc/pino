// What the views mark in Compare, where each side draws its own build: the parts that moved, which the data of the
// kind's `diff` names (`main/diff.ts`), and the parts only one side's circuit has, which that data does not list. Pure.

import type { Circuit } from './sheet/ink'

/** The most parts named in one line. */
const MOST_NAMED = 8

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The designators of the parts the diff says moved, each once; null for data that is not the diff's. */
export function movedParts(data: unknown): { parts: string[]; truncated: boolean } | null {
  if (!isRecord(data) || !Array.isArray(data.moved)) return null
  const parts = data.moved.flatMap((one) => (isRecord(one) && typeof one.part === 'string' && one.part ? [one.part] : []))
  return { parts: [...new Set(parts)], truncated: data.truncated === true }
}

/** The designators of the parts `mine` has and `other` lacks. */
export function partsOnlyIn(mine: Circuit, other: Circuit): string[] {
  const there = new Set(other.parts.map((p) => p.ref))
  return mine.parts.map((p) => p.ref).filter((ref) => !there.has(ref))
}

export function listedWords(parts: readonly string[]): string {
  const more = parts.length - MOST_NAMED
  return parts.slice(0, MOST_NAMED).join(', ') + (more > 0 ? ` and ${more} more` : '')
}
