import type { Mark } from '@molda/sdk'
import { expect, test } from 'vitest'
import { FakeElement, fakeContext, NAMED_COLOURS } from '../testDom'
import { markAnchor, markLayer, paintMarks, viewMarks } from './marks'

const mark = (id: string, anchor: Mark['anchor'], more: Partial<Mark> = {}): Mark => ({
  id, item: 'ctl', kind: 'pin', note: '', status: 'draft', by: 'person', madeAt: '2026-11-29T10:00:00.000Z', anchor, ...more
})
const here = (id: string, data: unknown, more: Partial<Mark> = {}) => mark(id, { in: 'view', view: 'ctl/board', data }, more)

test("draws the open marks of this view whose data it can read: none resolved, of another view, of the 3D scene or with data that isn't a place", () => {
  const marks = [
    here('m1', { x: 1, y: 2, layer: 'F.Cu' }),
    here('m2', { x: 3, y: 4 }, { status: 'sent', by: 'agent' }),
    here('m3', { x: 5, y: 6 }, { status: 'resolved' }),
    mark('m4', { in: 'view', view: 'ctl/schematic', data: { x: 1, y: 1 } }),
    mark('m5', { in: 'scene', ref: null, point: [0, 0, 0] }),
    here('m6', { x: 'one' }),
    here('m7', null)
  ]
  expect(viewMarks(marks, 'ctl/board').map(({ mark, x, y }) => [mark.id, x, y])).toEqual([['m1', 1, 2], ['m2', 3, 4]])
})

test('anchors a new mark where the click was, with the layer and what is there', () => {
  expect(markAnchor('ctl/board', { x: 1.234567, y: -2, layer: 'F.Cu' }, 'ctl/U1')).toEqual({ in: 'view', view: 'ctl/board', data: { x: 1.2346, y: -2, layer: 'F.Cu', ref: 'ctl/U1' } })
  expect(markAnchor('ctl/board', { x: 0, y: 0 }, null)).toEqual({ in: 'view', view: 'ctl/board', data: { x: 0, y: 0 } })
})

test("a chip stands on its mark's place with its id, in its maker's colour, and says its note", () => {
  const el = new FakeElement('div')
  const chips = markLayer(el as unknown as HTMLElement)
  chips.update([
    { mark: here('m1', {}, { note: 'move this' }), at: { x: 10.4, y: 20 } },
    { mark: here('m2', {}, { by: 'agent' }), at: { x: 30, y: 40 } }
  ])
  const [mine, theirs] = el.of('pino-mark')
  expect([mine!.textContent, mine!.dataset.by, mine!.title, mine!.style.transform]).toEqual(['m1', 'person', 'move this', 'translate(10px, 20px)'])
  expect(theirs!.dataset.by).toBe('agent')
  chips.update([])
  expect(el.of('pino-mark')).toEqual([])
  chips.destroy()
  expect(el.children).toEqual([])
})

test('a picture has each mark painted with its id on its own colour', () => {
  const { ctx, calls } = fakeContext()
  paintMarks(ctx, [{ mark: here('m1', {}), at: { x: 10, y: 20 } }, { mark: here('m2', {}, { by: 'agent' }), at: { x: 50, y: 60 } }], NAMED_COLOURS)
  expect(calls.filter((c) => c.name === 'fill').map((c) => c.fillStyle)).toEqual(['userMark', 'agentMark'])
  expect(calls.filter((c) => c.name === 'fillText').map((c) => [c.args[0], c.fillStyle])).toEqual([['m1', 'onMark'], ['m2', 'onMark']])
})
