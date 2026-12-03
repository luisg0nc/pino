// A thing on the board by the name a person or Claude writes for it, or why there is none, with the nearest names.

import { type Name, readings } from '../refs'
import type { Board } from './board/board'
import { naturalCompare } from './board/nets'
import type { Target } from './board/refs'
import type { Circuit } from './circuit'

type Refused = { error: string }

/** How many letters two names are apart. */
function apart(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}

/** The names most like the one asked for: those that begin with its letters first. */
export function nearest(asked: string, names: readonly string[]): string {
  const letters = /^[A-Za-z]*/.exec(asked)![0].toUpperCase()
  const score = (n: string): number => (/^[A-Za-z]*/.exec(n)![0].toUpperCase() === letters ? 0 : 100) + apart(asked.toUpperCase(), n.toUpperCase())
  return [...names].sort((a, b) => score(a) - score(b) || naturalCompare(a, b)).slice(0, 3).join(', ')
}

export const netNames = (board: Board, circuit: Circuit | null): string[] => [...new Set([...board.nets, ...(circuit?.nets.map((n) => n.name) ?? [])])]

const noNet = (asked: string, names: readonly string[]): Refused => ({ error: `No net ${asked}. Nearest: ${nearest(asked, names)}` })

/** The net a name means: its own, or written `net:<name>`. */
export function netNamed(board: Board, circuit: Circuit | null, name: Name): string | Refused {
  const names = netNames(board, circuit)
  const asked = readings(name).flatMap((reading) => (reading.startsWith('net:') ? [reading, reading.slice(4)] : [reading]))
  const found = asked.find((one) => names.includes(one))
  if (found !== undefined) return found
  return noNet(asked[0].replace(/^net:/, ''), names)
}

/** One reading of a name. */
function targetOf(board: Board, circuit: Circuit | null, asked: string): Target | Refused {
  const parts = board.footprints.map((f) => f.ref)
  const nets = netNames(board, circuit)
  const kind = /^(net|track|via):([\s\S]+)$/.exec(asked)
  if (kind?.[1] === 'net') return nets.includes(kind[2]) ? { kind: 'net', name: kind[2] } : noNet(kind[2], nets)
  if (kind) {
    const what = kind[1] as 'track' | 'via'
    const there = (what === 'track' ? board.tracks : board.vias).some((x) => x.uuid === kind[2])
    return there ? { kind: what, uuid: kind[2] } : { error: `No ${what} ${kind[2]} on this board.` }
  }
  if (parts.includes(asked)) return { kind: 'part', ref: asked }
  if (nets.includes(asked)) return { kind: 'net', name: asked }
  const pad = /^([^.]+)\.(.+)$/.exec(asked)
  if (pad && parts.includes(pad[1])) {
    const numbers = [...new Set(board.footprints.find((f) => f.ref === pad[1])!.pads.map((p) => p.number).filter(Boolean))].sort(naturalCompare)
    return numbers.includes(pad[2]) ? { kind: 'pad', ref: pad[1], number: pad[2] } : { error: `${pad[1]} has no pad ${pad[2]}. Its pads: ${numbers.slice(0, 40).join(', ')}` }
  }
  return { error: `No part ${pad?.[1] ?? asked}. Nearest: ${nearest(pad?.[1] ?? asked, parts)}` }
}

export function targetNamed(board: Board, circuit: Circuit | null, name: Name): Target | Refused {
  const tried = readings(name).map((reading) => targetOf(board, circuit, reading))
  return tried.find((one) => !('error' in one)) ?? tried[0]
}
