// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { PINO_CSS } from '../colours'
import { clean, KICAD_COLOURS } from './clean'

const SVG = 'http://www.w3.org/2000/svg'
const reference = readFileSync(resolve(__dirname, '../../test/fixtures/reference-build/schematic.svg'), 'utf8')

const wrap = (inside: string, root = ''): string => `<svg xmlns="${SVG}" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10" ${root}>${inside}</svg>`
/** What is left of a drawing, as text, to look through. */
const left = (inside: string, root = ''): string => clean(wrap(inside, root)).outerHTML
const all = (svg: Element): Element[] => [svg, ...svg.querySelectorAll('*')]
const count = (svg: Element, tag: string): number => svg.getElementsByTagName(tag).length

describe('clean keeps the drawing', () => {
  test("keeps every shape of the reference sheet, its view box and its text, and makes it as large as its box", () => {
    const parsed = new DOMParser().parseFromString(reference, 'image/svg+xml').documentElement
    const out = clean(reference)
    for (const tag of ['g', 'path', 'rect', 'circle', 'text']) expect([tag, count(out, tag)]).toEqual([tag, count(parsed, tag)])
    expect(out.getAttribute('viewBox')).toBe('0.0000 0.0000 419.9890 297.0022')
    expect([out.getAttribute('width'), out.getAttribute('height')]).toEqual(['100%', '100%'])
    expect(out.querySelector('path')!.getAttribute('d')).toBe(parsed.querySelector('path')!.getAttribute('d'))
    expect([...out.querySelectorAll('text')].map((t) => t.textContent)).toEqual([...parsed.querySelectorAll('text')].map((t) => t.textContent))
    expect([...out.querySelectorAll('[transform]')].length).toBe([...parsed.querySelectorAll('[transform]')].length)
    // The title is KiCad's, and a page would show it as a tooltip.
    expect(count(out, 'title')).toBe(0)
  })

  test('gives nodes of the page, in the SVG namespace, ready to stand in it', () => {
    const out = clean(reference)
    expect(out.ownerDocument).toBe(document)
    expect(all(out).every((el) => el.namespaceURI === SVG)).toBe(true)
  })

  test('keeps a use that points within the drawing, with its target renamed so as to be no id of the page', () => {
    const out = clean(wrap('<defs><path id="dot" d="M0 0h1"/></defs><use href="#dot"/><use xlink:href="#dot"/>'))
    const id = out.querySelector('path')!.getAttribute('id')!
    expect(id).toMatch(/^pino-sheet-\d+-dot$/)
    expect([...out.querySelectorAll('use')].map((u) => u.getAttribute('href'))).toEqual([`#${id}`, `#${id}`])
  })

  // Compare stands two drawings in one page, and a use takes the first element of the page that has its id.
  test('gives the ids of each drawing a prefix of its own, which its own uses point at', () => {
    const text = wrap('<defs><path id="dot" d="M0 0h1"/></defs><use href="#dot"/>')
    const both = [clean(text), clean(text)].map((out) => [out.querySelector('path')!.getAttribute('id')!, out.querySelector('use')!.getAttribute('href')!])
    expect(both[0]![0]).not.toBe(both[1]![0])
    for (const [id, href] of both) expect(href).toBe(`#${id}`)
  })

  test('draws what a link holds, and keeps no link', () => {
    const out = clean(wrap('<a href="https://example.org/x" xlink:href="#y" target="_top"><path d="M1 1"/></a>'))
    expect(count(out, 'a')).toBe(0)
    expect(count(out, 'path')).toBe(1)
    expect(out.outerHTML).not.toMatch(/example\.org|href|target/)
  })
})

describe('clean takes out every unsafe thing', () => {
  test.each<[string, string]>([
    ['a script', '<script>alert(1)</script>'],
    ['a script of another namespace', '<h:script xmlns:h="http://www.w3.org/1999/xhtml">alert(1)</h:script>'],
    ['a foreignObject, with all in it', '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">alert</div></foreignObject>'],
    ['an element of HTML', '<iframe xmlns="http://www.w3.org/1999/xhtml" src="https://example.org"/>'],
    ['a style element', '<style>.alert { display: none }</style>'],
    ['an animation, which sets attributes', '<set attributeName="href" to="javascript:alert(1)"/><animate attributeName="href" values="alert"/>'],
    ['an element nothing knows', '<handler>alert(1)</handler>'],
    ['a filter and what it fetches', '<filter><feImage href="https://example.org/alert.png"/></filter>']
  ])('%s', (_what, inside) => {
    const out = left(`${inside}<path d="M2 2"/>`)
    expect(out).not.toMatch(/alert|script|foreignObject|iframe|<style|<set|animate|handler|filter|example\.org/i)
    expect(out).toContain('d="M2 2"')
  })

  // KiCad's sheet has none, and a picture is one more thing a build could have the page fetch.
  test('an image, even one that points within the drawing', () => {
    const out = clean(wrap('<defs><path id="dot" d="M0 0h1"/></defs><image href="#dot" width="2" height="2"/><image xlink:href="data:image/png;base64,AAAA"/>'))
    expect(count(out, 'image')).toBe(0)
  })

  test('event attributes, on the root and on any element', () => {
    const out = left('<g onclick="alert(1)" onLoad="alert(2)"><path d="M2 2" onmouseover="alert(3)"/></g>', 'onload="alert(0)"')
    expect(out).not.toMatch(/alert|onclick|onload|onmouseover/i)
  })

  test('an attribute nothing lists, such as a class, which the page would style', () => {
    expect(left('<path class="molda-button" data-x="1" tabindex="0" d="M2 2"/>')).not.toMatch(/class|data-x|tabindex/)
  })

  test.each<[string, string]>([
    ['another site', 'href="https://example.org/a.svg#x"'],
    ['a javascript address', 'href="javascript:alert(1)"'],
    ['one spelt with an entity', 'xlink:href="&#106;avascript:alert(1)"'],
    ['a file beside the drawing', 'href="other.svg#x"'],
    ['data', 'xlink:href="data:image/png;base64,AAAA"'],
    ['a space before the #', 'href=" #x"']
  ])('the href of a use that leads to %s', (_what, href) => {
    const out = clean(wrap(`<use ${href}/>`))
    expect(out.querySelector('use')!.attributes.length).toBe(0)
  })

  test.each<[string, string]>([
    ['a fill', 'fill="url(https://example.org/p.svg#x)"'],
    ['a url of any case, to a fragment too', 'stroke="URL(#x)"'],
    ['a url spelt with a CSS escape', 'fill="u\\72l(https://example.org/p)"'],
    ['a style', 'style="fill: url(https://example.org/p)"'],
    ['an import', 'style="@import \'https://example.org/a.css\'"'],
    ['an attribute of another name', 'transform="url(x)"']
  ])('an attribute that carries url( or @import: %s', (_what, attribute) => {
    expect(left(`<path ${attribute} d="M2 2"/>`)).not.toMatch(/url\(|@import|example\.org|\\/i)
  })

  test('declarations of a style that are not of how a shape is drawn, and keeps those that are', () => {
    const out = clean(
      wrap(
        '<g style="fill:#000000; position:fixed;stroke-width:0.15;\n width:100vw; background-image: image-set(\'https://example.org/a\' 1x); fill-opacity:1;' +
          ' cursor:wait; stroke: rgb(1, 2, 3); font-family: expression(alert(1)); --x: red"/>'
      )
    )
    const style = out.querySelector('g')!.getAttribute('style')!
    expect(style).toBe('fill:var(--pino-sch-ink);stroke-width:0.15;fill-opacity:1;stroke:rgb(1, 2, 3)')
  })

  test('comments, a doctype and processing instructions', () => {
    const out = clean(`<?xml version="1.0"?><!DOCTYPE svg SYSTEM "https://example.org/x.dtd"><?xml-stylesheet href="https://example.org/a.css"?><svg xmlns="${SVG}"><!-- alert --></svg>`)
    expect(out.outerHTML).not.toMatch(/alert|example\.org/)
    expect(out.childNodes.length).toBe(0)
  })

  test.each<[string, string]>([
    ['is no XML', '<svg xmlns="http://www.w3.org/2000/svg"><path></svg>'],
    ['is HTML', '<img src=x onerror=alert(1)>'],
    ['has another root', '<html xmlns="http://www.w3.org/1999/xhtml"/>'],
    ['has no namespace', '<svg/>'],
    ['is empty', '']
  ])('refuses a file that %s', (_what, text) => {
    expect(() => clean(text)).toThrow('not an SVG drawing')
  })

  test('refuses one nested without end, and does not run out of stack', () => {
    expect(() => clean(wrap('<g>'.repeat(5000) + '</g>'.repeat(5000)))).toThrow()
  })
})

describe("KiCad's colours become pino's", () => {
  test('knows every colour the export of the reference sheet uses, and leaves none of them', () => {
    const used = new Set([...reference.matchAll(/(?:fill|stroke):\s*(#[0-9A-Fa-f]{6})/g)].map((m) => m[1]!.toUpperCase()))
    expect(used.size).toBeGreaterThan(5)
    expect([...used].filter((c) => !(c in KICAD_COLOURS))).toEqual([])
    const out = clean(reference).outerHTML
    for (const colour of Object.keys(KICAD_COLOURS)) expect(out.toUpperCase()).not.toContain(colour)
    for (const name of ['--pino-sch-ink', '--pino-sch-fill', '--pino-sch-wire', '--pino-sch-net', '--pino-sch-pin', '--pino-sch-dnp', '--pino-sch-paper']) {
      expect(out).toContain(`var(${name})`)
    }
  })

  test("maps onto pino's own properties, which are defined, or the token of a failure", () => {
    for (const value of Object.values(KICAD_COLOURS)) {
      const name = /^var\((--[\w-]+)\)$/.exec(value)![1]!
      if (name !== '--fail') expect(PINO_CSS).toContain(`${name}:`)
    }
  })

  test('maps a colour of any case, and one given as an attribute, which a style of its own overrules', () => {
    const out = clean(wrap('<path fill="#ffffc2" stroke="#009600"/><path stroke="#000000" style="stroke:#006464"/><path fill="none" stroke="#123456"/>'))
    const styles = [...out.querySelectorAll('path')].map((p) => [p.getAttribute('fill'), p.getAttribute('stroke'), p.getAttribute('style')])
    expect(styles).toEqual([
      [null, null, 'fill:var(--pino-sch-fill);stroke:var(--pino-sch-wire)'],
      [null, null, 'stroke:var(--pino-sch-net)'],
      ['none', '#123456', null]
    ])
  })
})
