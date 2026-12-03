// What the shared scene draws of a build: KiCad's board.glb as it was written, in glTF's space (metres, Y up), which
// the app places. The engine asks KiCad for its own origin, the outline's centre, so the placed model is in the board's
// frame. A build's own model has no routed tracks, so while the copper is a route's, the route's model is drawn: a
// copy in the build's folder, since the engine prunes its routes. Beside the model goes the ref map written here.
//
// What KiCad 10 writes, read off its files: under one unnamed root, a node for each footprint that has a 3D model, named
// by its designator (two nodes of one name for two models, and the same name for a part on the back), and a node for
// each layer of the board itself, whose mesh is `board_<what>` after the file the engine exports from,
// `board.kicad_pcb` (PCB, copper, pad, via, silkscreen, soldermask). The
// nodes under a footprint's are its model's, with names that every footprint of that model shares. All the pads are one
// node of the board's, as the copper is: no pad and no net has a node, and a footprint without a model has none.

import { createHash } from 'node:crypto'
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SceneContent } from '@molda/sdk'
import { BOARD, DESIGNATOR, readCircuit } from './refs'

/** What is read of a glTF's JSON. */
export interface Gltf {
  scene?: number
  scenes?: Array<{ nodes?: number[] }>
  nodes?: Array<{ name?: string; mesh?: number; children?: number[] }>
  meshes?: Array<{ name?: string }>
}

/** The ref map the app reads: a node's name to the rest of a ref. */
export interface BoardRefs {
  format: 1
  nodes: Record<string, string>
  ranges: []
}

/** The JSON of a binary glTF; null for a file that is none. */
export function gltfOf(glb: Buffer): Gltf | null {
  try {
    if (glb.toString('latin1', 0, 4) !== 'glTF' || glb.toString('latin1', 16, 20) !== 'JSON') return null
    const gltf = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12))) as Gltf | null
    return typeof gltf === 'object' ? gltf : null
  } catch {
    return null
  }
}

/** Each footprint's node as its designator, of those the circuit has, and each layer of the board as the board. */
export function boardRefs(gltf: Gltf, designators: Iterable<string>): BoardRefs {
  const parts = new Set([...designators].filter((one) => DESIGNATOR.test(one)))
  const nodes = gltf.nodes ?? []
  const roots = (gltf.scenes?.[gltf.scene ?? 0]?.nodes ?? []).flatMap((i) => nodes[i] ?? [])
  const top = roots.flatMap((root) => (root.name ? [root] : (root.children ?? []).flatMap((i) => nodes[i] ?? [])))
  const isLayer = (node: (typeof nodes)[number]): boolean => !!gltf.meshes?.[node.mesh ?? -1]?.name?.startsWith(`${BOARD}_`)
  // A name is said once for all the nodes that have it: a layer's must be no other node's.
  const others = new Set(nodes.filter((node) => !isLayer(node)).map((node) => node.name))
  const refs: Array<[string, string]> = []
  for (const node of top) {
    if (!node.name) continue
    if (parts.has(node.name)) refs.push([node.name, node.name])
    else if (isLayer(node) && !others.has(node.name)) refs.push([node.name, BOARD])
  }
  return { format: 1, nodes: Object.fromEntries(refs), ranges: [] }
}

/** The route's model as a file of the build's folder; null where the route has none that can be copied. */
async function routedModel(out: string, route: string): Promise<string | null> {
  const copy = join(out, 'route.glb')
  try {
    await copyFile(join(route, 'board.glb'), copy)
    return copy
  } catch {
    // The route's result warns of a model KiCad could not export, and the build's own still shows the board.
    return null
  }
}

/**
 * The scene of the build in `out`, with its ref map written there; nothing when there is no model. `route` is the
 * folder of the route whose copper the build has: its model is the one drawn, when it kept one.
 */
export async function boardScene(out: string, route?: string): Promise<SceneContent | undefined> {
  const glb = (route === undefined ? null : await routedModel(out, route)) ?? join(out, 'board.glb')
  let bytes: Buffer
  try {
    bytes = await readFile(glb)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
  const circuit = await readCircuit(out)
  // A file that is no glTF is left to the app, which says so where the board would stand.
  const map = boardRefs(gltfOf(bytes) ?? {}, circuit?.parts.map((part) => part.ref) ?? [])
  const refs = join(out, 'board.refs.json')
  const text = `${JSON.stringify(map)}\n`
  await writeFile(refs, text)
  const version = createHash('sha256').update(bytes).update(text).digest('hex').slice(0, 16)
  return { glb, refs, version, space: 'gltf' }
}
