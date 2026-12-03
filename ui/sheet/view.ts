// Ported from pino at 1f9cdc7 (app/src/renderer/sheet/SheetView.tsx and board/FindingPins.tsx), in plain DOM. The
// Schematic view of a board: KiCad's sheet in MOLDA's ink, and over it, in the same sheet millimetres, what is
// selected and hovered, with the build's findings and the marks as pins.

import type { BuildProblem, Mark, Selection } from '@molda/sdk'
import type { UiHost, ViewContext, ViewDef } from '@molda/sdk/ui'
import type { BBox, Pt } from '../board/geom'
import { clusterPins, pinLayer, placeOf, positioned, type Cluster } from '../board/pins'
import { DRAG_SLOP, fit, toModel, toScreen, zoomAt, type View } from '../viewport'
import { comparedOnSheet, type ComparedParts } from './compared'
import { drawingBox, NO_BUILD, NOT_FITTED, NOT_FITTED_LIFT, readDrawing, unfitted, type Drawing } from './drawing'
import { markData, markPlace, restOf, targetAt, targetBox, targetOf, targetOfRef, words, type Target } from './ink'
import { sheetPicture } from './look'
import { netShapes, type Sheet } from './types'

const SVG = 'http://www.w3.org/2000/svg'
const WHEEL = 1.0015
const FITTED = { l: 8, r: 8, t: 8, b: 8 }
/** The least of the sheet that framing a thing shows, in mm: a pin alone would fill the view. */
const FRAMED = { w: 60, h: 40, margin: 5 }
/** The longest ref the app takes. */
const MAX_REF = 200

const CSS = `
.pino-sheet {
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  min-height: 320px;
  color: var(--ink);
  font-family: var(--font-ui);
}
.pino-sheet-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.pino-sheet-note {
  margin: 0;
  color: var(--ink-2);
  overflow-wrap: anywhere;
}
.pino-sheet-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  background: var(--pino-sch-paper);
  touch-action: none;
  user-select: none;
  cursor: grab;
}
.pino-sheet-stage[data-over] {
  cursor: pointer;
}
.pino-sheet[data-tool='pin'] .pino-sheet-stage {
  cursor: crosshair;
}
.pino-sheet[data-panning] .pino-sheet-stage {
  cursor: grabbing;
}
.pino-sheet-ink,
.pino-sheet-ink > svg,
.pino-sheet-over {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.pino-sheet-ink text {
  font-family: var(--font-mono);
}
.pino-sheet-words {
  position: relative;
  margin: 16px;
  color: var(--muted);
  overflow-wrap: anywhere;
}
.pino-sheet-dnp rect {
  fill: none;
  stroke: var(--ink-2);
  stroke-width: 0.25;
  stroke-dasharray: 1 0.7;
}
.pino-sheet-dnp text {
  fill: var(--ink-2);
  font-family: var(--font-mono);
  font-size: 1.8px;
}
/* What Compare marks: a heavier dashed frame of ink, outside a not fitted part's, with its word under it. */
.pino-sheet-compared rect {
  fill: none;
  stroke: var(--ink);
  stroke-width: 0.5;
  stroke-dasharray: 2 1;
}
.pino-sheet-compared text {
  fill: var(--ink);
  font-family: var(--font-mono);
  font-size: 2.2px;
  font-weight: 500;
}
.pino-sheet-selected rect,
.pino-sheet-selected circle {
  fill: var(--pino-net-signal-0);
  fill-opacity: 0.14;
  stroke: var(--pino-net-signal-0);
  stroke-width: 0.45;
}
.pino-sheet-selected line {
  stroke: var(--pino-net-signal-0);
  stroke-width: 0.9;
  stroke-opacity: 0.6;
  stroke-linecap: round;
}
.pino-sheet-hover rect,
.pino-sheet-hover circle {
  fill: var(--pino-net-signal-0);
  fill-opacity: 0.07;
  stroke: var(--pino-net-signal-0);
  stroke-width: 0.2;
}
.pino-sheet-hover line {
  stroke: var(--pino-net-signal-0);
  stroke-width: 0.6;
  stroke-opacity: 0.4;
  stroke-linecap: round;
}
/* What Claude shows: the accent, which is a fill only, so a wash with an edge of ink, and a wire a broad band. */
.pino-sheet-selected[data-by='agent'] rect,
.pino-sheet-selected[data-by='agent'] circle {
  fill: var(--accent);
  fill-opacity: 0.35;
  stroke: var(--ink);
}
.pino-sheet-selected[data-by='agent'] line {
  stroke: var(--accent);
  stroke-width: 2;
  stroke-opacity: 0.6;
}
.pino-sheet-place {
  fill: var(--accent);
  fill-opacity: 0.45;
}
.pino-sheet-mark {
  position: absolute;
  top: 0;
  left: 0;
  display: grid;
  place-items: center;
  box-sizing: border-box;
  height: 18px;
  padding: 0;
  font: 500 11px / 1 var(--font-mono);
  cursor: pointer;
}
/* A mark's chip stands over its place, its lower left corner on it. One that has gone with a prompt stands hollow. */
.pino-sheet-mark {
  min-width: 18px;
  margin: -18px 0 0;
  padding: 0 5px;
  border: 1.5px solid var(--pino-user-mark);
  border-radius: 6px 6px 6px 0;
  background: var(--pino-user-mark);
  color: var(--pino-on-mark);
}
.pino-sheet-mark[data-by='agent'] {
  border-color: var(--pino-agent-mark);
  background: var(--pino-agent-mark);
}
.pino-sheet-mark[data-status='sent'] {
  background: var(--raised);
  color: var(--ink);
}
.pino-sheet-tag {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 1;
  max-width: min(46ch, 90%);
  padding: 6px 10px;
  border: 1px solid var(--line-2);
  border-radius: var(--radius-control);
  background: var(--raised);
  color: var(--ink);
  font-size: 12px;
  pointer-events: none;
  overflow-wrap: anywhere;
}
.pino-sheet-tag[hidden] {
  display: none;
}
.pino-sheet-tag p {
  margin: 0;
}
.pino-sheet-tag p + p {
  color: var(--ink-2);
}
.pino-sheet-hint {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}
`

/** Where the person panned or zoomed each board's sheet to, by project and item: a view drawn again is there. */
const kept = new Map<string, View>()

/** A box of the sheet with room round it, no smaller than framing shows. */
function framed({ x0, y0, x1, y1 }: BBox): BBox {
  const w = Math.max(x1 - x0 + 2 * FRAMED.margin, FRAMED.w)
  const h = Math.max(y1 - y0 + 2 * FRAMED.margin, FRAMED.h)
  return { x0: (x0 + x1 - w) / 2, y0: (y0 + y1 - h) / 2, x1: (x0 + x1 + w) / 2, y1: (y0 + y1 + h) / 2 }
}

const around = (boxes: BBox[]): BBox => ({
  x0: Math.min(...boxes.map((b) => b.x0)),
  y0: Math.min(...boxes.map((b) => b.y0)),
  x1: Math.max(...boxes.map((b) => b.x1)),
  y1: Math.max(...boxes.map((b) => b.y1))
})

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e))

function mount(host: UiHost, el: HTMLElement, ctx: ViewContext): () => void {
  const doc = el.ownerDocument
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] => {
    const made = doc.createElement(tag)
    made.className = className
    return made
  }
  const shape = (tag: string, attributes: Record<string, string | number> = {}): SVGElement => {
    const made = doc.createElementNS(SVG, tag)
    for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, String(value))
    return made
  }

  const item = ctx.item.id
  const name = `${item}/schematic`
  // A side of Compare keeps no place of its own.
  const keep = ctx.compare ? null : `${ctx.project.id}/${item}`

  const style = doc.createElement('style')
  style.textContent = CSS
  const root = make('div', 'pino-sheet')
  const bar = make('div', 'pino-sheet-bar')
  const note = make('p', 'pino-sheet-note')
  note.setAttribute('role', 'status')
  const refit = make('button', 'molda-button molda-button-quiet pino-sheet-fit')
  refit.type = 'button'
  refit.textContent = 'Fit'
  bar.append(note, refit)
  const stage = make('div', 'pino-sheet-stage')
  stage.setAttribute('role', 'group')
  stage.setAttribute('aria-label', 'The schematic')
  const ink = make('div', 'pino-sheet-ink')
  const over = shape('svg', { class: 'pino-sheet-over', preserveAspectRatio: 'xMinYMin meet', 'aria-hidden': 'true' })
  const chips = make('div', 'pino-sheet-marks')
  const nothing = make('p', 'pino-sheet-words')
  const tag = make('div', 'pino-sheet-tag')
  tag.hidden = true
  stage.append(ink, over, chips, nothing, tag)
  const pins = pinLayer(stage, (cluster) => pick(cluster))
  const hint = make('p', 'pino-sheet-hint')
  root.append(bar, stage, hint)
  el.replaceChildren(style, root)

  let dead = false
  /** Counts the builds asked for, so that nothing of an older one is drawn. */
  let asked = 0
  let drawing: Drawing | null = null
  let view: View | null = (keep && kept.get(keep)) || null
  /** What is to be framed as soon as there is a drawing and a size. */
  let toFrame: BBox | null = null
  let problems: { build: number; list: BuildProblem[] } | null = null
  /** In Compare, the parts added or removed, once both circuits are read. */
  let compared: ComparedParts | null = null
  /** A selection from elsewhere that has still to be framed, once there is a sheet. */
  let unframed = ['agent', 'person'].includes(host.selection.get().from)
  /** The place `show` passed, and one that waits for the sheet to be framed. */
  let place: Pt | null = null
  let unplaced: { data: unknown } | null = null
  let hover: Target | null = null
  /** What is said of the last thing asked of the view, and of the findings. */
  let said = ''
  let findingsWhy = ''
  let press: { x: number; y: number; view: View; button: number; dragged: boolean } | null = null

  const size = (): { w: number; h: number } => ({ w: stage.clientWidth, h: stage.clientHeight })
  const sheetNow = (): Sheet | null => drawing?.sheet ?? null

  /** The refs of this item in a selection, as what comes after `<item>/`. */
  const restsOf = ({ refs }: Selection): string[] => refs.filter((ref) => ref.startsWith(`${item}/`)).map((ref) => ref.slice(item.length + 1))
  const selected = (sheet: Sheet): Array<{ rest: string; target: Target; box: BBox }> =>
    restsOf(host.selection.get()).flatMap((rest) => {
      const target = targetOf(rest)
      const box = target && targetBox(sheet, target)
      return target && box ? [{ rest, target, box }] : []
    })

  function say(): void {
    note.textContent = [drawing?.unselectable, compared?.said, said, findingsWhy].filter(Boolean).join(' ')
  }

  function showTag(lines: string[], at: Pt): void {
    tag.replaceChildren(
      ...lines.map((line) => {
        const p = doc.createElement('p')
        p.textContent = line
        return p
      })
    )
    tag.hidden = false
    // Beside what it is of, and inside the stage.
    const { w, h } = size()
    const x = Math.max(4, Math.min(at.x + 14, w - tag.offsetWidth - 4))
    const y = Math.max(4, Math.min(at.y + 14, h - tag.offsetHeight - 4))
    tag.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
  }
  const hideTag = (): void => void (tag.hidden = true)

  /** One thing drawn over the sheet, in sheet mm. */
  function lit(sheet: Sheet, target: Target, rest: string, className: string, by?: string): SVGElement {
    const group = shape('g', { class: className, 'data-rest': rest, ...(by ? { 'data-by': by } : {}) })
    if (target.kind === 'net') {
      const { wires, spots, pins: members } = netShapes(sheet, target.name)
      group.append(
        ...wires.map((w) => shape('line', { x1: w.a[0], y1: w.a[1], x2: w.b[0], y2: w.b[1] })),
        ...[...members, ...spots].map((p) => shape('circle', { cx: p.x, cy: p.y, r: 0.55 }))
      )
      return group
    }
    const box = targetBox(sheet, target)!
    group.append(
      target.kind === 'pin'
        ? shape('circle', { cx: box.x0, cy: box.y0, r: 1.4 })
        : shape('rect', { x: box.x0 - 1.6, y: box.y0 - 1.6, width: box.x1 - box.x0 + 3.2, height: box.y1 - box.y0 + 3.2, rx: 1.2 })
    )
    return group
  }

  /** What lies over the picture. */
  function paint(): void {
    over.replaceChildren()
    if (!drawing) return
    for (const symbol of unfitted(drawing)) {
      const group = shape('g', { class: 'pino-sheet-dnp', 'data-dnp': symbol.ref })
      const label = shape('text', { x: symbol.x0 - 1, y: symbol.y0 - NOT_FITTED_LIFT })
      label.textContent = NOT_FITTED
      group.append(shape('rect', { x: symbol.x0 - 1, y: symbol.y0 - 1, width: symbol.x1 - symbol.x0 + 2, height: symbol.y1 - symbol.y0 + 2 }), label)
      over.append(group)
    }
    for (const symbol of drawing.sheet?.symbols ?? []) {
      if (!compared?.parts.includes(symbol.ref)) continue
      const group = shape('g', { class: 'pino-sheet-compared', 'data-compared': symbol.ref })
      const label = shape('text', { x: symbol.x0 - 2.2, y: symbol.y1 + 5 })
      label.textContent = compared.change
      group.append(shape('rect', { x: symbol.x0 - 2.2, y: symbol.y0 - 2.2, width: symbol.x1 - symbol.x0 + 4.4, height: symbol.y1 - symbol.y0 + 4.4 }), label)
      over.append(group)
    }
    if (place) over.append(shape('circle', { class: 'pino-sheet-place', cx: place.x, cy: place.y, r: 3 }))
    const sheet = sheetNow()
    if (!sheet) return
    if (hover && targetBox(sheet, hover)) over.append(lit(sheet, hover, restOf(hover), 'pino-sheet-hover'))
    const by = host.selection.get().from === 'agent' ? 'agent' : undefined
    for (const { target, rest } of selected(sheet)) over.append(lit(sheet, target, rest, 'pino-sheet-selected', by))
  }

  /** The findings with a place on the sheet, as the pins both views draw. */
  function findingPins(): void {
    if (!drawing || !view || problems?.build !== drawing.build) return pins.update([])
    const here = view
    pins.update(clusterPins(positioned(problems.list, name), (p) => toScreen(here, p)))
  }

  /** A pin pressed: its place is marked, and what its first problem names is selected, if the sheet has it. */
  function pick({ members }: Cluster): void {
    const first = members[0]!
    const target = targetOfRef(item, first.problem.ref)
    const sheet = sheetNow()
    place = { x: first.x, y: first.y }
    said = ''
    if (sheet && target && targetBox(sheet, target)) select(target)
    say()
    paint()
  }

  /** The chips on show, by their marks' ids: each with the mark it stands for now. */
  let chipped = new Map<string, { button: HTMLButtonElement; mark: Mark }>()

  function chipOf(first: Mark): { button: HTMLButtonElement; mark: Mark } {
    const button = make('button', 'pino-sheet-mark')
    button.type = 'button'
    button.textContent = first.id
    const chip = { button, mark: first }
    button.addEventListener('click', () => {
      const { anchor } = chip.mark
      const target = anchor.in === 'view' ? targetOfRef(item, (anchor.data as { ref?: unknown }).ref) : null
      const sheet = sheetNow()
      if (sheet && target && targetBox(sheet, target)) select(target)
    })
    return chip
  }

  /**
   * The marks' chips, each at its mark's place. A chip stays the same button for as long as its mark is on show: moving
   * the sheet moves it, and the keyboard stays on it.
   */
  function markChips(marks: Mark[]): void {
    const next: typeof chipped = new Map()
    for (const mark of drawing && view ? marks : []) {
      const at = mark.item === item ? markPlace(drawing!.sheet, name, mark) : null
      if (!at) continue
      const chip = chipped.get(mark.id) ?? chipOf(mark)
      chip.mark = mark
      const { button } = chip
      button.setAttribute('aria-label', `Mark ${mark.id}${mark.note && `: ${mark.note}`}`)
      button.dataset.by = mark.by
      button.dataset.status = mark.status
      button.title = mark.note
      const screen = toScreen(view!, at)
      button.style.transform = `translate(${Math.round(screen.x)}px, ${Math.round(screen.y)}px)`
      next.set(mark.id, chip)
    }
    // Put in the page again only when they are not the same ones in the same order.
    const changed = [...next.keys()].join('\n') !== [...chipped.keys()].join('\n')
    chipped = next
    if (changed) chips.replaceChildren(...[...next.values()].map((chip) => chip.button))
  }

  function pinsAgain(marks: Mark[] = host.marks.list(item)): void {
    findingPins()
    markChips(marks)
  }

  /** Where the drawing stands: fitted or framed if it is to be, and the pins with it. */
  function stand(): void {
    const { w, h } = size()
    if (!drawing || !w || !h) return
    if (toFrame) view = fit(framed(toFrame), w, h, FITTED)
    view ??= fit(drawingBox(drawing), w, h, FITTED)
    toFrame = null
    const box = `${-view.tx / view.scale} ${-view.ty / view.scale} ${w / view.scale} ${h / view.scale}`
    over.setAttribute('viewBox', box)
    drawing.svg.setAttribute('viewBox', box)
    drawing.svg.setAttribute('preserveAspectRatio', 'xMinYMin meet')
    pinsAgain()
  }

  /** The frame that is asked for, which moves the drawing to where the person has it by then. */
  let frame: number | null = null
  let framing = false

  /** The person's own pan or zoom, which is what is kept: not a fit nor a framing, as one off the screen has. */
  function moveTo(next: View): void {
    view = next
    if (keep) kept.set(keep, next)
    // Events come faster than frames: the drawing and its pins are moved once for each frame.
    if (framing) return
    framing = true
    frame = requestAnimationFrame(() => {
      framing = false
      stand()
    })
  }

  /** Frames what a selection from elsewhere holds, and says what of it the sheet lacks. */
  function follow(frameIt: boolean): void {
    const sheet = sheetNow()
    if (!sheet) return
    const lacking = restsOf(host.selection.get()).filter((rest) => {
      // The board is the whole sheet.
      if (rest === 'board') return false
      const target = targetOf(rest)
      return !target || !targetBox(sheet, target)
    })
    said = lacking
      .map((rest) => {
        const target = targetOf(rest)
        return `${target?.kind === 'net' ? `net ${target.name}` : rest} is not on the schematic.`
      })
      .join(' ')
    const found = selected(sheet)
    if (frameIt && found.length) toFrame = around(found.map((one) => one.box))
  }

  /** Frames and marks the place `show` passed. */
  function showPlace(data: unknown): void {
    if (!drawing) return void (unplaced = { data })
    const at = placeOf(data)
    const paper = sheetNow()?.paper
    place = at && (!paper || (at.x >= 0 && at.x <= paper.width && at.y >= 0 && at.y <= paper.height)) ? at : null
    said = place ? '' : 'That place is not on the schematic.'
    if (place) toFrame = { x0: place.x, y0: place.y, x1: place.x, y1: place.y }
  }

  function all(): void {
    refit.disabled = !drawing
    say()
    paint()
    stand()
    if (!drawing) pinsAgain()
  }

  function nothingToDraw(why: string): void {
    drawing = null
    hover = null
    said = ''
    hideTag()
    ink.replaceChildren()
    root.removeAttribute('data-build')
    nothing.textContent = why
    nothing.hidden = false
    all()
  }

  function load(): void {
    const mine = ++asked
    const build = ctx.build?.number
    findingsWhy = ''
    compared = null
    if (build === undefined) return nothingToDraw(NO_BUILD)
    if (!drawing) nothingToDraw('Reading the schematic…')
    void readDrawing(host, ctx).then((reading) => {
      if (dead || mine !== asked || reading.state === 'stale') return
      if (reading.state !== 'ok') return nothingToDraw(reading.state === 'missing' ? reading.why : NO_BUILD)
      drawing = reading.drawing
      hover = null
      place = null
      said = ''
      hideTag()
      ink.replaceChildren(drawing.svg)
      root.dataset.build = String(drawing.build)
      nothing.hidden = true
      if (ctx.compare) {
        void comparedOnSheet(host, ctx, ctx.compare, drawing.build).then((found) => {
          if (dead || mine !== asked) return
          compared = found
          say()
          paint()
        })
      }
      if (unplaced) {
        showPlace(unplaced.data)
        unplaced = null
        unframed = false
      } else {
        follow(unframed)
        if (drawing.sheet) unframed = false
      }
      all()
    }, (e: unknown) => {
      if (!dead && mine === asked) nothingToDraw(`The schematic could not be read: ${reason(e)}`)
    })
    host.builds.problems(ctx.project, item, build).then(
      (list) => {
        if (dead || mine !== asked) return
        problems = { build, list }
        pinsAgain()
      },
      (e: unknown) => {
        if (dead || mine !== asked) return
        findingsWhy = `The build's findings are not shown: ${reason(e)}`
        say()
      }
    )
  }

  function select(target: Target): void {
    const ref = `${item}/${restOf(target)}`
    if (ref.length <= MAX_REF) host.selection.set([ref])
  }

  /** What a click at a place of the stage does: a pin, with that tool, and otherwise a selection. */
  function click(screen: Pt): void {
    if (!drawing || !view) return
    const at = toModel(view, screen)
    const sheet = drawing.sheet
    const target = sheet && targetAt(sheet, at)
    said = ''
    place = null
    if (ctx.tool.get() === 'pin') {
      say()
      paint()
      pinsAgain()
      host.marks.add({ item, anchor: { in: 'view', view: name, data: markData(item, at, target) }, note: '' }).catch((e: unknown) => {
        if (dead) return
        said = reason(e)
        say()
      })
      return
    }
    if (target) select(target)
    else if (sheet) {
      // Bare paper lets go of what is held of this board, and of no other item's.
      const { refs } = host.selection.get()
      if (refs.length && restsOf(host.selection.get()).length === refs.length) host.selection.set([])
    }
    say()
    paint()
    pinsAgain()
  }

  const local = (e: MouseEvent): Pt => {
    const box = stage.getBoundingClientRect()
    return { x: e.clientX - box.left, y: e.clientY - box.top }
  }
  const onAPin = (e: Event): boolean => (e.target as Element).closest('button') !== null

  function setHover(next: Target | null, at?: Pt): void {
    const sheet = sheetNow()
    if (JSON.stringify(next) !== JSON.stringify(hover)) {
      hover = next
      paint()
    }
    stage.toggleAttribute('data-over', hover !== null)
    if (!hover || !sheet || !at) return hideTag()
    const { head, lines } = words(sheet, drawing!.circuit, hover)
    showTag([head, ...lines], at)
  }

  stage.addEventListener('pointerdown', (e) => {
    if ((e.button !== 0 && e.button !== 1) || !view || !drawing || onAPin(e)) return
    // The middle button would start the browser's own scrolling.
    e.preventDefault()
    stage.setPointerCapture?.(e.pointerId)
    press = { ...local(e), view, button: e.button, dragged: false }
  })
  stage.addEventListener('pointermove', (e) => {
    const at = local(e)
    if (!press) {
      // A pin says its own words.
      if (onAPin(e)) return setHover(null)
      const sheet = sheetNow()
      return setHover(sheet && view ? targetAt(sheet, toModel(view, at)) : null, at)
    }
    if (!press.dragged && Math.hypot(at.x - press.x, at.y - press.y) <= DRAG_SLOP) return
    press.dragged = true
    root.setAttribute('data-panning', '')
    setHover(null)
    moveTo({ ...press.view, tx: press.view.tx + at.x - press.x, ty: press.view.ty + at.y - press.y })
  })
  const release = (): typeof press => {
    const was = press
    press = null
    root.removeAttribute('data-panning')
    return was
  }
  stage.addEventListener('pointerup', (e) => {
    const was = release()
    if (was && !was.dragged && was.button === 0) click(local(e))
  })
  stage.addEventListener('pointercancel', release)
  stage.addEventListener('pointerleave', () => setHover(null))
  stage.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      if (!view || !drawing) return
      hideTag()
      moveTo(zoomAt(view, local(e), WHEEL ** -e.deltaY))
    },
    { passive: false }
  )
  refit.addEventListener('click', () => {
    view = null
    if (keep) kept.delete(keep)
    stand()
  })

  const tools = (): void => {
    const pin = ctx.tool.get() === 'pin'
    root.dataset.tool = pin ? 'pin' : 'none'
    hint.textContent = `${pin ? 'Click to put a pin' : 'Click a part, pin or wire'} · drag pans · scroll zooms`
  }
  tools()

  const resized = new ResizeObserver(() => stand())
  resized.observe(stage)
  const offs = [
    ctx.tool.on(tools),
    ctx.onBuild(load),
    host.marks.on((marks) => pinsAgain(marks.filter((mark) => mark.item === item))),
    host.selection.on((selection) => {
      // The person's own click in a view of pino's moves nothing; what is shown from elsewhere is framed.
      const show = selection.from === 'agent' || selection.from === 'person'
      // A place shown stays marked while a view of pino's selects, as the press of a pin does.
      if (!selection.from.startsWith('view:')) place = null
      said = ''
      unframed = !sheetNow() && show
      follow(show)
      say()
      paint()
      stand()
    })
  ]
  load()
  offs.push(
    ctx.onShow((data) => {
      showPlace(data)
      if (drawing) all()
    })
  )

  return () => {
    dead = true
    if (framing && frame !== null) cancelAnimationFrame(frame)
    resized.disconnect()
    for (const off of offs) off()
    pins.destroy()
    el.replaceChildren()
  }
}

export const schematicView = (host: UiHost): ViewDef => ({
  mount: (el, ctx) => mount(host, el, ctx),
  capture: (_options, size, ctx) => sheetPicture(host, ctx, size)
})
