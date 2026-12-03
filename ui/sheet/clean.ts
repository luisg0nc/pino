// KiCad's schematic SVG made fit to stand in the page. It is a file of a build, so it is untrusted text: it is parsed
// as XML, and what the page gets is nodes made anew, with only the elements, attributes and style declarations listed
// here. Nothing is taken out of the text and nothing is put in the page as markup. On the way, KiCad's colours become
// pino's (`KICAD_COLOURS`, ported from pino at 1f9cdc7, app/src/renderer/sheet/ink.ts).

const SVG = 'http://www.w3.org/2000/svg'
const XLINK = 'http://www.w3.org/1999/xlink'

/** KiCad's colours in the export, and the ink each becomes. */
export const KICAD_COLOURS: Record<string, string> = {
  '#840000': 'var(--pino-sch-ink)',
  '#FFFFC2': 'var(--pino-sch-fill)',
  '#009600': 'var(--pino-sch-wire)',
  '#006464': 'var(--pino-sch-net)',
  '#A90000': 'var(--pino-sch-pin)',
  '#0000C2': 'var(--pino-sch-block)',
  '#000084': 'var(--pino-sch-block)',
  '#DC090D': 'var(--fail)',
  '#9B9B98': 'var(--pino-sch-dnp)',
  '#939390': 'var(--pino-sch-dnp)',
  '#F5F4EF': 'var(--pino-sch-paper)',
  '#000000': 'var(--pino-sch-ink)'
}

/** What a drawing is made of. A link (`a`) is not among them: what it holds is drawn, as a group. */
const ELEMENTS = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan', 'desc', 'defs', 'symbol', 'use'])
/** The elements whose words are part of the drawing. */
const WORDED = new Set(['text', 'tspan', 'desc'])

/** How a shape or its words are drawn: as an attribute or as a declaration of a style. */
const PRESENTATION = [
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
  'stroke-dasharray', 'stroke-dashoffset', 'opacity', 'font-family', 'font-size', 'font-style', 'font-weight', 'text-anchor', 'dominant-baseline'
]
const DECLARATIONS = new Set(PRESENTATION)
const ATTRIBUTES = new Set([
  ...PRESENTATION,
  'viewBox', 'preserveAspectRatio', 'd', 'points', 'transform', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'dx', 'dy',
  'width', 'height', 'textLength', 'lengthAdjust'
])

/** What no value may hold: what fetches, and the escape of CSS, with which it could be spelt unseen. */
const BARRED = /url\s*\(|@import|\\/i
/** The one function a declaration of a style may call. */
const COLOUR_CALL = /rgba?\([\d\s.,%]*\)/gi

/**
 * How many drawings have been cleaned. Before an id of a drawing's goes a prefix of that drawing's own: it would
 * otherwise be one of the page's, which may hold two drawings, as Compare does.
 */
let cleaned = 0
const FRAGMENT = /^#([\w.:-]+)$/
/** No drawing of KiCad's is nested near as deep. */
const MOST_DEEP = 100

const mapped = (value: string): string | undefined => KICAD_COLOURS[value.toUpperCase()]

/** The declarations of a style that may stay, by property, the last of each. */
function declarations(style: string): Map<string, string> {
  const kept = new Map<string, string>()
  for (const one of style.split(';')) {
    const colon = one.indexOf(':')
    const name = one.slice(0, Math.max(colon, 0)).trim().toLowerCase()
    const value = one.slice(colon + 1).trim()
    if (!DECLARATIONS.has(name) || !value || BARRED.test(value) || /[(@{}]/.test(value.replace(COLOUR_CALL, ''))) continue
    kept.set(name, name === 'fill' || name === 'stroke' ? (mapped(value) ?? value) : value)
  }
  return kept
}

/** Puts on `to` what of `from`'s attributes may stay. `prefix` goes before each id of the drawing's. */
function copyAttributes(from: Element, to: Element, prefix: string): void {
  const style = declarations(BARRED.test(from.getAttribute('style') ?? '') ? '' : (from.getAttribute('style') ?? ''))
  /** The colours of KiCad's given as attributes: they go into the style, where `var()` is read. */
  const coloured = new Map<string, string>()
  for (const { namespaceURI, localName, value } of from.attributes) {
    if (BARRED.test(value)) continue
    if (localName === 'href' && (namespaceURI === null || namespaceURI === XLINK)) {
      const target = FRAGMENT.exec(value)?.[1]
      if (target !== undefined && to.localName === 'use') to.setAttribute('href', `#${prefix}${target}`)
      continue
    }
    if (namespaceURI !== null) continue
    if (localName === 'id') to.setAttribute('id', `${prefix}${value}`)
    if (!ATTRIBUTES.has(localName)) continue
    const colour = localName === 'fill' || localName === 'stroke' ? mapped(value) : undefined
    if (colour === undefined) to.setAttribute(localName, value)
    else coloured.set(localName, colour)
  }
  // A declaration of the style overrules the attribute, as in any page.
  const declared = new Map([...coloured, ...style])
  if (declared.size) to.setAttribute('style', [...declared].map(([name, value]) => `${name}:${value}`).join(';'))
}

/** The copy of an element that may stand in the page; null for one that may not, which goes with all it holds. */
function copyOf(from: Element, deep: number, prefix: string): SVGElement | null {
  if (from.namespaceURI !== SVG) return null
  const name = from.localName === 'a' ? 'g' : from.localName
  if (!ELEMENTS.has(name)) return null
  if (deep > MOST_DEEP) throw new Error('The drawing is nested too deep')
  const to = document.createElementNS(SVG, name)
  if (from.localName !== 'a') copyAttributes(from, to, prefix)
  for (const child of from.childNodes) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const copy = copyOf(child as Element, deep + 1, prefix)
      if (copy) to.append(copy)
    } else if (WORDED.has(name) && (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE)) {
      to.append(document.createTextNode(child.textContent ?? ''))
    }
  }
  return to
}

/**
 * The drawing of an SVG file as nodes of this page, as large as the box it is put in. Throws for a text that is no SVG
 * drawing.
 */
export function clean(svgText: string): SVGSVGElement {
  const parsed = new DOMParser().parseFromString(svgText, 'image/svg+xml')
  const root = parsed.documentElement
  const broken = parsed.getElementsByTagName('parsererror').length > 0
  const prefix = `pino-sheet-${++cleaned}-`
  const svg = !broken && root.localName === 'svg' ? (copyOf(root, 0, prefix) as SVGSVGElement | null) : null
  if (!svg) throw new Error('The file is not an SVG drawing')
  svg.setAttribute('width', '100%')
  svg.setAttribute('height', '100%')
  return svg
}
