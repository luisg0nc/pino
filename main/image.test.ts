// The image pino's engine may run in (`engine/Containerfile`), as MOLDA's guide asks of it: a base pinned by its digest,
// KiCad at a pinned version with only the libraries the engine reads, the engine's environment at /opt/venv made from
// the lock with uv at the version MOLDA pins, the lock's hash as a label, no entrypoint, none of the engine's code, and
// the licences with where each program's source is. The router in it is the one the engine pins.

import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'

const at = (path: string): URL => new URL(path, import.meta.url)
const text = (path: string): string => readFileSync(at(path), 'utf8')
const FILE = text('../engine/Containerfile')
const SOURCES = text('../engine/image/SOURCES')
const KRT = text('../engine/src/pino_kernel/routing/krt.py')
const MODELS_LIST = 'engine/image/3d-models.txt'
const families = text(`../${MODELS_LIST}`)
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line !== '' && !line.startsWith('#'))

/** The Containerfile's instructions, a line each: continuations joined, comments and blank lines left out. */
const instructions = FILE.replace(/\\\n/g, ' ')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line !== '' && !line.startsWith('#'))
const word = (line: string): string => line.split(/\s+/)[0]!.toUpperCase()
const named = (name: string, lines = instructions): string[] => lines.filter((line) => word(line) === name)
/** The instructions of the last stage, the image itself. */
const last = instructions.slice(instructions.findLastIndex((line) => word(line) === 'FROM'))

const BASE = /^FROM ubuntu:24\.04@sha256:[0-9a-f]{64} AS base$/
const UV_JSON = '../../../scripts/uv.json'
const KICAD = /^ARG KICAD_VERSION=(10\.\d+\.\d+)~ubuntu24\.04\.\d+$/m
const commit = /^KRT_COMMIT = "([0-9a-f]{40})"/m.exec(KRT)![1]!

describe('engine/Containerfile', () => {
  test("starts from Ubuntu's image by its digest, and every other stage from one before it", () => {
    const froms = named('FROM')
    expect(froms[0]).toMatch(BASE)
    const stages = new Set<string>()
    for (const from of froms) {
      const [, image, stage] = /^FROM (\S+)(?: AS (\S+))?$/.exec(from) ?? []
      expect(image, from).toBeDefined()
      if (!stages.has(image!)) expect(image).toMatch(/@sha256:[0-9a-f]{64}$/)
      if (stage) stages.add(stage)
    }
  })

  test('has no entrypoint and no command: MOLDA names the engine at each run', () => {
    expect(named('ENTRYPOINT')).toEqual(['ENTRYPOINT []'])
    expect(named('CMD')).toEqual([])
    expect(named('USER')).toEqual([])
  })

  test("copies the lock and the project's file into the image, and never the engine's code", () => {
    expect(named('COPY').join('\n')).toContain('engine/pyproject.toml engine/uv.lock')
    // Only the stage that installs the router reads the engine's code, and that stage is thrown away.
    const copied = [...named('COPY', last), ...named('ADD', last)].join('\n')
    expect(copied).not.toMatch(/engine\/src|engine\/tests|\bmain\/|\bui\//)
    expect(FILE).not.toMatch(/^\s*COPY \.\s/m)
  })

  test('makes /opt/venv from the lock alone, frozen, with no project installed', () => {
    const sync = instructions.find((line) => line.includes(' sync '))!
    expect(sync).toMatch(/uv sync --frozen --no-install-project(\s|$)/)
    expect(sync).toContain('UV_PROJECT_ENVIRONMENT=/opt/venv')
    expect(sync).toContain('UV_PYTHON_DOWNLOADS=never')
  })

  test('takes uv by its checksum, at the version MOLDA pins where MOLDA is at hand', () => {
    const version = /^ARG UV_VERSION=(\d+\.\d+\.\d+)$/m.exec(FILE)?.[1]
    const add = named('ADD').find((line) => line.includes('astral-sh/uv'))!
    const [, sha, url] = /^ADD --checksum=sha256:([0-9a-f]{64}) (\S+) /.exec(add) ?? []
    expect(version).toBeDefined()
    expect(url).toBe('https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-x86_64-unknown-linux-musl.tar.gz')
    // Inside MOLDA's tree the pin is at hand: the image's uv is the one a package of MOLDA carries.
    if (!existsSync(at(UV_JSON))) return
    type File = { url: string; sha256: string }
    const pin = JSON.parse(text(UV_JSON)) as { version: string; platforms?: Record<string, File> } & Partial<File>
    const linux = (pin.platforms?.['linux-x64'] ?? pin) as File
    expect(version).toBe(pin.version)
    expect(url!.replace('${UV_VERSION}', version!)).toBe(linux.url)
    expect(sha).toBe(linux.sha256)
  })

  test("labels the image with the lock's hash, and refuses to build with a hash that is not the lock's", () => {
    expect(named('LABEL').join('\n')).toMatch(/\bme\.luisg\.molda\.lock="?\$\{LOCK_SHA256\}"?/)
    expect(FILE).toMatch(/echo "\$\{LOCK_SHA256\}  \/opt\/engine\/uv\.lock" \| sha256sum -c/)
  })

  test('works as any user: what it holds is readable by all', () => {
    expect(FILE).toMatch(/chmod -R a\+rX \/opt\/venv \/opt\/krt \/licenses \/usr\/share\/kicad\/3dmodels/)
  })

  test('installs KiCad 10 at one version, with its symbols and footprints and nothing it only recommends', () => {
    const version = KICAD.exec(FILE)?.[1]
    expect(version).toBeDefined()
    const install = instructions.find((line) => line.includes('kicad="${KICAD_VERSION}"'))!
    expect(install).toContain('--no-install-recommends')
    for (const name of ['kicad', 'kicad-symbols', 'kicad-footprints']) expect(install).toContain(`${name}="\${KICAD_VERSION}"`)
    // All the 3D models are over 3 GB: none is installed whole (the common families are below).
    for (const run of named('RUN').filter((line) => line.includes('apt-get install'))) expect(run).not.toMatch(/kicad-packages3d|kicad-libraries/)
    expect(FILE).toMatch(/signed-by=\/etc\/apt\/keyrings\/kicad\.asc\]/)
  })

  test(`carries the 3D models of the common families listed in ${MODELS_LIST} alone, from KiCad's package at its version`, () => {
    expect(families).toHaveLength(13)
    expect(new Set(families).size).toBe(families.length)
    for (const family of families) expect(family).toMatch(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/)
    expect(families).toEqual(expect.arrayContaining(['Resistor_SMD', 'Capacitor_SMD', 'LED_SMD', 'Package_TO_SOT_SMD']))
    expect(named('COPY').join('\n')).toContain(`${MODELS_LIST} /tmp/3d-models.txt`)
    const download = instructions.find((line) => line.includes('apt-get download'))!
    expect(download).toContain('kicad-packages3d="${KICAD_VERSION}"')
    // Only the .step files of each family listed: the .wrl files are another copy of the same bodies.
    expect(download).toMatch(/\.3dshapes\/\*\.step/)
    expect(named('COPY', last)).toContain('COPY --from=models /opt/3dmodels /usr/share/kicad/3dmodels')
    // The readiness line names the list, so that a person can see which parts have bodies.
    expect(text('./ready.ts')).toContain(MODELS_LIST)
  })

  test("carries the router the engine pins, where the engine is told to find it", () => {
    expect(FILE).toContain('python3 -m pino_kernel.cli router install --cache /opt/router')
    expect(FILE).toContain(`mv /opt/router/krt/${commit.slice(0, 12)} /opt/krt`)
    expect(named('ENV', last)).toEqual(['ENV PINO_KRT_DIR=/opt/krt/src PINO_KRT_PYTHON=/opt/krt/venv/bin/python'])
  })

  test('carries the licences and says where the source of each program is', () => {
    const version = KICAD.exec(FILE)![1]!
    expect(SOURCES).toContain(`KiCad ${version}`)
    expect(SOURCES).toContain(`tag ${version}`)
    expect(FILE).toContain(`kicad-symbols/-/raw/${version}/LICENSE.md`)
    expect(FILE).toContain('engine/image/SOURCES /licenses/SOURCES')
    const digest = /@(sha256:[0-9a-f]{64})/.exec(named('FROM')[0]!)![1]!
    expect(SOURCES).toContain(digest)
    expect(SOURCES).toContain(commit)
    expect(SOURCES).toMatch(/apt-get source/)
    expect(SOURCES).toContain(`kicad-packages3d ${KICAD.exec(FILE)![0]!.split('=')[1]}`)
    expect(SOURCES).toContain(MODELS_LIST)
    expect(SOURCES).toMatch(/CC-BY-SA-4\.0/)
  })

  test('is built for amd64 alone, and says why another is refused', () => {
    expect(FILE).toMatch(/"\$arch" != amd64/)
    expect(KRT).toMatch(/\("Linux", "x86_64"\)/)
    expect(KRT).not.toMatch(/\("Linux", "(aarch64|arm64)"\)/)
  })
})

describe('the image', () => {
  test("is pino's own, offered for amd64 by digest, with the network its parts lookup needs", () => {
    const manifest = JSON.parse(text('../toolkit.json')) as { container?: { image: string; digests: Record<string, string>; network?: boolean } }
    expect(manifest.container?.image).toBe('ghcr.io/luisg0nc/pino-engine')
    expect(Object.keys(manifest.container!.digests)).toEqual(['linux/amd64'])
    expect(manifest.container!.network).toBe(true)
  })
})
