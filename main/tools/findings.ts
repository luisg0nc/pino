// A finding in one line, with its place and what it names as refs of its board.

import type { Finding } from '../kind'
import { netRefOf, partRef } from './boards'
import { at } from './board/coords'

export function findingLine(item: string, f: Finding): string {
  const placed = f.at?.x !== undefined && f.at.y !== undefined ? at({ x: f.at.x, y: f.at.y }) : null
  const place =
    f.at?.space === 'board' && placed
      ? `at ${placed} mm`
      : f.at?.space === 'sheet' && placed
        ? `sheet ${placed} mm`
        : f.at?.file
          ? `${f.at.file}${f.at.line ? ` line ${f.at.line}` : ''}`
          : null
  const refs = f.refs?.length ? f.refs.map((ref) => partRef(item, ref) ?? ref) : (f.nets ?? []).map((net) => netRefOf(item, net))
  return [`[${f.severity}] ${f.source} ${f.code}`, f.message, place, refs.join(', ')].filter(Boolean).join(' · ')
}
