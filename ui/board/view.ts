// The Board view: the board of the build the context shows, drawn on a canvas, with what is picked out on a canvas over
// it, and the build's findings and the marks as pins and chips over that. A drag pans (with the Pin tool, the middle
// button), the wheel zooms at the pointer, the Fit button and the F key fit it again, a click selects a part, a pad or a
// net, or with the Pin tool adds a mark.
// Ported in part from pino at 1f9cdc7 (app/src/renderer/board/BoardView.tsx and useCanvas.ts).

import type { Selection } from '@molda/sdk'
import type { UiHost, ViewContext, ViewDef } from '@molda/sdk/ui'
import { onTheme, pinoColours, type PinoColours } from '../colours'
import { viewKey, viewState } from '../viewState'
import { DRAG_SLOP, fit, scaleBar, toModel, toScreen, zoomAt } from '../viewport'
import { comparedOnBoard, type ComparedParts } from './compared'
import {
  activeLayer, bakeFrames, bakeHighlight, bakeRats, drawBoard, drawCompared, drawHighlight, drawPlace, frameBox, netColourFor,
  toBoardSpace, toPaths, type BoardScene, type Highlight, type Rats, type Transform
} from './draw'
import type { BBox, Pt } from './geom'
import { hitTest, Index, nextHit, type Hit, type HitItem } from './hit'
import { loadDrawing, NO_BUILD, type Drawing } from './load'
import { boardPicture } from './look'
import { markAnchor, markLayer, viewMarks } from './marks'
import { clusterPins, pinLayer, placeOf, positioned, type Pinned, type Place } from './pins'
import { boxOfTarget, missingWords, readRef, refOf, targetOfHit, toBoard, toKicad, wordsOf, type Target } from './refs'

/** How near a click must come to a thing it misses, in px. */
const NEAR = 4
const WHEEL = 1.0015

const CSS = `
.pino-board {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--pino-paper);
  user-select: none;
}
.pino-board-copper,
.pino-board-over {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.pino-board-over {
  touch-action: none;
  cursor: default;
}
.pino-board[data-tool="pin"] .pino-board-over {
  cursor: crosshair;
}
.pino-board[data-panning="true"] .pino-board-over {
  cursor: grabbing;
}
.pino-board-tip,
.pino-board-scale,
.pino-board-notes p {
  margin: 0;
  padding: 3px 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-control);
  background: var(--raised);
  color: var(--ink);
  font: 12px/1.4 var(--font-ui);
}
.pino-board-tip {
  position: absolute;
  top: 0;
  left: 0;
  white-space: nowrap;
  pointer-events: none;
}
.pino-board-tip[hidden] {
  display: none;
}
.pino-board-notes {
  position: absolute;
  left: 8px;
  bottom: 8px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  max-width: calc(100% - 140px);
  pointer-events: none;
}
.pino-board-scale {
  position: absolute;
  right: 8px;
  bottom: 8px;
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--ink-2);
  font-family: var(--font-mono);
  pointer-events: none;
}
.pino-board-scale[hidden] {
  display: none;
}
.pino-board .pino-board-fit {
  position: absolute;
  top: 8px;
  right: 8px;
  background: var(--raised);
}
.pino-board .pino-board-fit[hidden] {
  display: none;
}
.pino-board-bar {
  display: block;
  height: 5px;
  border: solid var(--ink-2);
  border-width: 0 1px 1px;
}
`

/**
 * Where the person left each item's board by panning or zooming, kept while the module is loaded. Nothing else is kept:
 * a view that is mounted off the screen to be pictured is of the picture's size, and an item's board is fitted when the
 * person first opens it. A side of Compare keeps no place and takes none: each fits its own board.
 */
const left = new Map<string, Transform>()

export const forgetBoardViews = (): void => left.clear()

/** Whether a key pressed on this is being written into it. */
function typing(target: EventTarget | null): boolean {
  const el = target as (Partial<HTMLElement> & EventTarget) | null
  return el?.isContentEditable === true || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el?.tagName ?? '')
}

/** What is to be framed once there is a board and a size to frame it in. */
type Pending = { kind: 'selection' } | { kind: 'place'; place: Place }

function mount(host: UiHost, el: HTMLElement, ctx: ViewContext): () => void {
  const doc = el.ownerDocument
  const key = viewKey(ctx.project, ctx.item.id)
  /** Where in `left` the person's place of this view is kept; null for a side of Compare. */
  const keep = ctx.compare ? null : key
  const item = ctx.item.id
  const viewName = `${item}/board`
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] => {
    const made = doc.createElement(tag)
    made.className = className
    return made
  }

  const style = make('style', '')
  style.textContent = CSS
  const root = make('div', 'pino-board')
  const copper = make('canvas', 'pino-board-copper')
  copper.setAttribute('role', 'img')
  copper.setAttribute('aria-label', `The board of ${item}`)
  const over = make('canvas', 'pino-board-over')
  over.setAttribute('aria-hidden', 'true')
  root.append(copper, over)
  const pins = pinLayer(root, (cluster) => {
    const [first] = cluster.members
    place = first!
    const ref = first!.problem.ref
    if (ref !== undefined && readRef(item, ref) !== null) host.selection.set([ref])
    schedule(false)
  })
  const chips = markLayer(root)
  const tip = make('div', 'pino-board-tip')
  tip.hidden = true
  const notes = make('div', 'pino-board-notes')
  notes.setAttribute('role', 'status')
  const bar = make('div', 'pino-board-scale')
  bar.hidden = true
  const barLine = make('i', 'pino-board-bar')
  const barWords = make('span', '')
  bar.append(barLine, barWords)
  const fitButton = make('button', 'pino-board-fit molda-button molda-button-line')
  fitButton.type = 'button'
  fitButton.textContent = 'Fit'
  fitButton.title = 'Fit the board (F)'
  fitButton.setAttribute('aria-keyshortcuts', 'F')
  fitButton.hidden = true
  root.append(tip, notes, bar, fitButton)
  el.replaceChildren(style, root)

  let drawing: Drawing | null = null
  /** What is made once for the drawing in hand. */
  let baked: { scene: BoardScene; index: Index; rats: Rats; pins: Pinned[]; compared: ComparedParts | null; frames: Path2D | null } | null = null
  /** Why there is no drawing. */
  let why = ''
  let transform: Transform | null = (keep && left.get(keep)) || null
  let pending: Pending | null = null
  let selection: Selection = host.selection.get()
  /** The selection as it is marked on the board in hand. */
  let marked: { tone: 'shown' | 'selected'; paths: Highlight | null; missing: string[] } = { tone: 'selected', paths: null, missing: [] }
  /** A place that was shown, which is ringed until the person goes on. */
  let place: Place | null = null
  /** What the app refused, said until the next click. */
  let refused = ''
  /** The theme's colours, and each net's by them: read once for a theme and a board, not for each frame. */
  let colours: PinoColours | null = null
  let netColourOf: ((net: string) => string | null) | null = null
  let size = { w: 0, h: 0, dpr: 1 }
  let tool = ctx.tool.get()
  let gone = false
  let loads = 0

  // ---- what is drawn, a frame at a time
  let frameAsked = false
  let handle = 0
  /** The board itself is to be drawn again, not only what lies over it. */
  let boardStale = true

  const schedule = (board = true): void => {
    boardStale ||= board
    if (frameAsked || gone) return
    frameAsked = true
    handle = requestAnimationFrame(() => {
      frameAsked = false
      frame()
    })
  }

  const say = (lines: string[]): void => {
    const next = lines.filter(Boolean)
    if (next.join('\n') === [...notes.children].map((p) => p.textContent).join('\n')) return
    notes.replaceChildren(
      ...next.map((line) => {
        const p = make('p', '')
        p.textContent = line
        return p
      })
    )
  }

  /** The selection's targets of this item, with why any cannot be marked. */
  const mark = (): void => {
    const missing: string[] = []
    const targets: Target[] = []
    for (const ref of selection.refs) {
      if (ref !== item && !ref.startsWith(`${item}/`)) continue
      const target = readRef(item, ref)
      if (target === null) missing.push(`${ref} is nothing the board view draws.`)
      else if (target !== 'board' && drawing) {
        const lacks = missingWords(drawing.board, target)
        if (lacks === null) targets.push(target)
        else missing.push(lacks)
      }
    }
    marked = {
      tone: selection.from === 'agent' || selection.from === 'person' ? 'shown' : 'selected',
      paths: drawing && targets.length ? bakeHighlight(drawing.board, targets) : null,
      missing
    }
  }

  /** The box of what was shown, in the file's frame; null when the board has none of it. */
  const shownBox = (wanted: Pending): BBox | null => {
    if (wanted.kind === 'place') {
      const at = toKicad(wanted.place)
      return { x0: at.x, y0: at.y, x1: at.x, y1: at.y }
    }
    const boxes = selection.refs.flatMap((ref) => {
      const target = readRef(item, ref)
      if (target === null) return []
      const box = target === 'board' ? drawing!.board.box : boxOfTarget(drawing!.board, target)
      return box ? [box] : []
    })
    if (!boxes.length) return null
    return {
      x0: Math.min(...boxes.map((b) => b.x0)),
      y0: Math.min(...boxes.map((b) => b.y0)),
      x1: Math.max(...boxes.map((b) => b.x1)),
      y1: Math.max(...boxes.map((b) => b.y1))
    }
  }

  const frame = (): void => {
    say(drawing ? [...drawing.said, ...(baked?.compared?.said ?? []), ...marked.missing, refused] : [why])
    if (!drawing || !baked || !size.w || !size.h) return
    if (pending) {
      const box = shownBox(pending)
      if (box) {
        transform = frameBox(box, size.w, size.h)
        boardStale = true
      }
      pending = null
    }
    transform ??= fit(drawing.board.box, size.w, size.h)
    colours ??= pinoColours()
    netColourOf ??= netColourFor(drawing.nets, colours)
    const at = transform
    for (const canvas of [copper, over]) {
      const w = Math.max(1, Math.round(size.w * size.dpr))
      const h = Math.max(1, Math.round(size.h * size.dpr))
      // Setting a canvas's size clears it, so only a change is set.
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
        boardStale = true
      }
    }
    const { look } = viewState.get(key)
    const active = activeLayer(drawing.board, look.active)
    if (boardStale) {
      boardStale = false
      drawBoard(
        copper.getContext('2d')!,
        baked.scene,
        at,
        size.dpr,
        { ...look, active, layers: drawing.board.copper, netColourOf },
        colours,
        baked.rats
      )
    }
    const top = over.getContext('2d')!
    top.setTransform(1, 0, 0, 1, 0, 0)
    top.clearRect(0, 0, over.width, over.height)
    const px = toBoardSpace(top, at, size.dpr)
    if (baked.frames) drawCompared(top, baked.frames, colours, px)
    if (marked.paths) drawHighlight(top, marked.paths, marked.tone, colours, px)
    if (place) drawPlace(top, toKicad(place), colours, px)

    const onScreen = (p: Pt): Pt => toScreen(at, toKicad(p))
    pins.update(clusterPins(baked.pins, onScreen))
    chips.update(viewMarks(host.marks.list(item), viewName).map(({ mark: one, x, y }) => ({ mark: one, at: onScreen({ x, y }) })))
    const scale = scaleBar(at.scale)
    bar.hidden = false
    barLine.style.width = `${scale.px}px`
    barWords.textContent = `${scale.mm} mm`
    root.dataset.view = `${at.scale} ${at.tx} ${at.ty}`
  }

  // ---- the build
  const draw = (next: Drawing | null, reason: string): void => {
    drawing = next
    why = reason
    const compared = next && ctx.compare ? comparedOnBoard(ctx.compare, next.build, next.board) : null
    baked = next && {
      scene: toPaths(next.board),
      index: new Index(next.board),
      rats: bakeRats(next.rats),
      pins: positioned(next.problems, viewName),
      compared,
      frames: compared && bakeFrames(compared.boxes)
    }
    held = null
    netColourOf = null
    fitButton.hidden = !next
    if (next) {
      const { copper: layers, thickness, copperUm } = next.board
      if (!ctx.compare) viewState.setBoard(key, { copper: layers, thickness, copperUm })
      root.dataset.build = String(next.build)
      root.dataset.source = next.source
      root.dataset.parts = String(next.board.footprints.length)
      if (compared) root.dataset.moved = compared.parts.join(' ')
    } else {
      for (const name of ['build', 'source', 'parts', 'view', 'moved']) delete root.dataset[name]
      for (const canvas of [copper, over]) canvas.width = 0
      pins.update([])
      chips.update([])
      bar.hidden = true
      tip.hidden = true
    }
    mark()
    schedule()
  }

  const load = (): void => {
    const mine = ++loads
    const still = (): boolean => !gone && mine === loads
    loadDrawing(host, ctx).then(
      (loaded) => {
        if (!still() || loaded.state === 'stale') return
        if (loaded.state === 'ok') draw(loaded.drawing, '')
        else draw(null, loaded.state === 'missing' ? loaded.why : NO_BUILD)
      },
      (e: unknown) => {
        console.error(e)
        if (still()) draw(null, `The board could not be drawn: ${e instanceof Error ? e.message : String(e)}`)
      }
    )
  }

  /** The number of the last build there was to draw. */
  let building = ctx.build?.number
  /** The build to draw has changed: a place that was shown was one of the build before, if there was one. */
  const rebuilt = (): void => {
    const next = ctx.build?.number
    if (next !== undefined && building !== undefined && next !== building) {
      place = null
      if (pending?.kind === 'place') pending = null
      schedule(false)
    }
    building = next ?? building
    load()
  }

  // ---- the selection, and what is shown
  const selected = (next: Selection): void => {
    selection = next
    // What Claude or the person showed is brought into sight; what a view selects is already looked at.
    if (next.refs.some((ref) => ref === item || ref.startsWith(`${item}/`))) {
      if (next.from === 'agent' || next.from === 'person') {
        pending = { kind: 'selection' }
        place = null
      }
    }
    mark()
    schedule(false)
  }

  const shown = (data: unknown): void => {
    const next = placeOf(data)
    if (!next) return
    place = next
    pending = { kind: 'place', place: next }
    if (next.layer !== undefined && (!drawing || drawing.board.copper.includes(next.layer))) viewState.set(key, { active: next.layer })
    schedule()
  }

  // ---- the pointer
  /** Where the person moves the board to, which is where they find it again. */
  const moveTo = (next: Transform): void => {
    transform = next
    if (keep) left.set(keep, next)
    schedule()
  }

  /** A press that may yet be a drag. `pans` when a drag of this button moves the board. */
  let press: { at: Pt; transform: Transform; button: number; pans: boolean; dragged: boolean } | null = null
  /** Where the last click was and what it took, so that the same place again takes what is under it. */
  let held: { at: Pt; item: HitItem } | null = null

  const local = (e: { clientX: number; clientY: number }): Pt => {
    const box = root.getBoundingClientRect()
    return { x: e.clientX - box.left, y: e.clientY - box.top }
  }

  const hitsAt = (screen: Pt): Hit[] => {
    if (!drawing || !baked || !transform) return []
    const active = activeLayer(drawing.board, viewState.get(key).look.active)
    return hitTest(baked.index, toModel(transform, screen), { visible: new Set(drawing.board.copper), active, tol: NEAR / transform.scale })
  }

  const addMark = (screen: Pt): void => {
    const hit = hitsAt(screen)[0]
    const target = hit && targetOfHit(hit)
    const at = toBoard(toModel(transform!, screen))
    const layer = hit?.layer ?? activeLayer(drawing!.board, viewState.get(key).look.active)
    const anchor = markAnchor(viewName, { ...at, layer }, target ? refOf(item, target) : null)
    host.marks.add({ item, anchor, note: '' }).catch((e: unknown) => {
      refused = e instanceof Error ? e.message : String(e)
      schedule(false)
    })
  }

  const click = (screen: Pt): void => {
    if (!drawing || !transform) return
    refused = ''
    place = null
    if (tool === 'pin') addMark(screen)
    else {
      const again = held && Math.hypot(held.at.x - screen.x, held.at.y - screen.y) <= DRAG_SLOP ? held.item : null
      const hit = nextHit(hitsAt(screen), again)
      held = hit && { at: screen, item: hit.target }
      const target = hit && targetOfHit(hit)
      const ref = target ? refOf(item, target) : null
      host.selection.set(ref === null ? [] : [ref])
    }
    schedule(false)
  }

  over.addEventListener('pointerdown', (e) => {
    if ((e.button !== 0 && e.button !== 1) || !transform) return
    // The middle button would otherwise start the browser's own scrolling.
    e.preventDefault()
    over.setPointerCapture(e.pointerId)
    press = { at: local(e), transform, button: e.button, pans: e.button === 1 || tool === 'none', dragged: false }
  })
  over.addEventListener('pointermove', (e) => {
    const at = local(e)
    if (press) {
      const [dx, dy] = [at.x - press.at.x, at.y - press.at.y]
      if (!press.dragged && Math.hypot(dx, dy) <= DRAG_SLOP) return
      press.dragged = true
      tip.hidden = true
      if (!press.pans) return
      root.dataset.panning = 'true'
      moveTo({ ...press.transform, tx: press.transform.tx + dx, ty: press.transform.ty + dy })
      return
    }
    const [hit] = hitsAt(at)
    tip.hidden = !hit
    if (!hit) return
    tip.textContent = wordsOf(hit)
    tip.style.transform = `translate(${Math.round(at.x) + 12}px, ${Math.round(at.y) + 14}px)`
  })
  const release = (): typeof press => {
    const was = press
    press = null
    delete root.dataset.panning
    return was
  }
  over.addEventListener('pointerup', (e) => {
    const was = release()
    if (was && !was.dragged && was.button === 0) click(local(e))
  })
  over.addEventListener('pointercancel', () => void release())
  over.addEventListener('pointerleave', () => {
    tip.hidden = true
  })
  const wheel = (e: WheelEvent): void => {
    // The wheel zooms, over a pin or a chip too, and scrolls nothing.
    e.preventDefault()
    if (!transform) return
    moveTo(zoomAt(transform, local(e), WHEEL ** -e.deltaY))
    tip.hidden = true
  }
  root.addEventListener('wheel', wheel, { passive: false })

  // ---- fitting it again
  /** The whole board in sight, as it opened. */
  const refit = (): void => {
    if (!drawing) return
    if (keep) left.delete(keep)
    transform = null
    pending = null
    tip.hidden = true
    schedule()
  }
  fitButton.addEventListener('click', refit)
  const keyed = (e: KeyboardEvent): void => {
    if (e.key.toLowerCase() !== 'f' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return
    // Not from where something is being written, nor to a view that is off the screen to be pictured.
    if (typing(e.target) || !drawing || root.closest('[inert]')) return
    e.preventDefault()
    refit()
  }
  globalThis.addEventListener('keydown', keyed)

  // ---- what it listens to
  const measure = (): void => {
    size = { w: root.clientWidth, h: root.clientHeight, dpr: globalThis.devicePixelRatio || 1 }
    schedule()
  }
  const sized = new ResizeObserver(measure)
  sized.observe(root)
  const stops = [
    () => sized.disconnect(),
    ctx.onBuild(rebuilt),
    ctx.tool.on((next) => {
      tool = next
      root.dataset.tool = next
    }),
    host.selection.on(selected),
    host.marks.on(() => schedule(false)),
    viewState.on(key, () => schedule()),
    onTheme(() => {
      colours = null
      netColourOf = null
      schedule()
    })
  ]
  root.dataset.tool = tool
  // What was shown before the view was mounted.
  selected(selection)
  // A place is passed as it is listened for, and goes before a ref.
  stops.push(ctx.onShow(shown))
  measure()
  load()

  return () => {
    gone = true
    globalThis.removeEventListener('keydown', keyed)
    cancelAnimationFrame(handle)
    for (const stop of stops) stop()
    pins.destroy()
    chips.destroy()
    el.replaceChildren()
  }
}

export const boardView = (host: UiHost): ViewDef => ({
  mount: (el, ctx) => mount(host, el, ctx),
  capture: (options, size, ctx) => boardPicture(host, ctx, options, size)
})
