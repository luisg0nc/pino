// What the scene draws of a board, on the board.glb KiCad 10 wrote of the reference board with pino's origin
// (test/fixtures/reference-build). How KiCad names what is in it was read off that file and others it wrote.

import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { boardRefs, boardScene, type Gltf, gltfOf } from './scene'

const FIXTURE = fileURLToPath(new URL('../test/fixtures/reference-build/', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'molda-pino-scene-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const read = (name: string): string => readFileSync(join(FIXTURE, name), 'utf8')
const reference = (): Gltf => gltfOf(readFileSync(join(FIXTURE, 'board.glb')))!
const designators = (): string[] => (JSON.parse(read('circuit.json')) as { parts: Array<{ ref: string }> }).parts.map((part) => part.ref)

/** The parts of the reference board that KiCad drew: the models of J1 and U1 were not on the computer that built it. */
const DRAWN = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7', 'D1', 'D2', 'F1', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R9', 'SW1', 'U2']

/** The nodes under the file's one root. */
const top = (gltf: Gltf) => gltf.nodes![gltf.scenes![0].nodes![0]].children!.map((i) => gltf.nodes![i] as { name?: string; children?: number[]; translation?: number[] })

function folder(files: string[] = ['board.glb', 'circuit.json']): string {
  const out = mkdtempSync(join(root, 'out-'))
  for (const name of files) copyFileSync(join(FIXTURE, name), join(out, name))
  return out
}

describe("a board's ref map", () => {
  it("names each footprint's node by its designator, and the board's layers the board", () => {
    const map = boardRefs(reference(), designators())
    const boards = Object.entries(map.nodes).filter(([, rest]) => rest === 'board')
    expect(Object.fromEntries(Object.entries(map.nodes).filter(([, rest]) => rest !== 'board'))).toEqual(
      Object.fromEntries(DRAWN.map((ref) => [ref, ref]))
    )
    // Copper, pads, silkscreen, the two masks and the body.
    expect(boards).toHaveLength(6)
    expect(map).toMatchObject({ format: 1, ranges: [] })
  })

  it("leaves a model's own nodes to the footprint above them: parts of one footprint share their names", () => {
    const gltf = reference()
    const under = top(gltf).flatMap((node) => (node.children ?? []).map((i) => gltf.nodes![i].name!))
    expect(under.length).toBeGreaterThan(new Set(under).size)
    const map = boardRefs(gltf, designators())
    expect(under.filter((name) => Object.hasOwn(map.nodes, name))).toEqual([])
  })

  it('has its parts where the board has them, once the host places a file in metres with Y up', () => {
    const poses = (JSON.parse(read('placement.json')) as { poses: Record<string, { x: number; y: number }> }).poses
    for (const node of top(reference()).filter((node) => DRAWN.includes(node.name!))) {
      const [x, , z] = node.translation!
      // The host's turn takes (x, y, z) metres to (x, -z, y) millimetres (host/src/shared/space.ts).
      expect([x * 1000, -z * 1000], node.name).toEqual([expect.closeTo(poses[node.name!].x, 3), expect.closeTo(poses[node.name!].y, 3)])
    }
  })

  it("says nothing of a node that is no part of the circuit and no layer of the board", () => {
    const gltf: Gltf = {
      scenes: [{ nodes: [0] }],
      nodes: [
        { children: [1, 2, 3, 4] },
        { name: 'H1', children: [5] },
        // Two models of one footprint are two nodes of its name.
        { name: 'R1' },
        { name: 'R1' },
        { name: '=>[0:1:1:9]', mesh: 0 },
        { name: 'R2' }
      ],
      meshes: [{ name: 'board_via' }]
    }
    expect(boardRefs(gltf, ['R1', 'R2']).nodes).toEqual({ R1: 'R1', '=>[0:1:1:9]': 'board' })
  })

  it("does not name a layer of the board whose name a node under a part has too", () => {
    const gltf: Gltf = {
      scenes: [{ nodes: [0] }],
      nodes: [{ children: [1, 2] }, { name: 'R1', children: [3] }, { name: 'shared', mesh: 0 }, { name: 'shared' }],
      meshes: [{ name: 'board_PCB' }]
    }
    expect(boardRefs(gltf, ['R1']).nodes).toEqual({ R1: 'R1' })
  })
})

describe("what the scene draws of a build", () => {
  it("is KiCad's board.glb as it was written, in glTF's space, with a ref map written beside it", async () => {
    const out = folder()
    const scene = (await boardScene(out))!
    expect(scene).toEqual({ glb: join(out, 'board.glb'), refs: join(out, 'board.refs.json'), version: expect.stringMatching(/^[0-9a-f]{16}$/), space: 'gltf' })
    expect(readFileSync(scene.glb).equals(readFileSync(join(FIXTURE, 'board.glb')))).toBe(true)
    expect(JSON.parse(readFileSync(scene.refs, 'utf8'))).toEqual(boardRefs(reference(), designators()))
  })

  /** A route's folder, with a model of its own: the fixture's, with four bytes more. */
  function routeFolder(): { route: string; model: Buffer } {
    const route = mkdtempSync(join(root, 'route-'))
    const model = Buffer.concat([readFileSync(join(FIXTURE, 'board.glb')), Buffer.alloc(4)])
    writeFileSync(join(route, 'board.glb'), model)
    return { route, model }
  }

  it("is a copy of the route's model in the build's folder when the copper is a route's, with its ref map", async () => {
    const out = folder()
    const { route, model } = routeFolder()
    const scene = (await boardScene(out, route))!
    expect(scene).toMatchObject({ glb: join(out, 'route.glb'), refs: join(out, 'board.refs.json'), space: 'gltf' })
    expect(readFileSync(scene.glb).equals(model)).toBe(true)
    expect(JSON.parse(readFileSync(scene.refs, 'utf8'))).toEqual(boardRefs(gltfOf(model)!, designators()))
    expect(scene.version).not.toBe((await boardScene(folder()))!.version)
    // The build's own model stays as the engine wrote it.
    expect(readFileSync(join(out, 'board.glb')).equals(readFileSync(join(FIXTURE, 'board.glb')))).toBe(true)
  })

  it("makes the ref map from the route's model, not the build's", async () => {
    const out = folder()
    const { route } = routeFolder()
    writeFileSync(join(route, 'board.glb'), 'no glTF')
    const scene = (await boardScene(out, route))!
    expect(JSON.parse(readFileSync(scene.refs, 'utf8')).nodes).toEqual({})
  })

  it("is the build's own model when the route has none", async () => {
    const out = folder()
    expect((await boardScene(out, mkdtempSync(join(root, 'bare-'))))!.glb).toBe(join(out, 'board.glb'))
  })

  it("is the route's model even where the build has none of its own", async () => {
    const out = folder(['circuit.json'])
    expect((await boardScene(out, routeFolder().route))!.glb).toBe(join(out, 'route.glb'))
  })

  it('has another version for another file', async () => {
    const [a, b] = [folder(), folder()]
    writeFileSync(join(b, 'board.glb'), Buffer.concat([readFileSync(join(b, 'board.glb')), Buffer.alloc(4)]))
    expect((await boardScene(a))!.version).not.toBe((await boardScene(b))!.version)
    expect((await boardScene(folder()))!.version).toBe((await boardScene(a))!.version)
  })

  it('is nothing when KiCad wrote no model', async () => {
    expect(await boardScene(folder(['circuit.json']))).toBeUndefined()
  })

  it('still names the board when the circuit cannot be read', async () => {
    const scene = (await boardScene(folder(['board.glb'])))!
    expect(new Set(Object.values(JSON.parse(readFileSync(scene.refs, 'utf8')).nodes as Record<string, string>))).toEqual(new Set(['board']))
  })

  it("leaves a file that is no glTF to the host, which says so, and names nothing of it", async () => {
    const out = folder(['circuit.json'])
    for (const bytes of ['', 'not a glb at all, and long enough to be one', 'glTF\u0002\u0000\u0000\u0000@\u0000\u0000\u0000ÿÿ\u0000\u0000JSON{']) {
      writeFileSync(join(out, 'board.glb'), bytes)
      const scene = (await boardScene(out))!
      expect(JSON.parse(readFileSync(scene.refs, 'utf8'))).toEqual({ format: 1, nodes: {}, ranges: [] })
    }
  })
})
