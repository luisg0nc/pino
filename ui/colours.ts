// pino's colours: its own custom properties, `--pino-*`, one set for each theme, and the way a canvas reads them.
// Paper and ink are MOLDA's tokens, and so is what is written; the copper, the silk, the marks and the colours of the
// nets are pino's own. The values are pino's at 1f9cdc7 (app/src/renderer/styles/tokens.css and
// app/src/shared/board/palette.ts).

/** The ten signal and three supply colours of the nets. In the dark each is mixed 62 % with 38 % white. */
const SIGNALS = 10
const SUPPLIES = 3

/**
 * The rules `installColours` puts in the page. In CSS a view names them with `var()`; a canvas reads them with
 * `pinoColours`. A change of theme is MOLDA's, which `prefers-color-scheme` follows.
 *
 * No hue of the nets lies from 235 to 285 degrees: that is the violet of the person's marks, which must stay apart
 * from any copper.
 */
export const PINO_CSS = `
:root {
  /* The board, drawn as a technical drawing: graphite copper on the layer looked at, a pencil tone on the others,
     pours as section hatching. */
  --pino-paper: var(--surface);
  --pino-cu: #2A2F37;
  --pino-cu-far: #CBC6BC;
  --pino-hatch: rgb(42 47 55 / .22);
  --pino-hatch-far: rgb(42 47 55 / .09);
  --pino-silk: #A29D93;
  --pino-rat: #6E6A62;

  /* Pins and chips of marks: the person's in violet, Claude's in orange, and the words on either. */
  --pino-user-mark: #6440C4;
  --pino-agent-mark: #C0502B;
  --pino-on-mark: #FFFFFF;

  /* The schematic: KiCad's sheet in MOLDA's ink. What is written is in a token for text. */
  --pino-sch-paper: var(--surface);
  --pino-sch-ink: var(--ink);
  --pino-sch-fill: var(--raised);
  --pino-sch-wire: var(--ink);
  --pino-sch-net: var(--ink-2);
  --pino-sch-pin: var(--muted);
  --pino-sch-block: var(--muted);
  --pino-sch-dnp: var(--muted);

  --pino-net-signal-0: #2E6DB4;
  --pino-net-signal-1: #5F7F1F;
  --pino-net-signal-2: #B0478C;
  --pino-net-signal-3: #1F8F86;
  --pino-net-signal-4: #7C6A0E;
  --pino-net-signal-5: #3E5FA8;
  --pino-net-signal-6: #4E8A2E;
  --pino-net-signal-7: #A44C7E;
  --pino-net-signal-8: #2A7FA8;
  --pino-net-signal-9: #6B7A16;
  --pino-net-supply-0: #1E7F8C;
  --pino-net-supply-1: #8A6D12;
  --pino-net-supply-2: #9A3F86;
}

@media (prefers-color-scheme: dark) {
  :root {
    --pino-cu: #E6E3DC;
    --pino-cu-far: #464B52;
    --pino-hatch: rgb(230 227 220 / .2);
    --pino-hatch-far: rgb(230 227 220 / .07);
    --pino-silk: #6F747B;
    --pino-rat: #A7A39A;

    --pino-user-mark: #A88BFA;
    --pino-agent-mark: #D97757;
    --pino-on-mark: #1A1C1F;

    --pino-net-signal-0: #7DA4D1;
    --pino-net-signal-1: #9CB074;
    --pino-net-signal-2: #CE8DB8;
    --pino-net-signal-3: #74BAB4;
    --pino-net-signal-4: #AEA36A;
    --pino-net-signal-5: #879CC9;
    --pino-net-signal-6: #91B67D;
    --pino-net-signal-7: #C790AF;
    --pino-net-signal-8: #7BB0C9;
    --pino-net-signal-9: #A3AD6F;
    --pino-net-supply-0: #74B0B8;
    --pino-net-supply-1: #B6A46C;
    --pino-net-supply-2: #C088B4;
  }
}
`

export interface PinoColours {
  paper: string
  ink: string
  muted: string
  /** The signal yellow, a fill only: what Claude shows and what waits for the person. `accentWash` is its tint. */
  accent: string
  accentWash: string
  onAccent: string
  warn: string
  fail: string
  cu: string
  cuFar: string
  hatch: string
  hatchFar: string
  silk: string
  rat: string
  userMark: string
  agentMark: string
  onMark: string
  /** The colours the nets take while net colours are on, by their place among their kind. */
  signals: string[]
  supplies: string[]
  /** The schematic's. */
  sheet: { paper: string; ink: string; fill: string; wire: string; net: string; pin: string; block: string; dnp: string }
  fontUi: string
  fontMono: string
}

/** The colours as the theme has them now, read off the page's root: a canvas knows no `var()`. */
export function pinoColours(): PinoColours {
  const style = getComputedStyle(document.documentElement)
  const of = (name: string): string => style.getPropertyValue(name).trim()
  const pino = (name: string): string => of(`--pino-${name}`)
  const each = (name: string, count: number): string[] => Array.from({ length: count }, (_, i) => pino(`${name}-${i}`))
  const sheet = (name: string): string => pino(`sch-${name}`)
  return {
    paper: pino('paper'),
    ink: of('--ink'),
    muted: of('--muted'),
    accent: of('--accent'),
    accentWash: of('--accent-soft'),
    onAccent: of('--on-accent'),
    warn: of('--warn'),
    fail: of('--fail'),
    cu: pino('cu'),
    cuFar: pino('cu-far'),
    hatch: pino('hatch'),
    hatchFar: pino('hatch-far'),
    silk: pino('silk'),
    rat: pino('rat'),
    userMark: pino('user-mark'),
    agentMark: pino('agent-mark'),
    onMark: pino('on-mark'),
    signals: each('net-signal', SIGNALS),
    supplies: each('net-supply', SUPPLIES),
    sheet: {
      paper: sheet('paper'), ink: sheet('ink'), fill: sheet('fill'), wire: sheet('wire'), net: sheet('net'), pin: sheet('pin'), block: sheet('block'), dnp: sheet('dnp')
    },
    fontUi: of('--font-ui'),
    fontMono: of('--font-mono')
  }
}

/** Calls `fn` at each change of the theme, when what `pinoColours` reads is already the new one. Returns what stops it. */
export function onTheme(fn: () => void): () => void {
  const dark = matchMedia('(prefers-color-scheme: dark)')
  dark.addEventListener('change', fn)
  return () => dark.removeEventListener('change', fn)
}

/**
 * Puts pino's rules in the page's head, where a view or a picture drawn off the screen finds them. Returns what takes
 * them out.
 */
export function installColours(doc: Document): () => void {
  const style = doc.createElement('style')
  style.dataset.pino = 'colours'
  style.textContent = PINO_CSS
  doc.head.append(style)
  return () => style.remove()
}
