// pino's tools that read a board and ask about its parts.

import type { MainHost } from '@molda/sdk'
import type { EngineClient } from '../client'
import { releasedOf } from '../exports'
import { partsTool } from './parts'
import { readTools } from './read'

export interface ToolsDeps {
  /**
   * The engine for jobs, here the one that asks about parts. Not the builder's: a cancelled build ends that one, and its
   * jobs with it. Nothing ordered may be asked of it, as a late one ends it too.
   */
  engine: Pick<EngineClient, 'job'>
}

export function registerTools(host: MainHost, { engine }: ToolsDeps): void {
  // `check` lists what the export of the fab files said of the build.
  for (const tool of [...readTools(host, releasedOf(host)), partsTool(host, engine)]) host.tools.register(tool)
}
