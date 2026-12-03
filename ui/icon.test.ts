// pino's logo, pin one, as its manifest names it: pino's own drawing on a tile of its green, one file for both themes.
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseManifest } from '@molda/sdk'
import { expect, test } from 'vitest'
import manifest from '../toolkit.json'

const ICON = { light: 'icons/pino.svg', small: { light: 'icons/pino-16.svg' } }
const TILE = '<rect x="2" y="2" width="60" height="60" rx="13" fill="#17663A"/>'
const read = (path: string): string => readFileSync(join(resolve(__dirname, '..'), path), 'utf8')
/** The colours a drawing is filled with, each once. */
const colours = (svg: string): string[] => [...new Set([...svg.matchAll(/fill="(#[0-9A-F]{6})"/g)].map((m) => m[1]!))].sort()

test('the manifest names the icon, with no dark file and nothing to warn about', () => {
  expect(manifest.icon).toStrictEqual(ICON)
  const parsed = parseManifest(manifest)
  expect(parsed).toMatchObject({ ok: true, manifest: { icon: ICON } })
  expect(parsed).not.toHaveProperty('warnings')
})

test.each<[string, number]>([
  [ICON.light, 64],
  [ICON.small.light, 16]
])('%s is an SVG under 64 KB, the tile drawn at %d px, that runs and fetches nothing', (path, side) => {
  const svg = read(path)
  expect(svg.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${side}" height="${side}">`)).toBe(true)
  expect(svg).toContain(TILE)
  expect(colours(svg)).toEqual(['#0B2A18', '#17663A', '#FFFFFF'])
  expect(Buffer.byteLength(svg)).toBeLessThan(64 * 1024)
  expect(svg).not.toMatch(/<script|<style|<image|href=|url\(|\son[a-z]+=/)
})

test('pin 1, the top left leg, is the one dark shape, and the pin-1 dot is a hole', () => {
  for (const [path, leg] of [[ICON.light, 'x="10" y="13"'], [ICON.small.light, 'x="2" y="3"']] as const) {
    const svg = read(path)
    expect(svg.match(/fill="#0B2A18"/g)).toHaveLength(1)
    expect(new RegExp(`<rect ${leg}[^>]*fill="#0B2A18"`).test(svg)).toBe(true)
    expect(svg).toContain('fill-rule="evenodd"')
  }
})

test('the small drawing is on the whole pixels of 16: four of the tile’s units to one', () => {
  const [, drawing] = /<g transform="scale\(4\)">([\s\S]*)<\/g>/.exec(read(ICON.small.light))!
  const places = [...drawing!.matchAll(/\s(?:x|y|width|height)="([^"]*)"/g)].map((m) => m[1]!)
  expect(places.length).toBeGreaterThan(0)
  expect(places.filter((one) => !/^\d+$/.test(one))).toEqual([])
})
