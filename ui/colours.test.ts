import { THEME_TOKENS } from '@molda/sdk/ui'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { installColours, onTheme, PINO_CSS, pinoColours } from './colours'

const [light = '', dark = ''] = PINO_CSS.split('@media (prefers-color-scheme: dark)')
const declared = (block: string): Record<string, string> => Object.fromEntries([...block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]))
const LIGHT = declared(light)
const DARK = { ...LIGHT, ...declared(dark) }

/** The WCAG contrast of two colours written #rrggbb. */
function contrast(a: string, b: string): number {
  const luminance = (hex: string): number => {
    const channel = (i: number): number => {
      const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    }
    return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2)
  }
  const [more, less] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (more! + 0.05) / (less! + 0.05)
}

/** The hue of a #rrggbb colour, degrees. */
function hueOf(colour: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(colour.slice(i, i + 2), 16)) as [number, number, number]
  const most = Math.max(r, g, b)
  const span = most - Math.min(r, g, b)
  if (!span) return 0
  const sixth = most === r ? ((g - b) / span + 6) % 6 : most === g ? (b - r) / span + 2 : (r - g) / span + 4
  return sixth * 60
}

describe("pino's own properties", () => {
  test("are all pino's: none of MOLDA's tokens is set, and no class of MOLDA's is styled", () => {
    expect(Object.keys(DARK).filter((name) => !name.startsWith('--pino-'))).toEqual([])
    expect(Object.keys(LIGHT).filter((name) => (THEME_TOKENS as readonly string[]).includes(name))).toEqual([])
    expect(PINO_CSS).not.toMatch(/\.molda-/)
  })

  test("name no variable but the tokens the SDK lists and pino's own", () => {
    const named = [...PINO_CSS.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]!)
    expect(named.length).toBeGreaterThan(0)
    expect(named.filter((name) => !(THEME_TOKENS as readonly string[]).includes(name) && !(name in LIGHT))).toEqual([])
  })

  test('change with the theme by prefers-color-scheme on :root alone, and the dark one declares none the light lacks', () => {
    expect([...PINO_CSS.matchAll(/([^{}]+)\{/g)].map((m) => m[1]!.trim())).toEqual([':root', '@media (prefers-color-scheme: dark)', ':root'])
    expect(Object.keys(declared(dark)).filter((name) => !(name in LIGHT))).toEqual([])
  })

  test('are defined from the tokens where they can be: paper on the surface, ink in ink', () => {
    expect(LIGHT['--pino-paper']).toBe('var(--surface)')
    expect(LIGHT['--pino-sch-paper']).toBe('var(--surface)')
    expect(LIGHT['--pino-sch-ink']).toBe('var(--ink)')
    expect(LIGHT['--pino-sch-wire']).toBe('var(--ink)')
  })

  // What is written is written in a token MOLDA keeps readable on its surfaces.
  test.each(['--pino-sch-ink', '--pino-sch-net', '--pino-sch-pin', '--pino-sch-block', '--pino-sch-dnp'])('writes %s in a token for text', (name) => {
    for (const theme of [LIGHT, DARK]) expect(['var(--ink)', 'var(--ink-2)', 'var(--muted)']).toContain(theme[name])
  })

  test.each([
    ['light', LIGHT],
    ['dark', DARK]
  ])("reads the words on a mark's chip at 4.5:1 in the %s theme", (_theme, of) => {
    for (const mark of ['--pino-user-mark', '--pino-agent-mark']) expect(contrast(of['--pino-on-mark']!, of[mark]!)).toBeGreaterThanOrEqual(4.5)
  })

  // The violet of the person's marks stays apart from any copper.
  test.each([
    ['light', LIGHT],
    ['dark', DARK]
  ])('have ten signal and three supply colours in the %s theme, none of them violet, each its own', (_theme, of) => {
    const signals = Array.from({ length: 10 }, (_, i) => of[`--pino-net-signal-${i}`]!)
    const supplies = Array.from({ length: 3 }, (_, i) => of[`--pino-net-supply-${i}`]!)
    for (const one of [...signals, ...supplies]) {
      expect(one).toMatch(/^#[0-9a-f]{6}$/i)
      expect(hueOf(one) >= 235 && hueOf(one) <= 285).toBe(false)
    }
    expect(new Set([...signals, ...supplies]).size).toBe(13)
  })

  test('give the dark theme other net colours than the light one', () => {
    expect(DARK['--pino-net-signal-0']).not.toBe(LIGHT['--pino-net-signal-0'])
    expect(DARK['--pino-cu']).not.toBe(LIGHT['--pino-cu'])
  })
})

afterEach(() => vi.unstubAllGlobals())

/** The root's computed style: every property answers its own name, with the space CSS keeps. */
function computed(): { asked: string[] } {
  const asked: string[] = []
  const root = {}
  vi.stubGlobal('document', { documentElement: root })
  vi.stubGlobal('getComputedStyle', (el: unknown) => ({
    getPropertyValue: (name: string) => (el === root ? (asked.push(name), ` v(${name})`) : '')
  }))
  return { asked }
}

describe('pinoColours', () => {
  test("is read from the root's computed style, as it is now, with no space round a value", () => {
    const { asked } = computed()
    const colours = pinoColours()
    expect(colours.paper).toBe('v(--pino-paper)')
    expect(colours.cu).toBe('v(--pino-cu)')
    expect(colours.accent).toBe('v(--accent)')
    expect(colours.fontMono).toBe('v(--font-mono)')
    expect(colours.sheet.wire).toBe('v(--pino-sch-wire)')
    expect(colours.signals).toHaveLength(10)
    expect(colours.signals[9]).toBe('v(--pino-net-signal-9)')
    expect(colours.supplies).toEqual([0, 1, 2].map((i) => `v(--pino-net-supply-${i})`))
    expect(asked.filter((name) => !name.startsWith('--pino-') && !(THEME_TOKENS as readonly string[]).includes(name))).toEqual([])
  })

  test('asks for no property that is not declared', () => {
    const { asked } = computed()
    pinoColours()
    expect(asked.filter((name) => name.startsWith('--pino-') && !(name in LIGHT))).toEqual([])
    // And each that is declared is one a view is given.
    expect(Object.keys(LIGHT).filter((name) => !asked.includes(name))).toEqual([])
  })
})

describe('onTheme', () => {
  test('calls at each change of the theme, until it is stopped', () => {
    const listeners = new Set<() => void>()
    const matched: string[] = []
    vi.stubGlobal('matchMedia', (query: string) => {
      matched.push(query)
      return {
        addEventListener: (type: string, fn: () => void) => type === 'change' && listeners.add(fn),
        removeEventListener: (type: string, fn: () => void) => type === 'change' && listeners.delete(fn)
      }
    })
    const changed = vi.fn()
    const stop = onTheme(changed)
    expect(matched).toEqual(['(prefers-color-scheme: dark)'])
    listeners.forEach((fn) => fn())
    expect(changed).toHaveBeenCalledTimes(1)
    stop()
    expect(listeners.size).toBe(0)
  })
})

test('installColours puts the rules in the page once for the module, and its answer takes them out', () => {
  const added: Array<{ textContent: string; removed: boolean; remove(): void; dataset: Record<string, string> }> = []
  const doc = {
    createElement: () => {
      const style = { textContent: '', removed: false, dataset: {}, remove: () => void (style.removed = true) }
      return style
    },
    head: { append: (style: (typeof added)[number]) => void added.push(style) }
  } as unknown as Document
  const remove = installColours(doc)
  expect(added.map((style) => style.textContent)).toEqual([PINO_CSS])
  remove()
  expect(added[0]!.removed).toBe(true)
})
