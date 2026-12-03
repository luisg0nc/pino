import type { BuildRecord, MainHost, ProjectRef } from '@molda/sdk'
import { expect, test } from 'vitest'
import { z, type ZodRawShape } from 'zod'
import { boardUi } from './uiBoard'

const project: ProjectRef = { id: 'p1', dir: '/projects/lamp', name: 'lamp' }

const routed = { state: 'current', route: 'routes/ctl/b4eb688c664f', number: 3 }
const record = (number: number, routing: unknown): BuildRecord => ({ number, data: { routing } }) as BuildRecord

function registered(records: BuildRecord[] = [record(2, routed)]) {
  type Handler = Parameters<MainHost['ui']['handle']>[1]
  const handlers = new Map<string, Handler>()
  const options: Array<{ kind: string; view: string; shape: ZodRawShape }> = []
  boardUi({
    toolkit: { id: 'pino', dir: '/toolkits/pino', version: '0.1.0' },
    ui: { handle: (op: string, fn: Handler) => void handlers.set(op, fn), send: () => {} },
    views: { captureOptions: (kind: string, view: string, shape: ZodRawShape) => void options.push({ kind, view, shape }) },
    items: { get: (_project: ProjectRef, id: string) => (id === 'ctl' ? { id, toolkit: 'pino', kind: 'board', dir: '/projects/lamp/ctl' } : null) },
    builds: { latest: () => records }
  } as unknown as MainHost)
  const ask = (body: unknown, from: ProjectRef | null = project) => handlers.get('board.route')!(body, { project: from })
  return { ask, options }
}

test("answers where a build's copper is kept, from what the build's record keeps of its routing", () => {
  const { ask } = registered([record(3, null), record(2, routed)])
  expect(ask({ item: 'ctl', build: 2 })).toEqual({ number: 3, folder: ['routes', 'ctl', 'b4eb688c664f'] })
})

test('answers none for a build with no copper of its own: not routed, stale, running, or with no routing', () => {
  for (const routing of [null, undefined, { ...routed, state: 'stale' }, { ...routed, state: 'running' }, { state: 'none', route: null }]) {
    expect(registered([record(2, routing)]).ask({ item: 'ctl', build: 2 })).toBeNull()
  }
})

// The record is read from a file in the project: what it names may not leave the item's routes.
test('answers none for a route that is not a folder of this board’s routes', () => {
  for (const route of ['routes/psu/abc', 'routes/ctl/../../x', 'routes/ctl/a/b', '/etc', 'routes/ctl/', 7]) {
    expect(registered([record(2, { ...routed, route })]).ask({ item: 'ctl', build: 2 })).toBeNull()
  }
  expect(registered([record(2, { ...routed, number: 'three' })]).ask({ item: 'ctl', build: 2 })).toBeNull()
})

test('answers none for a build, an item or a project it does not have, and refuses a body that is not one', () => {
  const { ask } = registered()
  expect(ask({ item: 'ctl', build: 9 })).toBeNull()
  expect(ask({ item: 'psu', build: 2 })).toBeNull()
  expect(ask({ item: 'ctl', build: 2 }, null)).toBeNull()
  for (const body of [null, {}, { item: 'ctl' }, { item: 7, build: 2 }, { item: 'ctl', build: '2' }]) expect(() => ask(body)).toThrow(/item and a build/)
})

test("declares what look may ask of the board view: a layer, a net, a ref and the ratsnest, each of them optional", () => {
  const { options } = registered()
  expect(options.map((o) => [o.kind, o.view, Object.keys(o.shape).sort()])).toEqual([['board', 'board', ['layer', 'net', 'ratsnest', 'ref']]])
  const read = z.object(options[0]!.shape)
  expect(read.parse({})).toEqual({})
  expect(read.parse({ layer: 'B.Cu', net: 'GND', ref: 'ctl/U1', ratsnest: false })).toEqual({ layer: 'B.Cu', net: 'GND', ref: 'ctl/U1', ratsnest: false })
  expect(read.safeParse({ ratsnest: 'no' }).success).toBe(false)
})
