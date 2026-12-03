// pino's side in the app's window: the Schematic and Board views of a board and the panels beside them. It imports the
// SDK's UI side and its own files only: all it reaches the app through is the host `activate` is handed. The 3D view is
// the app's own, of the board's model.

import type { UiHost } from '@molda/sdk/ui'
import { boardView, forgetBoardViews } from './board/view'
import { installColours } from './colours'
import { forgetBuildFiles } from './files'
import { checksPanel } from './panels/checks'
import { layersPanel } from './panels/layers'
import { netPanel } from './panels/net'
import { routingPanel } from './panels/routing'
import { schematicView } from './sheet/view'
import { forgetViewState } from './viewState'

/** What takes pino's colours out of the page, while they are in it. */
let removeColours: (() => void) | undefined

export function activate(host: UiHost): void {
  removeColours = installColours(document)
  // As the manifest lists them, in its order.
  host.views.register('board', 'schematic', schematicView(host))
  host.views.register('board', 'board', boardView(host))
  host.panels.register('board', 'layers', layersPanel(host))
  host.panels.register('board', 'checks', checksPanel(host))
  host.panels.register('board', 'net', netPanel(host))
  host.panels.register('board', 'routing', routingPanel(host))
}

export function deactivate(): void {
  removeColours?.()
  removeColours = undefined
  forgetBuildFiles()
  forgetBoardViews()
  forgetViewState()
}
