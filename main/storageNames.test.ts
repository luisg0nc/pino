// The app keeps every name that starts with an underscore under `.molda/`, in a toolkit's folder too, for what it adds
// later. This walks each call of `storage.dir` and `storage.url` and holds pino to giving no such name.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const TOOLKIT = fileURLToPath(new URL('..', import.meta.url))

/**
 * Arguments that are no literal and cannot start with an underscore. `...route.folder` is `routes/<board>/<key>`, and
 * `...inside` the literals its callers write, which the scan of every literal below reads.
 */
const SAFE = ['...route.folder', '...inside']

/** The arguments of the call whose `(` ends just before `from`. */
function argumentsAt(source: string, from: number): string[] {
  const found = ['']
  for (let i = from, depth = 0; i < source.length; i++) {
    const c = source[i]!
    if (c === ')' && depth === 0) break
    depth += '([{'.includes(c) ? 1 : ')]}'.includes(c) ? -1 : 0
    if (c === ',' && depth === 0) found.push('')
    else found[found.length - 1] += c
  }
  return found.map((one) => one.trim()).filter(Boolean)
}

/** The names given after the project that start with an underscore, or that this cannot tell of. */
function doubtful(source: string): string[] {
  return [...source.matchAll(/\bstorage\.(?:dir|url)\(/g)].flatMap((call) =>
    argumentsAt(source, call.index + call[0].length)
      .slice(1)
      .filter((name) => {
        const constant = /^[A-Z_]+$/.test(name) ? new RegExp(`const ${name} = ('[^']*')`).exec(source)?.[1] : undefined
        const literal = /^'[^']*'$/.test(constant ?? name) ? (constant ?? name).slice(1, -1) : undefined
        return literal === undefined ? !SAFE.includes(name) : literal.startsWith('_')
      })
  )
}

const sources = ['main', 'ui'].flatMap((folder) =>
  readdirSync(join(TOOLKIT, folder), { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts') && !/\.test\.ts$|(^|\/)test[A-Z]\w*\.ts$/.test(path))
    .map((path) => join(folder, path))
)
/** The source without its lines of comment. */
const read = (path: string): string => readFileSync(join(TOOLKIT, path), 'utf8').replace(/^\s*(\/\/|\/?\*).*$/gm, '')

it('the walk catches a name with an underscore, and one it cannot tell of', () => {
  expect(doubtful("const FOLDER = '_a'\nhost.storage.dir(project, FOLDER, '_b', ...inside, other)")).toEqual(['FOLDER', "'_b'", 'other'])
})

it('keeps nothing in storage under a name that starts with an underscore', () => {
  expect(sources.filter((path) => /\bstorage\.(dir|url)\(/.test(read(path)))).not.toEqual([])
  expect(sources.flatMap((path) => doubtful(read(path)).map((name) => `${path}: ${name}`))).toEqual([])
  // What is joined onto a storage folder later: no literal anywhere is such a name.
  expect(sources.filter((path) => /['"`/]_[A-Za-z0-9.-]/.test(read(path)))).toEqual([])
})
