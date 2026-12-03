// The scene on the page: Claude Code's mascot walks in, picks up pino's toolbox and carries it off to other things.
// The creature is a redrawing of Anthropic's mark, as the standalone app's site drew it. `site.css` moves it.

/** The one setting. On, the mascot is drawn. Off, the word "Claude" does its part in the scene. */
export const MASCOT = true

const rects = (list) => list.map(([x, y, w, h, kind]) => `<rect${kind ? ` class="${kind}"` : ''} x="${x}" y="${y}" width="${w}" height="${h}"/>`).join('')

// The creature stands on the floor (y 533), 640 wide. Its legs are two pairs, which step in turn.
const CRITTER =
  '<g class="cc-critter">' +
  `<g class="cc-legs-a">${rects([[120, 450, 40, 83], [400, 450, 40, 83]])}</g>` +
  `<g class="cc-legs-b">${rects([[200, 450, 40, 83], [480, 450, 40, 83]])}</g>` +
  `<g class="cc-squat"><g class="cc-body">${rects([[80, 133, 480, 322], [0, 292, 640, 82], [160, 215, 40, 77, 'cc-eye'], [440, 215, 40, 77, 'cc-eye']])}</g></g>` +
  '</g>'

const WORD = '<g class="cc-squat"><text class="cc-word" x="320" y="360" text-anchor="middle">Claude</text></g>'

// A toolbox as it first stands on the floor, with the toolkit's logo on its side.
const BOX =
  '<g class="cc-box">' +
  rects([[870, 253, 180, 24, 'box-handle'], [870, 253, 24, 44, 'box-handle'], [1026, 253, 24, 44, 'box-handle'],
    [750, 293, 420, 56, 'box-lid'], [760, 349, 400, 184, 'box-body'], [800, 335, 28, 40, 'box-latch'], [1092, 335, 28, 40, 'box-latch']]) +
  '<image href="assets/pino.svg" x="885" y="362" width="150" height="150"/>' +
  '</g>'

// Where it is off to: another bench, with a vise on it that holds a part.
const THINGS =
  '<g class="cc-things">' +
  rects([[1660, 330, 640, 40, 'thing-table'], [1700, 370, 40, 163, 'thing-table'], [2220, 370, 40, 163, 'thing-table'],
    [1820, 290, 340, 40, 'thing-steel'], [1820, 170, 60, 120, 'thing-steel'], [2000, 170, 60, 120, 'thing-steel'],
    [2060, 215, 140, 30, 'thing-steel'], [2200, 150, 24, 160, 'thing-steel'],
    [1880, 170, 120, 120, 'thing-pale'], [1880, 150, 120, 20, 'thing-lens']]) +
  '</g>'

/** The scene's drawing, with the mascot, or with the word in its place when `on` is not. */
export function sceneSVG(on) {
  return (
    '<svg viewBox="0 -180 2400 725" role="img" aria-label="Claude picks up the pino toolbox and carries it off to other things" focusable="false">' +
    '<rect class="cc-floor" x="0" y="533" width="2400" height="8"/>' +
    THINGS +
    `<g class="cc-walker">${on ? CRITTER : WORD}</g>` +
    BOX +
    '</svg>'
  )
}

/**
 * Draws the scene in `figure`. With less motion asked for (`less`) it is a still, the box already on its way; else it
 * moves, and only while it is on screen.
 */
export function watchScene({ figure, less, Observer, on = MASCOT }) {
  figure.innerHTML = sceneSVG(on)
  const observer = new Observer((entries) => {
    for (const { isIntersecting } of entries) figure.classList.toggle('on-screen', isIntersecting)
  })
  const follow = () => {
    observer.disconnect()
    figure.classList.toggle('moving', !less.matches)
    if (less.matches) figure.classList.toggle('on-screen', false)
    else observer.observe(figure)
  }
  less.addEventListener('change', follow)
  follow()
}
