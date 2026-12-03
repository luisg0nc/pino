import type { BuildProblem } from '@molda/sdk'
import { expect, test, vi } from 'vitest'
import { FakeElement } from '../testDom'
import { clusterPins, GATHER, pinLayer, placeOf, positioned, type Pinned } from './pins'

const problem = (x: number | null, y: number, severity: BuildProblem['severity'] = 'warning', message = 'm', view = 'ctl/board'): BuildProblem => ({
  message,
  severity,
  ...(x === null ? {} : { at: { view, data: { x, y } } })
})

test('a place is two finite numbers, with a layer where one is said; anything else is none', () => {
  expect(placeOf({ x: 1, y: -2 })).toEqual({ x: 1, y: -2 })
  expect(placeOf({ x: 1, y: -2, layer: 'B.Cu', ref: 'ctl/U1' })).toEqual({ x: 1, y: -2, layer: 'B.Cu' })
  for (const bad of [null, 'x', {}, { x: 1 }, { x: '1', y: 2 }, { x: Infinity, y: 0 }, { x: 0, y: NaN }]) expect(placeOf(bad)).toBeNull()
})

test("the pins of a view are the problems with a place in it, numbered as the host numbers the build's problems", () => {
  const problems = [problem(1, 1), problem(null, 0), problem(2, 2, 'warning', 'm', 'ctl/schematic'), problem(3, 3, 'error'), { message: 'bad', at: { view: 'ctl/board', data: 'no' } }]
  expect(positioned(problems, 'ctl/board').map((p) => [p.n, p.x, p.y])).toEqual([[1, 1, 1], [4, 3, 3]])
  expect(positioned(problems, 'ctl/schematic').map((p) => p.n)).toEqual([3])
  // A problem with no severity is an error, as the app has it.
  expect(positioned([{ message: 'm', at: { view: 'ctl/board', data: { x: 0, y: 0 } } }], 'ctl/board')[0]!.severity).toBe('error')
})

test('gathers pins that would cover one another, under the worst severity among them', () => {
  const pins = positioned([problem(0, 0), problem(0.5, 0), problem(10, 0, 'info'), problem(0.2, 0.3, 'error')], 'ctl/board')
  const clusters = clusterPins(pins, (p) => ({ x: p.x * 20, y: p.y * 20 }), 18)
  expect(clusters.map((c) => [c.members.map((m) => m.n), c.severity])).toEqual([
    [[1, 2, 4], 'error'],
    [[3], 'info']
  ])
  expect(clusters[0]!.at).toEqual({ x: 0, y: 0 })
  // Zoomed in, they part.
  expect(clusterPins(pins, (p) => ({ x: p.x * 100, y: p.y * 100 }), 18)).toHaveLength(4)
})

test('gathers within 24 px: a pin 23 px away joins, one 24 px away stands alone', () => {
  expect(GATHER).toBe(24)
  const pins = positioned([problem(0, 0), problem(23, 0), problem(60, 0), problem(84, 0)], 'ctl/board')
  expect(clusterPins(pins, (p) => ({ x: p.x, y: p.y })).map((c) => c.members.length)).toEqual([2, 1, 1])
})

const at = (p: Pinned) => ({ x: p.x, y: p.y })

function layer() {
  const el = new FakeElement('div')
  const picked = vi.fn()
  const pins = pinLayer(el as unknown as HTMLElement, picked)
  const buttons = () => el.all().filter((one) => one.tag === 'button')
  return { el, picked, pins, buttons }
}

test('draws a button for each pin with its number, or the count of those gathered, and says what it is', () => {
  const { pins, buttons } = layer()
  pins.update(clusterPins(positioned([problem(10, 20, 'error', 'a short'), problem(200, 20, 'warning', 'silk'), problem(201, 20, 'warning', 'courtyard')], 'ctl/board'), at))
  expect(buttons().map((b) => b.textContent)).toEqual(['1', '2'])
  expect(buttons()[0]!.attributes['aria-label']).toBe('Problem 1, an error: a short')
  expect(buttons()[1]!.attributes['aria-label']).toBe('2 problems here, the first number 2: silk')
  expect(buttons()[1]!.dataset.many).toBe('true')
  expect(buttons()[0]!.dataset.severity).toBe('error')
  expect(buttons()[0]!.style.transform).toBe('translate(10px, 20px)')
})

test('a pin that only moved keeps its button, so that the pointer and the focus stay on it', () => {
  const { pins, buttons } = layer()
  const found = positioned([problem(10, 20)], 'ctl/board')
  pins.update(clusterPins(found, at))
  const before = buttons()[0]
  pins.update(clusterPins(found, (p) => ({ x: p.x + 5.4, y: p.y })))
  expect(buttons()[0]).toBe(before)
  expect(before!.style.transform).toBe('translate(15px, 20px)')
})

test('says the words of a pin while it is pointed at or holds the focus, three of them and how many more', () => {
  const { el, pins, buttons } = layer()
  pins.update(clusterPins(positioned([1, 2, 3, 4, 5].map((i) => problem(0, 0, 'warning', `warning ${i}`)), 'ctl/board'), at))
  const tag = el.of('pino-pin-words')[0]!
  expect(tag.hidden).toBe(true)
  buttons()[0]!.fire('pointerenter')
  expect(tag.hidden).toBe(false)
  expect(tag.shown()).toBe('1. warning 1 2. warning 2 3. warning 3 and 2 more')
  buttons()[0]!.fire('pointerleave')
  expect(tag.hidden).toBe(true)
  buttons()[0]!.fire('focus')
  expect(tag.hidden).toBe(false)
  buttons()[0]!.fire('blur')
  expect(tag.hidden).toBe(true)
})

test('a click picks the pin, with what it gathers; a pin that is gone takes its words with it', () => {
  const { el, picked, pins, buttons } = layer()
  const clusters = clusterPins(positioned([problem(0, 0, 'error', 'a short')], 'ctl/board'), at)
  pins.update(clusters)
  buttons()[0]!.fire('pointerenter')
  buttons()[0]!.fire('click')
  expect(picked).toHaveBeenCalledExactlyOnceWith(clusters[0])
  pins.update([])
  expect(buttons()).toEqual([])
  expect(el.of('pino-pin-words')[0]!.hidden).toBe(true)
  pins.destroy()
  expect(el.children).toEqual([])
})
