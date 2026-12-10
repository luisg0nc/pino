// What `test/real-build.mjs --image` runs the engine with: each process of the engine in a container of the engine's
// image, as MOLDA runs one where the person chose "In a container". Kept apart from that script, which runs as it is
// loaded, so that a test can hold it.

import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

/** The Python of the image's environment, where MOLDA's guide says it is. */
export const IMAGE_PYTHON = '/opt/venv/bin/python'

export const USAGE = 'usage: node test/real-build.mjs [--image <image@digest or name:tag>]'

/** The options of a command line; throws an Error that says what is wrong. */
export function parseArgs(argv) {
  const options = { image: null }
  for (let at = 0; at < argv.length; at++) {
    const name = argv[at]
    if (name === '--image') {
      const value = argv[++at]
      if (value === undefined || value.startsWith('--')) throw new Error(`--image needs a value. ${USAGE}`)
      options.image = value
    } else throw new Error(`Unknown argument ${name}. ${USAGE}`)
  }
  return options
}

/**
 * The command line of one run of the engine's image, as MOLDA makes it: removed when it ends, its input kept open, a
 * small init to pass a signal on, never a pull, the person's user (kept by Podman), no network unless the manifest asks
 * for it, each folder at its own path and the environment whole. Pure.
 */
export function containerRun({ runtime, image, name, user, network, mounts, env, workdir, command }) {
  return [
    runtime, 'run', '--rm', '-i', '--init', '--pull', 'never', '--name', name,
    ...(runtime === 'podman' ? ['--userns=keep-id'] : ['--user', `${user.uid}:${user.gid}`]),
    ...(network ? [] : ['--network', 'none']),
    '--security-opt', 'label=disable',
    ...mounts.flatMap(({ path, mode }) => ['-v', `${path}:${path}:${mode}`]),
    ...Object.keys(env).sort().flatMap((key) => ['-e', `${key}=${env[key]}`]),
    '--workdir', workdir,
    image,
    ...command
  ]
}

/**
 * The environment of a run in the image: a HOME of its own in the cache folder, as MOLDA gives one (`<cache>/_home`),
 * with the XDG folders under it, then what the call adds.
 */
export function imageEnv(cache, env = {}) {
  const home = join(cache, '_home')
  return {
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    ...env
  }
}

/**
 * In place of `host.engine.start`, around one that starts a process (`testEngine`): the same command, run in the
 * image. A container that outlives its client's end is killed by its name, as MOLDA does in place of a SIGKILL.
 */
export function imageEngine(inner, { runtime, image, user, network, mounts, cache, prefix }) {
  let runs = 0
  return {
    start({ command, cwd, env }) {
      const name = `${prefix}-${++runs}`
      const started = inner.start({ command: containerRun({ runtime, image, name, user, network, mounts, env: imageEnv(cache, env), workdir: cwd, command }) })
      const dispose = started.dispose
      return Object.assign(started, {
        dispose: async () => {
          await dispose()
          spawnSync(runtime, ['kill', name], { stdio: 'ignore' })
        }
      })
    }
  }
}
