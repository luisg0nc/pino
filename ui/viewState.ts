// How each board item is looked at, which the Board view draws by and the Layers panel sets, and what the board drawn
// says of its layers, which the panel lists. One for each item, for as long as the module is loaded: it outlives a view
// that is unmounted, and both sides of Compare share it.

import type { ProjectRef } from '@molda/sdk'

export interface BoardLook {
  /** The copper layer looked at: it is drawn over the others. One the board does not have is read as its first. */
  active: string
  pours: boolean
  ratsnest: boolean
  silk: boolean
  netColours: boolean
}

export const DEFAULT_LOOK: BoardLook = { active: 'F.Cu', pours: true, ratsnest: true, silk: true, netColours: false }

/** What the board drawn says of itself. */
export interface DrawnBoard {
  /** Its copper layers, from the top of the stack to the bottom. */
  copper: string[]
  /** Millimetres. */
  thickness: number
  /** The top copper's thickness in micrometres (35 is 1 oz). */
  copperUm: number
}

export interface ViewState {
  look: BoardLook
  /** Null until a board of the item has been drawn. */
  board: DrawnBoard | null
}

type Listener = (state: ViewState) => void

const states = new Map<string, ViewState>()
const listeners = new Map<string, Set<Listener>>()

/** The name an item has here: two projects may each have an item of one id. */
export const viewKey = (project: Pick<ProjectRef, 'id'>, itemId: string): string => `${project.id}/${itemId}`

const held = (key: string): ViewState => states.get(key) ?? { look: DEFAULT_LOOK, board: null }
const copied = ({ look, board }: ViewState): ViewState => ({ look: { ...look }, board: board && { ...board, copper: [...board.copper] } })

function keep(key: string, next: ViewState): void {
  if (JSON.stringify(next) === JSON.stringify(held(key))) return
  states.set(key, copied(next))
  for (const listener of [...(listeners.get(key) ?? [])]) {
    try {
      listener(copied(next))
    } catch (e) {
      console.error(e)
    }
  }
}

export const viewState = {
  get: (key: string): ViewState => copied(held(key)),
  /** Changes how the item is looked at. */
  set: (key: string, look: Partial<BoardLook>): void => keep(key, { ...held(key), look: { ...held(key).look, ...look } }),
  setBoard: (key: string, board: DrawnBoard): void => keep(key, { ...held(key), board }),
  /** Told of each change of the item's. Returns what stops it. */
  on(key: string, fn: Listener): () => void {
    const mine = listeners.get(key) ?? new Set<Listener>()
    listeners.set(key, mine.add(fn))
    return () => void mine.delete(fn)
  }
}

export function forgetViewState(): void {
  states.clear()
  listeners.clear()
}
