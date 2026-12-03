// A build's problems as pins on the board and on the sheet: those with a place in the view, numbered as the host numbers
// them, gathered where they would cover one another, and drawn as buttons over the drawing. The gathering is ported from
// pino at 1f9cdc7 (app/src/renderer/board/pins.ts and FindingPins.tsx). Both views use this.

import type { BuildProblem } from '@molda/sdk'
import type { Pt } from './geom'

/** A place in a view, in the view's own millimetres: the board's (y up) or the sheet's (y down). */
export interface Place {
  x: number
  y: number
  layer?: string
}

/** The place that data which came from a file says, or null. */
export function placeOf(data: unknown): Place | null {
  const { x, y, layer } = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y, ...(typeof layer === 'string' ? { layer } : {}) }
}

export type Severity = NonNullable<BuildProblem['severity']>

export interface Pinned extends Place {
  /** The number of the problem in its build, from 1: what the prompt, the `builds` tool and `show` call it. */
  n: number
  severity: Severity
  problem: BuildProblem
}

/** The problems of a build that have a place in the view `view`, `<item>/<view id>`. */
export function positioned(problems: readonly BuildProblem[], view: string): Pinned[] {
  return problems.flatMap((problem, i) => {
    const place = problem.at?.view === view ? placeOf(problem.at.data) : null
    return place ? [{ ...place, n: i + 1, severity: problem.severity ?? 'error', problem }] : []
  })
}

export interface Cluster {
  /** Where the pin stands on the screen: its first member's place. */
  at: Pt
  members: Pinned[]
  /** The worst of its members'. */
  severity: Severity
}

const WORSE: Record<Severity, number> = { error: 2, warning: 1, info: 0 }

/** Pins nearer than this on the screen are gathered into one, in px: a pin is 18 across, and two keep a gap. */
export const GATHER = 24

export function clusterPins(pins: readonly Pinned[], place: (pin: Pinned) => Pt, within: number = GATHER): Cluster[] {
  const clusters: Cluster[] = []
  for (const pin of pins) {
    const at = place(pin)
    const held = clusters.find((c) => Math.hypot(c.at.x - at.x, c.at.y - at.y) < within)
    if (!held) clusters.push({ at, members: [pin], severity: pin.severity })
    else {
      held.members.push(pin)
      if (WORSE[pin.severity] > WORSE[held.severity]) held.severity = pin.severity
    }
  }
  return clusters
}

/** The most of a pin's problems its words say. */
const MOST_SAID = 3
const A: Record<Severity, string> = { error: 'an error', warning: 'a warning', info: 'a note' }

const CSS = `
.pino-pins {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}
.pino-pin {
  position: absolute;
  left: -9px;
  top: -9px;
  box-sizing: border-box;
  min-width: 18px;
  height: 18px;
  padding: 0 3px;
  border: 2px solid var(--muted);
  border-radius: 999px;
  background: var(--raised);
  color: var(--ink);
  font: 600 10px/14px var(--font-mono);
  text-align: center;
  pointer-events: auto;
  cursor: pointer;
}
.pino-pin[data-severity="error"] {
  border-color: var(--fail);
  color: var(--fail);
}
.pino-pin[data-severity="warning"] {
  border-color: var(--warn);
  color: var(--warn);
}
.pino-pin[data-many="true"] {
  border-radius: var(--radius-control);
  border-width: 2px 3px;
}
.pino-pin:focus-visible {
  outline: 2px solid var(--ink);
  outline-offset: 2px;
}
.pino-pin-words {
  position: absolute;
  max-width: 260px;
  padding: 6px 8px;
  border: 1px solid var(--line-2);
  border-radius: var(--radius-control);
  background: var(--raised);
  color: var(--ink);
  font: 12px/1.4 var(--font-ui);
}
.pino-pin-words p {
  margin: 0;
}
`

export interface PinLayer {
  /** Draws these pins, in the pixels of the element the layer lies over. */
  update(clusters: readonly Cluster[]): void
  destroy(): void
}

/** Lays the pins over `el`, which is positioned; `onPick` hears a click on one. */
export function pinLayer(el: HTMLElement, onPick: (cluster: Cluster) => void): PinLayer {
  const doc = el.ownerDocument
  const root = doc.createElement('div')
  root.className = 'pino-pins'
  const style = doc.createElement('style')
  style.textContent = CSS
  const said = doc.createElement('div')
  said.className = 'pino-pin-words'
  said.hidden = true
  el.append(root)

  type Drawn = { button: HTMLButtonElement; cluster: Cluster }
  /** The pins on show, by the numbers they gather. */
  let drawn = new Map<string, Drawn>()
  /** The pin whose words are said. */
  let saying: string | null = null

  const at = (cluster: Cluster, dx = 0, dy = 0): string => `translate(${Math.round(cluster.at.x) + dx}px, ${Math.round(cluster.at.y) + dy}px)`

  const say = (key: string | null): void => {
    saying = key
    const now = key === null ? undefined : drawn.get(key)
    said.hidden = !now
    if (!now) return
    const { members } = now.cluster
    const lines = members.slice(0, MOST_SAID).map((pin) => `${pin.n}. ${pin.problem.message}`)
    if (members.length > MOST_SAID) lines.push(`and ${members.length - MOST_SAID} more`)
    said.replaceChildren(
      ...lines.map((line) => {
        const p = doc.createElement('p')
        p.textContent = line
        return p
      })
    )
    said.style.left = '0px'
    said.style.top = '0px'
    said.style.transform = at(now.cluster, 14, 6)
  }

  const make = (key: string, cluster: Cluster): Drawn => {
    const button = doc.createElement('button')
    button.type = 'button'
    button.className = 'pino-pin'
    const [first] = cluster.members
    const many = cluster.members.length > 1
    button.textContent = String(many ? cluster.members.length : first!.n)
    button.dataset.many = String(many)
    button.setAttribute(
      'aria-label',
      many
        ? `${cluster.members.length} problems here, the first number ${first!.n}: ${first!.problem.message}`
        : `Problem ${first!.n}, ${A[first!.severity]}: ${first!.problem.message}`
    )
    const one: Drawn = { button, cluster }
    button.addEventListener('pointerenter', () => say(key))
    button.addEventListener('pointerleave', () => say(null))
    button.addEventListener('focus', () => say(key))
    button.addEventListener('blur', () => say(null))
    button.addEventListener('click', () => onPick(one.cluster))
    return one
  }

  root.append(style, said)
  return {
    update(clusters) {
      const next = new Map<string, Drawn>()
      let changed = clusters.length !== drawn.size
      for (const cluster of clusters) {
        const key = cluster.members.map((pin) => `${pin.n} ${pin.severity} ${pin.problem.message}`).join('\n')
        let one = drawn.get(key)
        if (!one) {
          changed = true
          one = make(key, cluster)
        }
        one.cluster = cluster
        one.button.dataset.severity = cluster.severity
        one.button.style.transform = at(cluster)
        next.set(key, one)
      }
      drawn = next
      if (changed) root.replaceChildren(style, ...[...next.values()].map((one) => one.button), said)
      say(saying !== null && next.has(saying) ? saying : null)
    },
    destroy: () => root.remove()
  }
}
