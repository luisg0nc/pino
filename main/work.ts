// What the engine is doing for each item, so that all of one item's can be cancelled at once: what a kind's `forget`
// does. An item is told apart by its folder, which no two projects share.

export class ItemWork {
  private readonly going = new Map<string, Set<AbortController>>()

  /** Runs `fn` as work of the item. Its signal aborts when `signal` does, and when the item's work is cancelled. */
  async run<T>(item: string, signal: AbortSignal, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const stop = new AbortController()
    const mine = this.going.get(item) ?? new Set()
    this.going.set(item, mine.add(stop))
    try {
      return await fn(AbortSignal.any([signal, stop.signal]))
    } finally {
      mine.delete(stop)
      if (mine.size === 0) this.going.delete(item)
    }
  }

  cancel(item: string): void {
    for (const stop of this.going.get(item) ?? []) stop.abort()
  }
}
