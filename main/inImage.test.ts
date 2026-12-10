// What `test/real-build.mjs --image` runs the engine with, held to how MOLDA runs an engine in a container.

import type { Engine } from '@molda/sdk'
import { describe, expect, it, vi } from 'vitest'
import { containerRun, imageEngine, imageEnv, parseArgs } from '../test/in-image.mjs'

describe('the options', () => {
  it('reads --image, and refuses what it does not know', () => {
    expect(parseArgs([])).toEqual({ image: null })
    const image = 'localhost:5003/pino-engine@sha256:' + 'a'.repeat(64)
    expect(parseArgs(['--image', image])).toEqual({ image })
    expect(() => parseArgs(['--image'])).toThrow('needs a value')
    expect(() => parseArgs(['--fast'])).toThrow('Unknown argument')
  })
})

describe('a run in the image', () => {
  const spec = {
    runtime: 'docker',
    image: 'localhost:5003/pino-engine@sha256:' + 'b'.repeat(64),
    name: 'pino-real-build-1',
    user: { uid: 1000, gid: 1000 },
    network: true,
    mounts: [
      { path: '/src/pino', mode: 'ro' as const },
      { path: '/run/project', mode: 'ro' as const },
      { path: '/run/cache', mode: 'rw' as const }
    ],
    env: { PYTHONPATH: '/src/pino/engine/src', HOME: '/run/cache/_home' },
    workdir: '/src/pino/engine',
    command: ['/opt/venv/bin/python', '-m', 'pino_kernel.cli', 'serve']
  }

  it('runs it as MOLDA does: as the person, each folder at its own path, never pulling, with the network the manifest asks for', () => {
    expect(containerRun(spec)).toEqual([
      'docker', 'run', '--rm', '-i', '--init', '--pull', 'never', '--name', 'pino-real-build-1', '--user', '1000:1000',
      '--security-opt', 'label=disable',
      '-v', '/src/pino:/src/pino:ro', '-v', '/run/project:/run/project:ro', '-v', '/run/cache:/run/cache:rw',
      '-e', 'HOME=/run/cache/_home', '-e', 'PYTHONPATH=/src/pino/engine/src',
      '--workdir', '/src/pino/engine', spec.image, '/opt/venv/bin/python', '-m', 'pino_kernel.cli', 'serve'
    ])
  })

  it('gives no network where the manifest asks for none, and keeps the user with Podman', () => {
    expect(containerRun({ ...spec, network: false }).join(' ')).toContain('--network none')
    const args = containerRun({ ...spec, runtime: 'podman' })
    expect(args.slice(0, 2)).toEqual(['podman', 'run'])
    expect(args).toContain('--userns=keep-id')
    expect(args).not.toContain('--user')
  })

  it("gives the engine a HOME of its own in the cache folder, as MOLDA's `_home`", () => {
    expect(imageEnv('/run/cache', { PYTHONPATH: '/x' })).toEqual({
      HOME: '/run/cache/_home',
      XDG_CONFIG_HOME: '/run/cache/_home/.config',
      XDG_CACHE_HOME: '/run/cache/_home/.cache',
      XDG_DATA_HOME: '/run/cache/_home/.local/share',
      XDG_STATE_HOME: '/run/cache/_home/.local/state',
      PYTHONPATH: '/x'
    })
  })

  it('starts each process in a container of its own name, and ends it by that name too', async () => {
    const disposed = vi.fn(async () => {})
    const start = vi.fn((_spec: { command: string[] }) => ({ dispose: disposed }) as unknown as Engine)
    const engine = imageEngine({ start }, { ...spec, cache: '/run/cache', prefix: 'pino-real-build-7', runtime: 'true' })
    const one = engine.start({ command: ['python', 'serve'], cwd: '/src/pino/engine', env: { PYTHONPATH: '/x' } })
    engine.start({ command: ['python', 'ping'], cwd: '/src/pino/engine' })
    const names = start.mock.calls.map(([{ command }]) => command[command.indexOf('--name') + 1])
    expect(names).toEqual(['pino-real-build-7-1', 'pino-real-build-7-2'])
    await one.dispose()
    expect(disposed).toHaveBeenCalledOnce()
  })
})
