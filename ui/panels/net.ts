// The Net panel: the selected net's parts and pins, and what the check by part and pin said of it. From pino at 1f9cdc7
// (app/src/renderer/ui/route/NetBlock.tsx, netMembers of app/src/shared/board/refs.ts and netVerdict of
// app/src/shared/checks.ts).

import type { UiHost, ViewContext } from '@molda/sdk/ui'
import { naturalCompare } from '../board/nets'
import { builtNothing, loadBuildFile, NOTHING_BUILT } from '../files'
import { counted, frame, NO_BUILD, node, quiet, row } from './dom'

const MOST_PINS = 24

/**
 * The net a ref of this item names; null for any other ref. A net's ref is `<item>/net:<name>`, with white space, `/`
 * and `%` percent-encoded, as the toolkit's main side writes it (main/refs.ts); test/fixtures/net-refs.json holds both.
 */
export function netOfRef(item: string, ref: string): string | null {
  const start = `${item}/net:`
  if (!ref.startsWith(start) || ref === start) return null
  const written = ref.slice(start.length)
  try {
    const name = decodeURIComponent(written)
    return name.replace(/[\s/%]/g, (one) => encodeURIComponent(one)) === written ? name : null
  } catch {
    return null
  }
}

interface Part {
  ref: string
  value?: unknown
  pins?: Array<{ number: string; name?: string }>
}

interface Circuit {
  parts: Part[]
  nets: Array<{ name: string; pins: Array<[ref: string, number: string]> }>
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** What is read here of a build's circuit.json; null for what is not one. */
function circuitOf(json: unknown): Circuit | null {
  if (!isRecord(json) || !Array.isArray(json.parts) || !Array.isArray(json.nets)) return null
  const part = (p: unknown): boolean => isRecord(p) && typeof p.ref === 'string' && (p.pins === undefined || (Array.isArray(p.pins) && p.pins.every(isRecord)))
  const net = (n: unknown): boolean => isRecord(n) && typeof n.name === 'string' && Array.isArray(n.pins) && n.pins.every((pin) => Array.isArray(pin))
  return json.parts.every(part) && json.nets.every(net) ? (json as unknown as Circuit) : null
}

type Verdict = 'pass' | 'fail' | 'not run'

/** The engine's findings that say KiCad's netlist was not there to be checked against. */
const unchecked = (code: unknown, message: unknown): boolean =>
  code === 'kicad_cli_missing' || code === 'netlist_unreadable' || (code === 'kicad_cli_failed' && String(message).includes('kicad-cli netlist failed'))

/** Whether the checks by part and pin found this net as board.py says it, from a build's result.json. */
function verdictOf(result: unknown, net: string): Verdict {
  if (!isRecord(result) || result.verdict === 'failed' || !Array.isArray(result.findings)) return 'not run'
  const findings = result.findings.filter(isRecord)
  const wrong = findings.some(
    (f) => (f.source === 'netlist' || f.source === 'expect') && f.severity === 'error' && Array.isArray(f.nets) && f.nets.includes(net)
  )
  if (wrong) return 'fail'
  return findings.some((f) => f.source === 'kernel' && unchecked(f.code, f.message)) ? 'not run' : 'pass'
}

const TONES: Record<Verdict, string> = { pass: 'pino-pass', fail: 'pino-error', 'not run': 'pino-quiet' }

/** The first pins of the net, by part in the order a person counts them: each part with its value, and its pins here. */
function membersOf(circuit: Circuit, pins: Circuit['nets'][number]['pins']): Array<{ part: string; pins: string[] }> {
  const parts = new Map(circuit.parts.map((part) => [part.ref, part]))
  const members = new Map<string, string[]>()
  for (const [ref, number] of [...pins].sort((a, b) => naturalCompare(a[0], b[0]) || naturalCompare(a[1], b[1])).slice(0, MOST_PINS)) {
    const part = parts.get(ref)
    const value = typeof part?.value === 'string' && part.value ? ` ${part.value}` : ''
    // A pin's name where the symbol gives one: not `~`, and not its number again.
    const name = part?.pins?.find((pin) => pin.number === number)?.name ?? ''
    const said = name && name !== '~' && name !== number ? `${number} ${name}` : number
    members.set(`${ref}${value}`, [...(members.get(`${ref}${value}`) ?? []), said])
  }
  return [...members].map(([part, said]) => ({ part, pins: said }))
}

function mount(host: UiHost, el: HTMLElement, ctx: ViewContext): () => void {
  const panel = frame(el)
  let mounted = true
  /** Each load counts it up: the answer to an earlier one is let be. */
  let turn = 0
  const say = (words: string): void => panel.draw(quiet(el, words))

  async function load(): Promise<void> {
    const mine = ++turn
    if (ctx.build) {
      say('Reading the build.')
      const nothing = await builtNothing(host, ctx)
      if (!mounted || mine !== turn) return
      if (nothing) return say(NOTHING_BUILT)
    }
    const net = host.selection.get().refs.map((ref) => netOfRef(ctx.item.id, ref)).find((name) => name !== null)
    if (net === undefined) return say('Select a net to see its parts and pins.')
    if (!ctx.build) return say(NO_BUILD)
    say('Reading the net.')
    const [file, result] = await Promise.all([loadBuildFile(host, ctx, 'circuit.json', 'json'), loadBuildFile(host, ctx, 'result.json', 'json')])
    if (!mounted || mine !== turn || file.state === 'stale') return
    if (file.state === 'none') return say(NO_BUILD)
    if (file.state === 'missing') return say(file.why)
    const circuit = circuitOf(file.value)
    if (!circuit) return say(`circuit.json of build #${file.build} cannot be read as a circuit.`)
    const found = circuit.nets.find((one) => one.name === net)
    if (!found) return say(`Build #${file.build} has no net ${net}.`)
    const verdict = verdictOf(result.state === 'ok' ? result.value : null, net)
    const parts = new Set(found.pins.map(([ref]) => ref)).size
    const more = found.pins.length - MOST_PINS
    panel.draw(
      node(el, 'h4', 'pino-heading', `Net ${net}`),
      quiet(el, `${counted(found.pins.length, 'pin')} on ${counted(parts, 'part')}`),
      ...membersOf(circuit, found.pins).map(({ part, pins }) => row(el, part, pins.join(', '), 'pino-mono')),
      ...(more > 0 ? [quiet(el, `and ${counted(more, 'more pin')}`)] : []),
      row(el, 'Checked by part and pin, not by name', verdict, TONES[verdict])
    )
  }

  const offSelection = host.selection.on(() => void load())
  const offBuild = ctx.onBuild(() => void load())
  void load()
  return () => {
    mounted = false
    offSelection()
    offBuild()
    panel.unmount()
  }
}

export const netPanel = (host: UiHost): Parameters<UiHost['panels']['register']>[2] => ({
  mount: (el, ctx) => mount(host, el, ctx)
})
