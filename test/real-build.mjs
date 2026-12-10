// A check by hand against the real engine and the real KiCad, which no test and no CI job runs: pino's reference board
// is built through the toolkit's kind and `EngineClient`, its model and ref map are held to what the app draws and
// picks by, its findings are listed and its build folder is weighed. Then a part is moved, the board is built again and
// the two builds are compared. It needs KiCad 10's `kicad-cli` and libraries. The parts check asks jlcsearch about the
// board's part numbers, as a build in the app does; set PINO_PARTS_OFFLINE=1 to ask nothing.
//
// The environment is made first, in the checkout, with uv's cache under the system's temporary folder. From the
// repository root:
//
//   export UV_CACHE_DIR=<a folder under the temporary folder>
//   export UV_PROJECT_ENVIRONMENT="$PWD/toolkits/pino/engine/.venv"
//   uv sync --frozen --no-install-project --project toolkits/pino/engine
//   node toolkits/pino/test/real-build.mjs
//
// The run has a home of its own in its temporary folder, so that nothing is written to the person's. PINO_KEEP=1 leaves
// that folder behind, to look at.
//
// With `--image <image>` it runs the engine in its image instead, each process in a container of its own, as MOLDA
// does where the person chose "In a container": as this user, the toolkit's folder and the board's folder read-only,
// the build, storage and cache folders read-write, each at its own path, and the network only where `toolkit.json`
// asks for it. It needs no environment and no KiCad on this computer: those of the image are used. Docker runs it, or
// Podman with PINO_RUNTIME=podman. Build the image first, from the repository's root:
//
//   docker build -f engine/Containerfile --build-arg LOCK_SHA256="$(sha256sum engine/uv.lock | cut -d' ' -f1)" -t pino-engine:dev .
//   node test/real-build.mjs --image pino-engine:dev

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build as bundle } from 'esbuild'
import { IMAGE_PYTHON, imageEngine, parseArgs } from './in-image.mjs'

const toolkit = fileURLToPath(new URL('..', import.meta.url))
const engine = join(toolkit, 'engine')
const reference = join(engine, 'tests', 'fixtures', 'reference')
const options = parseArgs(process.argv.slice(2))
assert(options.image || process.env.UV_PROJECT_ENVIRONMENT, 'set UV_PROJECT_ENVIRONMENT to the environment made for this check, or give --image')

const work = await mkdtemp(join(tmpdir(), 'molda-pino-real-build-'))
const home = join(work, 'home')
await mkdir(home)
Object.assign(process.env, {
  HOME: home,
  XDG_CONFIG_HOME: join(home, '.config'),
  XDG_DATA_HOME: join(home, '.local', 'share'),
  XDG_CACHE_HOME: join(home, '.cache')
})

/** The toolkit's modules of TypeScript this uses, as one file Node reads. */
async function load() {
  const outfile = join(work, 'toolkit.mjs')
  const entry = ['client', 'kind', 'diff', 'scene', 'testEngine'].map((name) => `export * from './main/${name}'`).join('\n')
  await bundle({ bundle: true, format: 'esm', platform: 'node', logLevel: 'warning', stdin: { contents: entry, resolveDir: toolkit, loader: 'ts' }, outfile })
  return import(pathToFileURL(outfile).href)
}
const { EngineClient, runEngine, boardKind, boardDiff, gltfOf, testEngine } = await load()

// As `host.engine.python` answers it with `sync: false`: natively, uv's run in the environment made for this check; in
// the image, its own Python, with nothing of this computer's environment but what is passed on here.
const spec = (...args) =>
  options.image
    ? {
        command: [IMAGE_PYTHON, '-m', 'pino_kernel.cli', ...args],
        env: { PYTHONPATH: join(engine, 'src'), ...(process.env.PINO_PARTS_OFFLINE ? { PINO_PARTS_OFFLINE: process.env.PINO_PARTS_OFFLINE } : {}) }
      }
    : {
        command: ['uv', 'run', '--no-sync', '--project', engine, 'python', '-m', 'pino_kernel.cli', ...args],
        env: { UV_PROJECT_ENVIRONMENT: process.env.UV_PROJECT_ENVIRONMENT, PYTHONPATH: join(engine, 'src'), UV_OFFLINE: '1' }
      }

/** Every file under a folder, with its size, by its path from it. */
async function files(dir) {
  const found = []
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    found.push([relative(dir, path), (await stat(path)).size])
  }
  return found.sort(([a], [b]) => a.localeCompare(b))
}
const bytesOf = (list) => list.reduce((sum, [, size]) => sum + size, 0)
const mib = (bytes) => `${(bytes / 1024 / 1024).toFixed(2)} MiB`

/** A node's own transform as a column-major 4x4 matrix, as glTF writes one. */
function matrixOf({ matrix, translation = [0, 0, 0], rotation = [0, 0, 0, 1], scale = [1, 1, 1] }) {
  if (matrix) return matrix
  const [x, y, z, w] = rotation
  const [sx, sy, sz] = scale
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    ...translation, 1
  ]
}
const times = (a, b) => b.map((_, i) => [0, 1, 2, 3].reduce((sum, k) => sum + a[(i % 4) + k * 4] * b[Math.floor(i / 4) * 4 + k], 0))
const apply = (m, [x, y, z]) => [0, 1, 2].map((r) => m[r] * x + m[r + 4] * y + m[r + 8] * z + m[r + 12])
const IDENTITY = matrixOf({})

/** The box round what a node and its children draw, in the file's own space; from the accessors' bounds. */
function boundsOf(gltf, index, above = IDENTITY, box = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]]) {
  const node = gltf.nodes[index]
  const here = times(above, matrixOf(node))
  for (const primitive of gltf.meshes?.[node.mesh]?.primitives ?? []) {
    const { min, max } = gltf.accessors[primitive.attributes.POSITION]
    for (let corner = 0; corner < 8; corner++) {
      const at = apply(here, [0, 1, 2].map((i) => (corner & (1 << i) ? max[i] : min[i])))
      for (const i of [0, 1, 2]) {
        box[0][i] = Math.min(box[0][i], at[i])
        box[1][i] = Math.max(box[1][i], at[i])
      }
    }
  }
  for (const child of node.children ?? []) boundsOf(gltf, child, here, box)
  return box
}

// The folders MOLDA would mount, made before the first run: a mount of a folder that is not there would be made by the
// runtime, as root.
const folders = { store: join(work, 'store'), cache: join(work, 'cache') }
const projectDir = join(work, 'project')
for (const made of [...Object.values(folders), projectDir, join(work, 'out')]) await mkdir(made, { recursive: true })
const manifest = JSON.parse(readFileSync(join(toolkit, 'toolkit.json'), 'utf8'))
const image = options.image && {
  runtime: process.env.PINO_RUNTIME === 'podman' ? 'podman' : 'docker',
  image: options.image,
  user: { uid: process.getuid(), gid: process.getgid() },
  network: manifest.container?.network === true,
  mounts: [
    { path: toolkit.replace(/\/$/, ''), mode: 'ro' },
    { path: projectDir, mode: 'ro' },
    { path: join(work, 'out'), mode: 'rw' },
    { path: folders.store, mode: 'rw' },
    { path: folders.cache, mode: 'rw' }
  ],
  cache: folders.cache,
  prefix: `pino-real-build-${process.pid}`
}
if (image) console.log(`in the image ${image.image}, with ${image.runtime}${image.network ? ', with the network' : ', with no network'}`)
const engineHost = image ? imageEngine(testEngine, image) : testEngine

const clients = []
const client = () => {
  const one = new EngineClient({ engine: engineHost, spec: () => spec('serve'), cwd: engine })
  clients.push(one)
  return one
}

try {
  const version = (await runEngine(engineHost, spec('version', '--cache', folders.cache), { cwd: engine, timeoutMs: 30_000 })).last
  console.log('version:', JSON.stringify(version))
  assert(version.kicad_cli && version.libraries, 'KiCad 10 and its libraries are needed')

  // A board's folder, named by its item's id, as the app makes one.
  const dir = join(projectDir, 'ctl')
  await mkdir(dir, { recursive: true })
  for (const name of ['board.py', 'outline.json']) await copyFile(join(reference, name), join(dir, name))
  const item = { id: 'ctl', toolkit: 'pino', kind: 'board', dir }
  const project = { id: 'real', dir: projectDir, name: 'real' }

  const asks = client()
  const kind = boardKind({
    engine: client(),
    diff: boardDiff(asks),
    newest: () => join(work, 'out', '1'),
    folders: async () => folders
  })

  /** One build of the folder as it stands, as the app asks for it. */
  async function build(number) {
    const out = join(work, 'out', String(number))
    await mkdir(out, { recursive: true })
    const sources = {}
    for (const [name] of await files(dir)) sources[name] = createHash('sha256').update(await readFile(join(dir, name))).digest('hex')
    const started = Date.now()
    const answer = await kind.build(item, { project, number, out, sources, skipped: [], signal: new AbortController().signal })
    console.log(`\nbuild #${number} in ${((Date.now() - started) / 1000).toFixed(1)} s: ok ${answer.ok}, "${answer.verdict}"`)
    assert(answer.ok, answer.verdict)
    return { out, answer }
  }

  const { out, answer } = await build(1)
  assert.deepEqual((await files(dir)).map(([name]) => name), ['board.py', 'outline.json'], "the engine wrote nothing into the board's folder")

  console.log(`\n${answer.problems.length} findings:`)
  for (const { severity, code, message, ref, at } of answer.problems) {
    console.log(`  ${severity.padEnd(7)} ${code}: ${message}${ref ? ` (${ref})` : ''}${at ? ` [${at.view}]` : ''}`)
  }
  console.log('counts:', JSON.stringify(answer.data.counts), 'left out:', answer.data.truncated)
  console.log('routing:', answer.data.routing?.state)
  console.log(`record data: ${Buffer.byteLength(JSON.stringify(answer.data))} bytes`)

  // What the app draws: one self-contained glb, in glTF's own space, with a ref map whose nodes are all in it.
  const { scene } = answer
  assert(scene, 'the build has a scene')
  assert.equal(scene.space, 'gltf')
  assert.equal(scene.glb, join(out, 'board.glb'))
  const glb = await readFile(scene.glb)
  assert.equal(glb.readUInt32LE(8), glb.length, 'the length in the header')
  const gltf = gltfOf(glb)
  assert(gltf, 'board.glb is a binary glTF')
  for (const held of [...(gltf.buffers ?? []), ...(gltf.images ?? [])]) assert(!held.uri || held.uri.startsWith('data:'), `board.glb names a file outside itself: ${held.uri}`)
  const refs = JSON.parse(await readFile(scene.refs, 'utf8'))
  const names = new Set(gltf.nodes.map((node) => node.name))
  for (const name of Object.keys(refs.nodes)) assert(names.has(name), `the ref map names ${name}, which is not in the glb`)
  const circuit = JSON.parse(await readFile(join(out, 'circuit.json'), 'utf8'))
  const mapped = Object.entries(refs.nodes)
  const parts = mapped.filter(([, ref]) => ref !== 'board').map(([name]) => name)
  const without = circuit.parts.map((part) => part.ref).filter((ref) => !parts.includes(ref))
  console.log(`\nboard.glb: ${mib(glb.length)}, ${gltf.nodes.length} nodes; ${parts.length} of ${circuit.parts.length} parts have a node, ${mapped.length - parts.length} nodes of the board`)
  console.log(`parts with no node (no 3D model): ${without.join(', ') || 'none'}`)

  // Where it stands, once placed: metres with Y up in the file, so the board's (x, y) mm is the file's (x, -z) m.
  const root = gltf.scenes[gltf.scene ?? 0].nodes[0]
  const outline = JSON.parse(await readFile(join(dir, 'outline.json'), 'utf8')).board
  const pcb = gltf.nodes.findIndex((node) => /_PCB$/.test(gltf.meshes?.[node.mesh]?.name ?? ''))
  assert(pcb >= 0, 'the glb has a node for the board itself')
  const above = matrixOf(gltf.nodes[root])
  const [low, high] = boundsOf(gltf, pcb, above)
  const mm = (value) => Number((value * 1000).toFixed(3))
  console.log(`the PCB spans x ${mm(low[0])} to ${mm(high[0])}, height ${mm(low[1])} to ${mm(high[1])}, y ${mm(-high[2])} to ${mm(-low[2])} (mm); outline ${outline.width} × ${outline.height}`)
  assert(Math.abs(mm(high[0] - low[0]) - outline.width) < 0.1 && Math.abs(mm(high[2] - low[2]) - outline.height) < 0.1, 'the PCB is the size of the outline')
  assert(Math.abs(mm(high[0] + low[0])) < 0.1 && Math.abs(mm(high[2] + low[2])) < 0.1, 'and centred on the origin')
  const { poses } = JSON.parse(await readFile(join(out, 'placement.json'), 'utf8'))
  const off = (gltf.nodes[root].children ?? [])
    .map((index) => gltf.nodes[index])
    .filter((node) => parts.includes(node.name))
    .map((node) => {
      const [x, , z] = apply(times(above, matrixOf(node)), [0, 0, 0])
      return [node.name, Math.hypot(x * 1000 - poses[node.name].x, -z * 1000 - poses[node.name].y)]
    })
  const worst = off.reduce((most, one) => (one[1] > most[1] ? one : most), ['none', 0])
  console.log(`footprint nodes against placement.json: ${off.filter(([, by]) => by < 0.01).length} of ${off.length} within 0.01 mm; furthest ${worst[0]}, ${worst[1].toFixed(3)} mm`)

  const described = await kind.describe('ctl/U2', item, { project })
  console.log(`describe ctl/U2: ${described.label}: ${described.line}`)

  const held = await files(out)
  console.log(`\nthe build folder of #1: ${held.length} files, ${bytesOf(held)} bytes (${mib(bytesOf(held))})`)
  for (const [name, size] of [...held].sort((a, b) => b[1] - a[1])) console.log(`  ${String(size).padStart(9)}  ${name}`)
  console.log(`the project's pino storage after it: ${mib(bytesOf(await files(folders.store)))}; the cache: ${mib(bytesOf(await files(folders.cache)))}`)

  // A part moved by hand, built again and compared by the real engine.
  const board = await readFile(join(dir, 'board.py'), 'utf8')
  await writeFile(join(dir, 'board.py'), `${board}\nb.place(d1, at=(0, 0), rot=0)\n`)
  const second = await build(2)
  const changed = await kind.diff(item, { out }, { out: second.out }, { project, signal: new AbortController().signal })
  console.log(`diff of #1 and #2:\n  ${changed.lines.join('\n  ')}`)

  const written = (await files(home)).map(([name]) => name)
  console.log(`\nfiles written into the run's home: ${written.length ? written.join(', ') : 'none'}`)
  if (image) {
    // What the engine wrote in its containers is this user's, as MOLDA's `--user` makes it.
    const others = []
    for (const entry of await readdir(work, { recursive: true, withFileTypes: true })) {
      const path = join(entry.parentPath, entry.name)
      const { uid } = await lstat(path).catch(() => ({ uid: image.user.uid }))
      if (uid !== image.user.uid) others.push(relative(work, path))
    }
    console.log(`files of another user: ${others.length ? others.slice(0, 10).join(', ') : 'none'}`)
    assert.equal(others.length, 0, 'every file the engine wrote is the user its containers ran as')
  }
  console.log('PASS')
} finally {
  await Promise.all(clients.map((one) => one.dispose()))
  if (process.env.PINO_KEEP === '1') console.log(`kept: ${work}`)
  else await rm(work, { recursive: true, force: true })
}
