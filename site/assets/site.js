// The page's one script: it draws the scene and starts it.
import { watchScene } from './mascot.js'

const figure = document.querySelector('[data-scene]')
if (figure) watchScene({ figure, less: matchMedia('(prefers-reduced-motion: reduce)'), Observer: IntersectionObserver })
