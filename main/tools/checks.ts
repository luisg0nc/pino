// A build's findings by its checks, each with its word: pino's rows, as far as `check` says them.

import type { Finding } from '../kind'

interface Row {
  label: string
  sources: string[]
  /** Which of the sources' findings are this row's, by code. */
  codes?: RegExp
  /** Not said while it has nothing to say. */
  quiet?: boolean
  /** kicad-cli's step that this check is, when it is one. */
  step?: string
  /** A check of a route: it has run on this board only while its route is current. */
  ofRoute?: boolean
}

const ROWS: readonly Row[] = [
  { label: 'Electrical rules', sources: ['erc'], step: 'erc' },
  { label: 'Connections, by part and pin', sources: ['netlist', 'expect', 'pads'] },
  { label: 'Board matches the schematic', sources: ['drc'], codes: /^parity_/, step: 'drc' },
  { label: 'Design rules', sources: ['drc'], codes: /^(?!parity_)/, step: 'drc' },
  { label: 'Courtyards, fit in outline', sources: ['courtyard', 'fit'] },
  { label: 'Placement', sources: ['placement'] },
  { label: 'Reads left to right', sources: ['lint'] },
  { label: 'Parts at JLC', sources: ['parts'] },
  { label: 'Copper', sources: ['copper'], ofRoute: true },
  { label: 'Routing', sources: ['route', 'router'], ofRoute: true },
  { label: 'Release', sources: ['release'], quiet: true },
  { label: '3D models', sources: ['model3d'], quiet: true },
  { label: 'Engine', sources: ['kernel', 'board.py'], quiet: true }
]

/** The row a finding is in: one from a source no row names is the engine's, so that none is left out. */
function rowOf(f: Finding): number {
  const at = ROWS.findIndex((row) => row.sources.includes(f.source) && (!row.codes || row.codes.test(f.code)))
  return at < 0 ? ROWS.length - 1 : at
}

export interface Checked {
  failed: boolean
  routed: boolean
  findings: readonly Finding[]
}

/** Whether the build left a check out: it failed, kicad-cli was missing or failed at its step, or nothing is routed. */
function skipped({ failed, routed, findings }: Checked, row: Row): boolean {
  if (failed) return true
  if (row.ofRoute) return !routed
  if (!row.step) return false
  return findings.some(
    (f) => f.source === 'kernel' && (f.code === 'kicad_cli_missing' || (f.code === 'kicad_cli_failed' && f.message.includes(`kicad-cli ${row.step} failed`)))
  )
}

/** One line for each check: `Design rules: warn`. */
export function checkLines(checked: Checked): string[] {
  const held: Finding[][] = ROWS.map(() => [])
  for (const f of checked.findings) held[rowOf(f)].push(f)
  return ROWS.flatMap((row, at) => {
    if (row.quiet && !held[at].length) return []
    const has = (severity: Finding['severity']): boolean => held[at].some((f) => f.severity === severity)
    const word = skipped(checked, row) && !has('error') ? 'not run' : has('error') ? 'fail' : has('warning') ? 'warn' : has('info') ? 'note' : 'pass'
    return [`${row.label}: ${word}`]
  })
}
