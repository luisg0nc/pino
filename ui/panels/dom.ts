// How the panels draw: plain elements, MOLDA's kit on the buttons, and a few rules of pino's own on its tokens.

const CSS = `
.pino-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: var(--ink);
  font-family: var(--font-ui);
}
.pino-panel p, .pino-panel h4, .pino-panel ul {
  margin: 0;
  padding: 0;
  list-style: none;
}
.pino-quiet {
  color: var(--muted);
}
.pino-heading {
  color: var(--ink-2);
  font-size: 1em;
  font-weight: 600;
}
.pino-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
}
.pino-name {
  color: var(--ink-2);
}
.pino-mono {
  font-family: var(--font-mono);
}
.pino-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.pino-problem {
  display: flex;
  gap: 8px;
  width: 100%;
  text-align: left;
  overflow-wrap: anywhere;
}
/* A problem's words wrap: the kit's button is a pill of one line. */
.pino-panel button.pino-problem {
  height: auto;
  min-height: 24px;
  align-items: baseline;
  justify-content: flex-start;
  padding: 3px 8px;
  border-radius: var(--radius-control);
  font-weight: 400;
}
.pino-error {
  color: var(--fail);
}
.pino-warning {
  color: var(--warn);
}
.pino-pass {
  color: var(--ok);
}
`

/** One element: its classes, and its words or what is in it. */
export function node(el: HTMLElement, tag: string, classes: string, ...inside: Array<string | HTMLElement>): HTMLElement {
  const made = el.ownerDocument.createElement(tag)
  if (classes) made.className = classes
  if (inside.length === 1 && typeof inside[0] === 'string') made.textContent = inside[0]
  else made.append(...inside)
  return made
}

/** A button of the kit's, which does `press`. */
export function pressable(el: HTMLElement, classes: string, press: () => void, ...inside: Array<string | HTMLElement>): HTMLButtonElement {
  const made = node(el, 'button', classes, ...inside) as HTMLButtonElement
  made.type = 'button'
  made.onclick = press
  return made
}

/** A name and its value on one line. `tone` is a class of pino's for the value. */
export const row = (el: HTMLElement, name: string, value: string, tone = ''): HTMLElement =>
  node(el, 'p', 'pino-row', node(el, 'span', 'pino-name', name), node(el, 'span', tone, value))

/** Words said in place of what cannot be drawn. */
export const quiet = (el: HTMLElement, words: string): HTMLElement => node(el, 'p', 'pino-quiet', words)

export const NO_BUILD = 'No built board yet.'

export const counted = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/**
 * Puts a panel's body in its element, with pino's rules. `draw` takes the place of what the body holds, and `unmount`
 * empties the element.
 */
export function frame(el: HTMLElement): { draw(...inside: HTMLElement[]): void; unmount(): void } {
  const style = el.ownerDocument.createElement('style')
  style.textContent = CSS
  const body = node(el, 'div', 'pino-panel')
  el.replaceChildren(style, body)
  return { draw: (...inside) => body.replaceChildren(...inside), unmount: () => el.replaceChildren() }
}
