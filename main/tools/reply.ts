// How a tool answers: its text capped as pino capped it, at a line.

import type { ToolReply } from '@molda/sdk'

/** The most characters of a tool's text, as the app cuts it, and the most lines of a list before the rest are counted. */
const TEXT_LIMIT = 8000
export const MOST_LINES = 40

/** A text no longer than `limit`, cut at a line, saying how much was left out. */
function capText(said: string, limit: number): string {
  if (said.length <= limit) return said
  const room = limit - 40
  const cut = said.lastIndexOf('\n', room)
  const kept = said.slice(0, cut > room / 2 ? cut : room)
  return `${kept}\n(cut: ${said.length - kept.length} more characters)`
}

/** At most MOST_LINES of a list, and the rest counted. */
export const capped = (lines: string[], more: (left: number) => string): string[] =>
  lines.length <= MOST_LINES ? lines : [...lines.slice(0, MOST_LINES), more(lines.length - MOST_LINES)]

/** `note` is the last line, and is never what is cut. */
export const text = (said: string, note?: string): ToolReply => ({
  text: note ? `${capText(said, TEXT_LIMIT - note.length - 1)}\n${note}` : capText(said, TEXT_LIMIT)
})

export const refused = (said: string): ToolReply => ({ ...text(said), refused: true })
