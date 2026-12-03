import { afterEach, expect, test, vi } from 'vitest'
import { DEFAULT_LOOK, forgetViewState, viewKey, viewState } from './viewState'

afterEach(forgetViewState)

const ctl = viewKey({ id: 'p1' }, 'ctl')
const board = { copper: ['F.Cu', 'In1.Cu', 'B.Cu'], thickness: 1.6, copperUm: 35 }

test('an item that nothing was said of has pino’s own look and no board', () => {
  expect(viewState.get(ctl)).toEqual({ look: DEFAULT_LOOK, board: null })
  expect(DEFAULT_LOOK).toEqual({ active: 'F.Cu', pours: true, ratsnest: true, silk: true, netColours: false })
})

test('a change of the look reaches who listens to that item, and no other', () => {
  const heard = vi.fn()
  const other = vi.fn()
  const stop = viewState.on(ctl, heard)
  viewState.on(viewKey({ id: 'p1' }, 'psu'), other)
  viewState.set(ctl, { active: 'B.Cu', pours: false })
  expect(heard).toHaveBeenCalledExactlyOnceWith({ look: { ...DEFAULT_LOOK, active: 'B.Cu', pours: false }, board: null })
  expect(viewState.get(ctl).look.active).toBe('B.Cu')
  expect(other).not.toHaveBeenCalled()
  stop()
  viewState.set(ctl, { silk: false })
  expect(heard).toHaveBeenCalledTimes(1)
})

test('items of the same id in two projects are two', () => {
  viewState.set(ctl, { silk: false })
  expect(viewState.get(viewKey({ id: 'p2' }, 'ctl')).look.silk).toBe(true)
})

test('the board drawn says its layers, and only what changes is told', () => {
  const heard = vi.fn()
  viewState.on(ctl, heard)
  viewState.setBoard(ctl, board)
  viewState.setBoard(ctl, { ...board, copper: [...board.copper] })
  viewState.set(ctl, { silk: true })
  expect(heard).toHaveBeenCalledExactlyOnceWith({ look: DEFAULT_LOOK, board })
})

test('one that throws does not stop the others, and what it is handed cannot change the store', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const heard = vi.fn()
  viewState.on(ctl, (state) => {
    state.look.silk = true
    throw new Error('mine')
  })
  viewState.on(ctl, heard)
  viewState.set(ctl, { silk: false })
  expect(heard.mock.calls[0]![0].look.silk).toBe(false)
  expect(viewState.get(ctl).look.silk).toBe(false)
  error.mockRestore()
})
