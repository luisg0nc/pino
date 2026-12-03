// pino's library: KiCad's symbols and footprints, searched before a footprint is drawn by hand. The engine reads the
// libraries it finds on this computer (`engine/src/pino_kernel/libraries.py`); this is what the app and the agent
// ask of it. An entry is named as board.py names it, `Library:Name`, and a preview is an SVG the engine draws of one.
// The library needs the `libraries` check, so that with none found it is listed as not ready, with pino's own words.

import { join } from 'node:path'
import type { LibraryDef, LibraryEntry, MainHost } from '@molda/sdk'
import { EngineError, type EngineClient } from './client'
import { LIBRARIES_CHECK } from './ready'

/** Less than the app gives each (5 s, 10 s and 30 s), so that the engine's words of a timeout come first. */
const SEARCH_MS = 4_500
const DESCRIBE_MS = 9_000
const PREVIEW_MS = 25_000

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** What the engine answered a search with, held to what an entry is. */
function entriesOf(reply: unknown): LibraryEntry[] {
  const list = isRecord(reply) && Array.isArray(reply.entries) ? reply.entries : []
  return list.flatMap((one): LibraryEntry[] =>
    isRecord(one) && typeof one.id === 'string' && typeof one.name === 'string'
      ? [{ id: one.id, name: one.name, line: typeof one.line === 'string' ? one.line : '', ...(typeof one.group === 'string' ? { group: one.group } : {}) }]
      : []
  )
}

export function libraryDef(engine: Pick<EngineClient, 'request'>): LibraryDef {
  return {
    id: 'kicad',
    name: 'KiCad libraries',
    needs: [LIBRARIES_CHECK],
    async search(query, { limit, signal }) {
      const reply = await engine.request<{ entries?: unknown; more?: unknown }>('library_search', { query, limit }, { timeoutMs: SEARCH_MS, signal })
      const more = typeof reply.more === 'number' && Number.isInteger(reply.more) && reply.more > 0 ? reply.more : 0
      return { entries: entriesOf(reply), more }
    },
    async describe(entryId, signal) {
      const reply = await engine.request<{ words?: unknown; use?: unknown }>('library_describe', { entry: entryId }, { timeoutMs: DESCRIBE_MS, signal })
      if (typeof reply.words !== 'string' || typeof reply.use !== 'string') throw new Error("pino's engine did not describe that entry")
      return { words: reply.words, use: reply.use }
    },
    async preview(entryId, out, signal) {
      try {
        const reply = await engine.request<{ file?: unknown }>('library_preview', { entry: entryId, out }, { timeoutMs: PREVIEW_MS, signal })
        return typeof reply.file === 'string' ? { image: join(out, reply.file) } : null
      } catch (e) {
        // An entry the libraries do not have has no picture. A cancel, a timeout or a crash is the app's to log.
        if (e instanceof EngineError && e.kind === 'refused') return null
        throw e
      }
    }
  }
}

export function registerLibrary(host: MainHost, engine: Pick<EngineClient, 'request'>): void {
  host.library.register(libraryDef(engine))
}
