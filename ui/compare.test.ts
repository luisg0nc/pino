import { expect, test } from 'vitest'
import { listedWords, movedParts, partsOnlyIn } from './compare'

const pose = { x: 0, y: 0, rot: 0, back: false }

test('the parts that moved are the designators the diff names, each once', () => {
  const data = { moved: [{ part: 'R1', ref: 'ctl/R1', from: pose, to: pose }, { part: 'U1', from: pose, to: pose }, { part: 'R1' }], nets: [], truncated: false }
  expect(movedParts(data)).toEqual({ parts: ['R1', 'U1'], truncated: false })
  expect(movedParts({ ...data, truncated: true })!.truncated).toBe(true)
})

test('data that is not the diff’s says nothing, and an entry that names no part is left out', () => {
  for (const data of [null, undefined, 'moved', [], {}, { moved: 'R1' }]) expect(movedParts(data)).toBeNull()
  expect(movedParts({ moved: [null, {}, { part: 4 }, { part: '' }, { part: 'C1' }] })).toEqual({ parts: ['C1'], truncated: false })
})

test('the parts one circuit has and another lacks, in the order the first lists them', () => {
  const circuit = (...refs: string[]) => ({ parts: refs.map((ref) => ({ ref, pins: [] })), nets: [] })
  expect(partsOnlyIn(circuit('J1', 'R7', 'D2'), circuit('J1'))).toEqual(['R7', 'D2'])
  expect(partsOnlyIn(circuit('J1'), circuit('J1', 'R7'))).toEqual([])
})

test('a long list of parts is cut, and the rest counted', () => {
  expect(listedWords(['R1'])).toBe('R1')
  expect(listedWords(['R1', 'R2', 'R3'])).toBe('R1, R2, R3')
  expect(listedWords(Array.from({ length: 11 }, (_, i) => `R${i + 1}`))).toBe('R1, R2, R3, R4, R5, R6, R7, R8 and 3 more')
})
