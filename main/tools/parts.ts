// JLC parts for Claude: stock, price and class from the engine (jlcsearch behind it), and how to name a part in
// board.py. It asks about no board, so it answers before there is one.

import type { MainHost, ToolDef } from '@molda/sdk'
import { z } from 'zod'
import type { EngineClient } from '../client'
import { MOST_LINES, refused, text } from './reply'

/** Past the 30 s the engine gives a lookup. */
const PARTS_TIMEOUT_MS = 60_000
const DESCRIPTION_MOST = 80

interface PartInfo {
  lcsc: string
  package: string
  description: string
  stock: number | null
  price: number | null
  class: 'basic' | 'preferred' | 'extended'
  checked_at: string | null
  fetched_at: string
}

/** What the engine answers a `parts` job with, as far as it is read here (pino.parts/1). */
interface PartsResult {
  parts: PartInfo[]
  resolved: Array<{ lcsc: string; how: string | null; symbol: string | null; footprint: string | null }>
  headline: string
}

function partLine(p: PartInfo): string {
  const words = p.description.length > DESCRIPTION_MOST ? `${p.description.slice(0, DESCRIPTION_MOST - 1)}…` : p.description
  const stock = p.stock === null ? 'stock not known at JLC' : `stock ${p.stock.toLocaleString('en-US')} at JLC`
  const checked = (p.checked_at ?? p.fetched_at).slice(0, 10)
  const price = p.price === null ? '' : ` · $${p.price} each`
  return `${p.lcsc} · ${p.class} · ${p.package} · ${words} · ${stock} (checked ${checked})${price}`
}

const boardLine = (r: PartsResult['resolved'][number]): string =>
  r.how
    ? `In board.py: lcsc="${r.lcsc}" (pino maps it to ${r.symbol} and ${r.footprint})`
    : `In board.py: lcsc="${r.lcsc}" with symbol= and footprint=: pino has no KiCad part for it, so check the pins against its datasheet.`

function partsAnswer(result: PartsResult): string {
  const lines = result.parts.slice(0, MOST_LINES).map(partLine)
  const left = result.parts.length - lines.length
  return [result.headline, ...lines, ...(left > 0 ? [`and ${left} more: narrow the search`] : []), ...result.resolved.map(boardLine)].join('\n')
}

const PARTS =
  'JLC parts for a pino board: lcsc gives one part by its LCSC number (such as C25804) with how board.py names it; search looks parts up by words (package and basic narrow it). Each answer line says basic, preferred or extended, package, stock and price. Text search leaves out parts whose stock is not known, so look a known number up by lcsc.'

export function partsTool(host: MainHost, engine: Pick<EngineClient, 'job'>): ToolDef {
  return {
    name: 'parts',
    description: PARTS,
    alwaysLoad: true,
    input: {
      lcsc: z.string().optional(),
      search: z.string().optional(),
      package: z.string().optional(),
      basic: z.boolean().optional(),
      limit: z.number().int().min(1).max(20).optional()
    },
    run: async (input, { signal }) => {
      const { lcsc, search, basic, limit, package: size } = input as { lcsc?: string; search?: string; package?: string; basic?: boolean; limit?: number }
      if ((lcsc === undefined) === (search === undefined)) return refused('Give lcsc (a part number) or search (words), one of the two.')
      const asked = lcsc !== undefined ? { action: 'get', lcsc } : { action: 'search', q: search, package: size, basic, limit }
      const body = { ...asked, cache: await host.cache.dir() }
      return text(partsAnswer(await engine.job<PartsResult>('parts', body, { signal, timeoutMs: PARTS_TIMEOUT_MS })))
    }
  }
}
