// For the tests: pino's reference board as the fake engine writes it, and the tiny one drawn by hand.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const FIXTURES = new URL('../../../test/fixtures/', import.meta.url)

export const fx = (name: string): string => fileURLToPath(new URL(`reference-build/${name}`, FIXTURES))
export const read = (path: string): string => readFileSync(path, 'utf8')
export const tinyBoard = (): string => read(fileURLToPath(new URL('boards/tiny.kicad_pcb', FIXTURES)))
