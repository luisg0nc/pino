import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type PinoApi, pinoApi } from './publish'
import { type BoardSetup, setUpTools } from './tools/testTools'

const root = mkdtempSync(join(tmpdir(), 'molda-pino-publish-'))
let t: BoardSetup
let api: PinoApi
beforeAll(async () => {
  t = setUpTools(root)
  await t.build('ctl')
  api = pinoApi(t.host)
})
afterAll(async () => {
  await t.client.dispose()
  rmSync(root, { recursive: true, force: true })
})

describe('what pino publishes', () => {
  it("gives the board's nets by part and pin, each with its ref", async () => {
    const nets = (await api.nets(t.project, 'ctl'))!
    expect(nets.find((net) => net.name === 'VBUS')).toEqual({
      name: 'VBUS',
      ref: 'ctl/net:VBUS',
      kind: 'supply',
      pins: expect.arrayContaining([{ part: 'U2', pin: '1' }])
    })
    expect(nets.length).toBeGreaterThan(10)
  })

  it("gives the board's parts, each with its ref", async () => {
    const parts = (await api.parts(t.project, 'ctl'))!
    expect(parts.find((one) => one.part === 'U2')).toEqual({
      part: 'U2',
      ref: 'ctl/U2',
      value: 'AP2112K-3.3',
      footprint: 'Package_TO_SOT_SMD:SOT-23-5',
      lcsc: 'C51118',
      description: expect.any(String),
      dnp: false
    })
    expect(parts).toHaveLength(22)
  })

  it('reads the newest good build, past a failed one', async () => {
    await t.build('amp')
    await t.build('amp', '# fake: fail\n')
    expect(await api.parts(t.project, 'amp')).toHaveLength(22)
  })

  it('answers null for no board of pino, and for a board with no good build', async () => {
    t.item('lid', 'torno', 'part')
    t.item('new')
    await t.build('bad', '# fake: fail\n')
    for (const id of ['lid', 'new', 'bad', 'gone']) {
      expect([id, await api.nets(t.project, id), await api.parts(t.project, id)]).toEqual([id, null, null])
    }
  })

  it('answers null once the folder of that build has gone', async () => {
    await t.build('old')
    t.prune('old', 1)
    expect(await api.nets(t.project, 'old')).toBeNull()
  })
})
