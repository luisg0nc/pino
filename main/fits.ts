// pino's requirement of a board that the app can check: its outline is no wider and no taller than a size, such as the
// inside of what it goes in. It reads the outline's width and height from the circuit.json of the build handed over.

import type { RequirementCheckDef } from '@molda/sdk'
import { z } from 'zod'
import { readCircuit } from './refs'

const input = {
  width: z.number().positive().describe('The most the board’s outline may measure along X, mm.'),
  height: z.number().positive().describe('The most the board’s outline may measure along Y, mm.')
}

/** To a thousandth of a millimetre: what is judged is what is said. */
const rounded = (mm: number): number => Number(mm.toFixed(3))

export const fitsWithin: RequirementCheckDef<typeof input> = {
  id: 'fits-within',
  kind: 'board',
  name: 'Fits within',
  description:
    'The board’s outline is at most `width` mm along X and `height` mm along Y. The board is not turned to fit, and only the outline’s width and height are compared, not the parts that overhang it.',
  input,
  run: async (_item, params, { build }) => {
    const { width, height } = (await readCircuit(build.out))?.outline ?? {}
    if (!Number.isFinite(width) || !Number.isFinite(height)) {
      return { state: 'unchecked', words: 'Not checked: the build’s folder has no outline that can be read' }
    }
    const [w, h, most, tall] = [width!, height!, params.width, params.height].map(rounded)
    const size = `${w} x ${h} mm`
    return w <= most && h <= tall
      ? { state: 'passing', words: `Passing, ${size} within ${most} x ${tall} mm` }
      : { state: 'failing', words: `Failing, ${size} is over ${most} x ${tall} mm` }
  }
}
