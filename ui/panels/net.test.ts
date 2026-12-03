import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { netOfRef, netPanel } from './net'
import { panelSetUp, reference } from './testPanels'

afterEach(() => vi.unstubAllGlobals())

const circuit = {
  parts: [
    { ref: 'R10', value: '10k', pins: [{ number: '1', name: '~' }] },
    { ref: 'J1', value: 'USB-C', pins: [{ number: 'A4', name: 'VBUS' }, { number: 'A9', name: 'VBUS' }] },
    { ref: 'R2', value: '', pins: [{ number: '1', name: '1' }] }
  ],
  nets: [
    { name: 'VBUS_IN', pins: [['J1', 'A4'], ['R10', '1'], ['J1', 'A9'], ['R2', '1']] },
    { name: 'a/b c', pins: [['R2', '1']] }
  ]
}
const result = (findings: object[] = [], verdict = 'ok') => ({ verdict, findings })

async function drawn(refs: string[], over: { circuit?: object | null; result?: object | null } = {}) {
  const at = panelSetUp()
  const of = { circuit, result: result(), ...over }
  if (of.circuit) at.put(1, 'circuit.json', JSON.stringify(of.circuit))
  if (of.result) at.put(1, 'result.json', JSON.stringify(of.result))
  at.select(...refs)
  const unmount = at.mount(netPanel(at.host))
  await vi.waitFor(() => expect(at.el.textContent).not.toContain('Reading'))
  return { ...at, unmount }
}

const VERDICT = 'Checked by part and pin, not by name'

test("the selected net's parts in the order a person counts them, with their pins, and its verdict", async () => {
  const at = await drawn(['ctl/net:VBUS_IN'])
  expect(at.lines()).toEqual(['Net VBUS_IN', '4 pins on 3 parts', 'J1 USB-C A4 VBUS, A9 VBUS', 'R2 1', 'R10 10k 1', `${VERDICT} pass`])
})

test('an error of the checks by part and pin on the net fails it; another net’s, or a warning, does not', async () => {
  const wrong = (over: object) => result([{ source: 'netlist', code: 'netlist_mismatch', severity: 'error', message: 'x', nets: ['VBUS_IN'], ...over }])
  const said = async (findings: object) => (await drawn(['ctl/net:VBUS_IN'], { result: findings })).lines().at(-1)
  expect(await said(wrong({}))).toBe(`${VERDICT} fail`)
  expect(await said(wrong({ source: 'expect' }))).toBe(`${VERDICT} fail`)
  expect(await said(wrong({ severity: 'warning' }))).toBe(`${VERDICT} pass`)
  expect(await said(wrong({ nets: ['GND'] }))).toBe(`${VERDICT} pass`)
  expect(await said(wrong({ source: 'drc' }))).toBe(`${VERDICT} pass`)
})

test('the check is not run on a build that failed, or that had no netlist from KiCad, or whose result cannot be read', async () => {
  const said = async (of: object | null) => (await drawn(['ctl/net:VBUS_IN'], { result: of })).lines().at(-1)
  expect(await said(result([], 'failed'))).toBe(`${VERDICT} not run`)
  for (const [code, message] of [['kicad_cli_missing', 'x'], ['netlist_unreadable', 'x'], ['kicad_cli_failed', 'kicad-cli netlist failed: boom']]) {
    expect(await said(result([{ source: 'kernel', code, severity: 'warning', message }]))).toBe(`${VERDICT} not run`)
  }
  expect(await said(result([{ source: 'kernel', code: 'kicad_cli_failed', severity: 'error', message: 'kicad-cli glb failed: boom' }]))).toBe(`${VERDICT} pass`)
  expect(await said(null)).toBe(`${VERDICT} not run`)
})

test('a long net names its first 24 pins and how many more', async () => {
  const pins = Array.from({ length: 30 }, (_, i) => ['U1', String(i + 1)])
  const at = await drawn(['ctl/net:BUS'], { circuit: { parts: [], nets: [{ name: 'BUS', pins }] } })
  expect(at.lines().slice(1, 4)).toEqual(['30 pins on 1 part', `U1 ${Array.from({ length: 24 }, (_, i) => i + 1).join(', ')}`, 'and 6 more pins'])
})

test('follows the selection, to a net of this item alone', async () => {
  const at = await drawn(['ctl/U1', 'other/net:VBUS_IN'])
  expect(at.lines()).toEqual(['Select a net to see its parts and pins.'])
  at.select('ctl/U1', 'ctl/net:a%2Fb%20c')
  await vi.waitFor(() => expect(at.lines()[0]).toBe('Net a/b c'))
  at.select()
  await vi.waitFor(() => expect(at.lines()).toEqual(['Select a net to see its parts and pins.']))
})

test('says in words that the build lacks the net, or its circuit, or that there is no build', async () => {
  expect((await drawn(['ctl/net:GONE'])).lines()).toEqual(['Build #1 has no net GONE.'])
  expect((await drawn(['ctl/net:VBUS_IN'], { circuit: null })).lines()).toEqual(['Build #1 has no circuit.json.'])
  expect((await drawn(['ctl/net:VBUS_IN'], { circuit: { nets: 1 } })).lines()).toEqual(['circuit.json of build #1 cannot be read as a circuit.'])
  const at = await drawn(['ctl/net:VBUS_IN'])
  at.toBuild(null)
  await vi.waitFor(() => expect(at.lines()).toEqual(['No built board yet.']))
  at.unmount()
  expect(at.el.children).toEqual([])
  expect(at.listening()).toBe(0)
})

test('reads what the engine wrote for the reference board', async () => {
  const at = await drawn(['ctl/net:VBUS'], { circuit: JSON.parse(reference('circuit.json')) as object, result: JSON.parse(reference('result.json')) as object })
  expect(at.lines()[0]).toBe('Net VBUS')
  expect(at.lines().join('\n')).toContain('F1')
  expect(at.lines().at(-1)).toBe(`${VERDICT} pass`)
})

test("reads a net's ref as main writes it", () => {
  const pairs = JSON.parse(readFileSync(join(__dirname, '../../test/fixtures/net-refs.json'), 'utf8')) as Array<[string, string]>
  expect(pairs.length).toBeGreaterThan(0)
  for (const [name, rest] of pairs) expect(netOfRef('ctl', `ctl/${rest}`)).toBe(name)
  expect(netOfRef('ctl', 'ctl/U1')).toBeNull()
  expect(netOfRef('ctl', 'ctl/net:')).toBeNull()
  expect(netOfRef('ctl', 'ctl/net:a b')).toBeNull()
  expect(netOfRef('ctl', 'ctl/net:%zz')).toBeNull()
})
