// What Claude reads of a board: the checks, numbers from the board file, the nets, and what copper joins. All of it is
// of the newest good build, in pino's board frame, and capped. From pino's tools, in its words.

import type { MainHost, ProjectRef, ToolDef, ToolReply } from '@molda/sdk'
import { z } from 'zod'
import type { Finding } from '../kind'
import { type Name } from '../refs'
import { type Drawn, drawn, netRefOf, newerNote, noBuild, partRef, pickBoard } from './boards'
import type { Board } from './board/board'
import { at, mm, toKicad } from './board/coords'
import { measure, type Measure } from './board/measure'
import { copperGroups, naturalCompare } from './board/nets'
import { centreOf, netMembers, type Target } from './board/refs'
import { checkLines } from './checks'
import type { Circuit, Placement } from './circuit'
import { findingLine } from './findings'
import { boardOf, circuitIn, dataOf, placementIn, resultOf, routeFindings, routingOf, type Result } from './model'
import { capped, refused, text } from './reply'
import { netNamed, nearest, netNames, targetNamed } from './target'

const NEAR_MM = 3

/** What a release said of the build of a board, for `check` to list while that build is the newest good one. */
export type Released = (project: ProjectRef, item: string, build: number) => Promise<Finding[]>

const ITEM = z.string().optional().describe("The board's item id; needed only in a project with more than one board, when no name says it.")

/** A board a call is about, with its newest good build. */
interface OnBoard {
  id: string
  shown: Drawn
  names: Array<Name | undefined>
  note: string | undefined
}

async function onBoard(
  host: MainHost,
  project: ProjectRef,
  item: string | undefined,
  written: Array<string | undefined>,
  run: (on: OnBoard) => Promise<ToolReply>
): Promise<ToolReply> {
  const picked = pickBoard(host, project, item, written)
  if ('error' in picked) return refused(picked.error)
  const { id } = picked.board
  const shown = drawn(host, project, id)
  if (!shown) return refused(noBuild(host, project, id))
  return run({ id, shown, names: picked.names, note: newerNote(host, project, id, shown) })
}

/** The board and the circuit of a build, as the tools that measure and follow it read them. */
interface Model {
  id: string
  number: number
  out: string
  board: Board
  circuit: Circuit | null
  /** `(route r3)` while the copper on the board is a route's. */
  route: string
}

async function modelOf(host: MainHost, project: ProjectRef, { id, shown }: OnBoard): Promise<Model> {
  const { good, out } = shown
  const { board, routed } = await boardOf(await host.storage.dir(project), good, out)
  return { id, number: good.number, out, board, circuit: await circuitIn(out), route: routed ? ` (route r${routingOf(good)?.number})` : '' }
}

function isNear(f: Finding, board: Board, target: Target): boolean {
  if ((target.kind === 'part' || target.kind === 'pad') && f.refs?.includes(target.ref)) return true
  if (target.kind === 'net') return f.nets?.includes(target.name) ?? false
  const centre = centreOf(board, target)
  return !!centre && f.at?.space === 'board' && f.at.x !== undefined && f.at.y !== undefined && Math.hypot(f.at.x - centre.x, f.at.y - centre.y) <= NEAR_MM
}

const pinWords = (m: { ref: string; number: string; pin: string }): string => `${m.ref}.${m.number}${m.pin ? ` ${m.pin}` : ''}`
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

function netsAnswer(model: Model, net: Name | undefined, part: Name | undefined, note: string | undefined): ToolReply {
  const { id, board, circuit } = model
  const kindOf = (name: string): string => circuit?.nets.find((n) => n.name === name)?.kind ?? 'signal'
  if (net !== undefined) {
    const name = netNamed(board, circuit, net)
    if (typeof name !== 'string') return refused(name.error)
    const members = netMembers(board, circuit, name)
    return text(`net ${name} (${kindOf(name)}, ${netRefOf(id, name)}), ${plural(members.length, 'pin')}: ${members.map(pinWords).join(', ')}`, note)
  }
  if (part !== undefined) {
    const found = circuit?.parts.find((p) => p.ref === part.rest)
    if (!found) return refused(`No part ${part.rest}. Nearest: ${nearest(part.rest, circuit?.parts.map((p) => p.ref) ?? [])}`)
    const netAt = (number: string): string => circuit!.nets.find((n) => n.pins.some(([r, p]) => r === found.ref && p === number))?.name ?? 'not connected'
    const lines = found.pins.map((p) => `${pinWords({ ref: found.ref, number: p.number, pin: p.name === '~' || p.name === p.number ? '' : p.name })}: ${netAt(p.number)}`)
    return text([`${found.ref} ${found.value} (${partRef(id, found.ref) ?? ''}), ${plural(found.pins.length, 'pin')}:`, ...lines].join('\n'), note)
  }
  const all = netNames(board, circuit).sort(naturalCompare)
  return text(all.map((name) => `${name} (${kindOf(name)}): ${plural(netMembers(board, circuit, name).length, 'pin')} · ${netRefOf(id, name)}`).join('\n'), note)
}

function traceAnswer({ id, board, circuit }: Model, pin: Name, note: string | undefined): ToolReply {
  const target = targetNamed(board, circuit, pin)
  if ('error' in target) return refused(target.error)
  if (target.kind !== 'pad') return refused('trace follows a pin: write it as U1.3.')
  const name =
    circuit?.nets.find((n) => n.pins.some(([r, p]) => r === target.ref && p === target.number))?.name ??
    board.footprints.find((f) => f.ref === target.ref)?.pads.find((p) => p.number === target.number)?.net
  const label = (ref: string, number: string): string => {
    const found = circuit?.parts.find((p) => p.ref === ref)?.pins.find((p) => p.number === number)?.name ?? ''
    return pinWords({ ref, number, pin: found === '~' || found === number ? '' : found })
  }
  const asked = `${label(target.ref, target.number)} (${partRef(id, `${target.ref}.${target.number}`) ?? ''})`
  if (!name) return text(`${asked} is not connected to any net.`, note)
  const others = netMembers(board, circuit, name).filter((m) => !(m.ref === target.ref && m.number === target.number))
  const groups = copperGroups(board, name).filter((g) => g.pads.length)
  const said = groups.map((g) => {
    if (g.pads.length === 1) return `${g.pads[0]} not joined yet`
    const by = g.tracks || g.vias ? [g.tracks && plural(g.tracks, 'track'), g.vias && plural(g.vias, 'via')].filter(Boolean).join(', ') : 'a pour'
    return `${g.pads.join(', ')} joined by ${by}`
  })
  return text(
    [
      `${asked} is on net ${name} (${netRefOf(id, name)}) with ${plural(others.length, 'other pin')}: ${others.map(pinWords).join(', ') || 'none'}.`,
      `${plural(groups.length, 'group')}: ${said.join('; ')}.`
    ].join('\n'),
    note
  )
}

function ratsnestAnswer({ id, number, board }: Model, score: Result['placement'], placement: Placement | null, note: string | undefined): ToolReply {
  if (!score) return refused('This build has no placement score.')
  /** The pad of the net nearest a point of the ratsnest. */
  const padAt = (net: string, point: [number, number]): string => {
    const where = toKicad({ x: point[0], y: point[1] })
    const pads = board.footprints.flatMap((f) =>
      f.pads.filter((p) => p.net === net).map((p) => ({ name: `${f.ref}.${p.number}`, away: Math.hypot(p.center.x - where.x, p.center.y - where.y) }))
    )
    return pads.sort((a, b) => a.away - b.away)[0]?.name ?? at({ x: point[0], y: point[1] })
  }
  const lines = [...(placement?.edges ?? [])]
    .sort((a, b) => naturalCompare(a[0], b[0]))
    .map(([net, a, b]) => `${net}: ${padAt(net, a)} to ${padAt(net, b)}, ${mm(Math.hypot(a[0] - b[0], a[1] - b[1]))} mm`)
  return text(
    [
      `Placement of ${id} #${number}: score ${score.score}, ${score.crossings} crossings, ${score.length_mm} mm of open connections.`,
      `A ref is ${id}/<part>, ${id}/<part>.<pad> or ${id}/net:<net>.`,
      ...capped(lines, (left) => `and ${left} more open connections`)
    ].join('\n'),
    note
  )
}

interface MeasureInput {
  what: Measure['what']
  layer?: string
}

/** What is measured, from the names given, with the refs of what it names; or why it cannot be. */
function measureOf({ id, board, circuit }: Model, { what, layer }: MeasureInput, a?: Name, b?: Name, net?: Name): { asked: Measure; refs: string[] } | { error: string } {
  const refOf = (t: Target): string[] => {
    if (t.kind === 'net') return [netRefOf(id, t.name)]
    if (t.kind !== 'part' && t.kind !== 'pad') return []
    const ref = partRef(id, t.kind === 'part' ? t.ref : `${t.ref}.${t.number}`)
    return ref === null ? [] : [ref]
  }
  const article = what === 'area' || what === 'edge' ? 'An' : 'A'
  if (what === 'gap' || what === 'distance') {
    if (!a || !b) return { error: `${article} ${what} is between two things: give a and b.` }
    const one = targetNamed(board, circuit, a)
    if ('error' in one) return one
    const two = targetNamed(board, circuit, b)
    if ('error' in two) return two
    return { asked: { what, a: one, b: two }, refs: [...refOf(one), ...refOf(two)] }
  }
  if (what === 'edge') {
    if (!a) return { error: 'An edge distance is of one thing: give a.' }
    const one = targetNamed(board, circuit, a)
    return 'error' in one ? one : { asked: { what, a: one }, refs: refOf(one) }
  }
  if (what === 'vias' && !net) return { asked: { what }, refs: [] }
  if (!net) return { error: `${article} ${what} is of a net: give net.` }
  const found = netNamed(board, circuit, net)
  if (typeof found !== 'string') return found
  return { asked: what === 'area' ? { what, net: found, ...(layer ? { layer } : {}) } : { what, net: found }, refs: [netRefOf(id, found)] }
}

const CHECK =
  'The newest build of a pino board by its checks: each check with its verdict, then the findings with their places and refs. Narrow with source (erc, drc, netlist, expect, courtyard, fit, placement, lint, parts, copper, route, release, kernel, board.py), severity, or near (a part, pad or net). A newest build that failed is told with what failed it.'
const MEASURE =
  "A number from a pino board's file: gap (copper edge to copper edge between a and b), distance (centre to centre), edge (a to the board edge), length, width, area (of a net; area may take a layer such as F.Cu) or vias (all, or of a net). Names: U1, U1.3, net:VBUS, track:<uuid>, via:<uuid>, or a ref such as ctl/U1. Millimetres, in the board's frame."
const NETS =
  "A pino board's nets by part and pin: net names one net and lists its pins with their names; part lists a part's pins with their nets; neither lists every net with its size and its ref."
const TRACE =
  'Where a pin of a pino board leads: its net, the other pins on it, and which of them copper joins already (groups of pins joined by tracks, vias or a pour). pin is written U1.3, or as a ref such as ctl/U1.3.'
const RATSNEST = "How a pino board's placement is doing: the engine's score, the crossings and the length of what is still open, and each open connection by part and pin."

export function readTools(host: MainHost, released: Released): ToolDef[] {
  const check: ToolDef = {
    name: 'check',
    description: CHECK,
    alwaysLoad: true,
    input: { item: ITEM, source: z.string().optional(), severity: z.enum(['error', 'warning', 'info']).optional(), near: z.string().optional() },
    run: (input, { project }) => {
      const { item, source, severity, near } = input as { item?: string; source?: string; severity?: string; near?: string }
      return onBoard(host, project, item, [near], async ({ id, shown, names: [nearName], note }) => {
        const { good, newest } = shown
        // A newest build that failed is what is checked: what the others read is older than it.
        const failed = newest.number !== good.number && newest.status === 'failed'
        const record = failed ? newest : good
        const out = failed ? host.builds.out(project, id, newest.number) : shown.out
        const result = out === null ? null : await resultOf(out)
        if (!result && !failed) return refused(`The files of ${id} #${good.number} cannot be read: build it again.`)
        let findings: Finding[]
        if (result && !failed) {
          const store = await host.storage.dir(project)
          const own = result.findings.filter((f) => f.source !== 'parts')
          const route = await routeFindings(store, good)
          const held = new Set(own.map((f) => JSON.stringify(f)))
          findings = [
            ...own,
            // Stock changes by the day: the build's file does not hold the parts check, its record does.
            ...(dataOf(good)?.parts ?? []).map((f): Finding => ({ source: 'parts', ...f })),
            ...route.filter((f) => !held.has(JSON.stringify(f))),
            ...(await released(project, id, good.number))
          ]
        } else {
          findings =
            result?.findings ??
            record.problems.map(({ message, severity: said, code }): Finding => {
              const [from, ...rest] = (code ?? 'pino/problem').split('/')
              return { source: from, code: rest.join('/'), severity: said ?? 'error', message }
            })
        }
        const rows = checkLines({ failed, routed: routingOf(record)?.state === 'current', findings })
        let found = findings.filter((f) => (source === undefined || f.source === source) && (severity === undefined || f.severity === severity))
        if (nearName) {
          const model = await modelOf(host, project, { id, shown, names: [], note })
          const target = targetNamed(model.board, model.circuit, nearName)
          if ('error' in target) return refused(target.error)
          found = found.filter((f) => isNear(f, model.board, target))
        }
        const lines = capped(
          found.map((f) => findingLine(id, f)),
          (left) => `and ${left} more: narrow with source or near`
        )
        const truncated = result?.truncated ? `The engine left out ${result.truncated} findings past its first 200.` : null
        return text(
          [`${id} · ${record.verdict}`, ...rows, ...(lines.length ? lines : ['No finding matches.']), truncated].filter(Boolean).join('\n'),
          failed ? `#${newest.number} failed: measure, nets, trace and ratsnest read #${good.number}.` : note
        )
      })
    }
  }

  const measureTool: ToolDef = {
    name: 'measure',
    description: MEASURE,
    alwaysLoad: true,
    input: {
      item: ITEM,
      what: z.enum(['gap', 'distance', 'length', 'width', 'area', 'vias', 'edge']),
      a: z.string().optional(),
      b: z.string().optional(),
      net: z.string().optional(),
      layer: z.string().optional()
    },
    run: (input, { project }) => {
      const { item, a, b, net, ...wanted } = input as unknown as MeasureInput & { item?: string; a?: string; b?: string; net?: string }
      return onBoard(host, project, item, [a, b, net], async (on) => {
        const model = await modelOf(host, project, on)
        const found = measureOf(model, wanted, ...(on.names as [Name?, Name?, Name?]))
        if ('error' in found) return refused(found.error)
        const refs = found.refs.length ? ` (${found.refs.join(', ')})` : ''
        return text(`${measure(model.board, found.asked).said}${refs}. From the board file of ${on.id} #${model.number}${model.route}.`, on.note)
      })
    }
  }

  const nets: ToolDef = {
    name: 'nets',
    description: NETS,
    alwaysLoad: true,
    input: { item: ITEM, net: z.string().optional(), part: z.string().optional() },
    run: (input, { project }) => {
      const { item, net, part } = input as { item?: string; net?: string; part?: string }
      return onBoard(host, project, item, [net, part], async (on) => netsAnswer(await modelOf(host, project, on), on.names[0], on.names[1], on.note))
    }
  }

  const trace: ToolDef = {
    name: 'trace',
    description: TRACE,
    input: { item: ITEM, pin: z.string() },
    run: (input, { project }) => {
      const { item, pin } = input as { item?: string; pin: string }
      return onBoard(host, project, item, [pin], async (on) => traceAnswer(await modelOf(host, project, on), on.names[0]!, on.note))
    }
  }

  const ratsnest: ToolDef = {
    name: 'ratsnest',
    description: RATSNEST,
    input: { item: ITEM },
    run: (input, { project }) =>
      onBoard(host, project, (input as { item?: string }).item, [], async (on) => {
        const model = await modelOf(host, project, on)
        const result = await resultOf(model.out)
        return ratsnestAnswer(model, result?.placement ?? null, await placementIn(model.out), on.note)
      })
  }

  return [check, measureTool, nets, trace, ratsnest]
}
