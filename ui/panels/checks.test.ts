import type { BuildProblem } from '@molda/sdk'
import { afterEach, expect, test, vi } from 'vitest'
import { checksPanel } from './checks'
import { button, buttons, panelSetUp } from './testPanels'

afterEach(() => vi.unstubAllGlobals())

/** As the host numbers them: the order of the record, whatever the severity. */
const PROBLEMS: BuildProblem[] = [
  { message: 'silk over a pad', severity: 'warning', code: 'drc/silk', at: { view: 'ctl/board', data: { x: 1, y: 2 } } },
  { message: 'two pins unjoined', severity: 'error', code: 'netlist/netlist_mismatch', ref: 'ctl/U1' },
  { message: '3D model missing', severity: 'info', code: 'model3d/missing' },
  { message: 'no severity said' }
]

async function drawn(problems: BuildProblem[] | null = PROBLEMS, set: (at: ReturnType<typeof panelSetUp>) => void = () => {}) {
  const at = panelSetUp()
  if (problems) at.problems.set(1, problems)
  set(at)
  const unmount = at.mount(checksPanel(at.host))
  await vi.waitFor(() => expect(at.el.textContent).not.toContain('Reading'))
  return { ...at, unmount }
}

test("the build's problems by severity, each with the host's number", async () => {
  const at = await drawn()
  expect(at.lines()).toEqual([
    'Errors: 2',
    '2 two pins unjoined',
    '4 no severity said',
    'Warnings: 1',
    '1 silk over a pad',
    'Notes: 1',
    '3 3D model missing'
  ])
})

test('only a problem with a place or a ref can be pressed', async () => {
  const at = await drawn()
  expect(buttons(at.el).map((one) => one.textContent)).toEqual(['2two pins unjoined', '1silk over a pad'])
})

test("a press asks for the problem to be shown: a place in its own view, a ref on the board", async () => {
  const at = await drawn()
  button(at.el, 'silk over a pad').onclick!()
  await vi.waitFor(() => expect(at.show).toHaveBeenLastCalledWith({ view: 'ctl', problem: 1, build: 1 }))
  button(at.el, 'two pins unjoined').onclick!()
  await vi.waitFor(() => expect(at.show).toHaveBeenLastCalledWith({ view: 'ctl/board', problem: 2, build: 1 }))
})

test("says the host's words when the show is refused, until the next press", async () => {
  const at = await drawn()
  at.show.mockRejectedValueOnce(new Error('ctl/U1 is not one of ctl’s.'))
  button(at.el, 'two pins unjoined').onclick!()
  await vi.waitFor(() => expect(at.lines()[0]).toBe('ctl/U1 is not one of ctl’s.'))
  button(at.el, 'silk over a pad').onclick!()
  await vi.waitFor(() => expect(at.lines()[0]).toBe('Errors: 2'))
})

test("asks nothing of the builds on a press: it names the list's build, and the host says when a newer one has come", async () => {
  const at = await drawn()
  const asked = vi.spyOn(at.host.builds, 'problems')
  // A newer build is on show by the time of the press, and the list still of the older one.
  at.problems.set(2, [{ message: 'board.py failed' }])
  at.show.mockRejectedValueOnce(new Error('ctl has a newer build, #2.'))
  button(at.el, 'silk over a pad').onclick!()
  await vi.waitFor(() => expect(at.lines()[0]).toBe('ctl has a newer build, #2.'))
  expect(at.show).toHaveBeenCalledExactlyOnceWith({ view: 'ctl', problem: 1, build: 1 })
  expect(asked).not.toHaveBeenCalled()
})

test('in Compare the problems are listed and none can be pressed', async () => {
  const at = await drawn(PROBLEMS, (at) => at.comparing())
  expect(at.lines()).toHaveLength(7)
  expect(buttons(at.el)).toEqual([])
})

test('says in words that there is nothing, no build, or why the problems cannot be read', async () => {
  expect((await drawn([])).lines()).toEqual(['Build #1 has no problems.'])
  expect((await drawn(null)).lines()).toEqual(['ctl has no build #1.'])
  const none = await drawn(PROBLEMS, (at) => at.toBuild(null))
  expect(none.lines()).toEqual(['No built board yet.'])
})

test('says that a record that is full may have left some out', async () => {
  const at = await drawn(Array.from({ length: 100 }, (_, i) => ({ message: `problem ${i + 1}`, severity: 'warning' as const })))
  expect(at.lines().at(-1)).toBe('A build keeps its first 100 problems.')
})

test('never draws the problems of an older build over those of the newer one', async () => {
  const at = panelSetUp()
  const answers: Array<(problems: BuildProblem[]) => void> = []
  at.host.builds.problems = () => new Promise((done) => answers.push(done))
  const unmount = at.mount(checksPanel(at.host))
  at.toBuild(2)
  expect(answers).toHaveLength(2)
  answers[1]!([{ message: 'of the newer' }])
  await vi.waitFor(() => expect(at.lines()).toContain('1 of the newer'))
  answers[0]!([{ message: 'of the older' }])
  await new Promise((done) => setTimeout(done))
  expect(at.lines()).toContain('1 of the newer')
  unmount()
  expect(at.el.children).toEqual([])
  expect(at.listening()).toBe(0)
})
