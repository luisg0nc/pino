// pino's pieces on the bench: where each lies, which cable plugs it in and when, what it shows as the words reach it,
// and the core's life: the board of pino's manual, a 5 V header with an LED, routed net by net. js/bench.js, the same
// on each toolkit's site, reads this. Nothing here is fetched and nothing is kept.
window.BENCH = (() => {
  'use strict'
  const NETS = ['+5V', 'LED_A', 'GND']

  // One state of the route: `k` is how far it has gone, from 0 (the ratsnest alone) to 3 (every net done), and the
  // part past a whole number is how much of the next net's copper is drawn. GND is a via down to the pour on the back.
  function show (core, k) {
    core.querySelectorAll('.trace').forEach(el => {
      const i = NETS.indexOf(el.dataset.net)
      const len = el.getTotalLength ? el.getTotalLength() : 100
      const part = Math.max(0, Math.min(1, k - i))
      el.style.strokeDasharray = `${len} ${len}`
      el.style.strokeDashoffset = `${len * (1 - part)}`
    })
    core.querySelectorAll('.rat').forEach(el => {
      const i = NETS.indexOf(el.dataset.net)
      el.style.opacity = k >= i + 1 ? 0 : 1
    })
    const g = Math.max(0, Math.min(1, k - 2))
    core.querySelector('.pour').style.opacity = (0.16 * g).toFixed(3)
    core.querySelectorAll('.via').forEach(el => { el.style.opacity = g > 0.4 ? 1 : 0 })
    const done = Math.floor(k + 0.001)
    core.querySelectorAll('[data-row]').forEach(el => el.classList.toggle('routed', NETS.indexOf(el.dataset.row) < done))
    const says = done >= 3 ? 'Routed: no open nets' : `Routing: ${done} of 3 nets`
    core.querySelector('[data-route-says]').textContent = says
    core.classList.toggle('busy', done < 3)
  }

  function alive (core) {
    // Seconds of each stretch, and where the route is at its end.
    const PATH = [[0.9, 0], [1.2, 1], [0.3, 1], [1.4, 2], [0.3, 2], [1.0, 3], [3.2, 3], [0.1, 0]]
    const TURN = PATH.reduce((a, [s]) => a + s, 0)
    let raf = 0, t0 = 0
    function tick (now) {
      let s = ((now - t0) / 1000) % TURN, from = 0, k = 0
      for (const [len, to] of PATH) {
        if (s <= len) { k = from + (to - from) * (s / len); break }
        s -= len; from = to
      }
      show(core, k)
      raf = requestAnimationFrame(tick)
    }
    return {
      start () { t0 = performance.now(); raf = requestAnimationFrame(tick) },
      stop () {
        cancelAnimationFrame(raf)
        core.querySelectorAll('.trace, .rat, .pour, .via').forEach(el => { el.style.cssText = '' })
        core.querySelectorAll('[data-row]').forEach(el => el.classList.add('routed'))
        core.querySelector('[data-route-says]').textContent = 'Routed: no open nets'
        core.classList.remove('busy')
      }
    }
  }

  const viewTo = (api, v) => {
    const el = api.el('views')
    el.dataset.view = v
    api.$$('[data-views] span', el).forEach((sp, i) => sp.classList.toggle('on', i === v))
  }
  const checksTo = (api, n) => {
    api.$$('.checks li', api.el('checks')).forEach((li, i) => li.classList.toggle('ran', i < n))
  }
  const pointTo = (api, on) => api.el('point').classList.toggle('picked', on)
  const routeTo = (api, p) => {
    const el = api.el('routing')
    el.style.setProperty('--done', p)
    api.$('[data-route-pct]', el).textContent = p >= 1 ? 'Done' : `${Math.round(p * 100)} %`
  }
  const checkTo = (api, st) => { api.$('.entry').dataset.state = st }

  return {
    core: 'board',
    board: [1180, 1040],
    lay: {
      board: { x: 330, y: 330, cx: 550, cy: 465, r: 0, s: 1 },
      model: { x: 20, y: 30, cx: 480, cy: 440, r: -6, s: 0.82 },
      point: { x: 30, y: 420, cx: 470, cy: 500, r: 4, s: 0.82 },
      order: { x: 30, y: 650, cx: 500, cy: 480, r: -3, s: 0.82 },
      views: { x: 420, y: 30, cx: 560, cy: 430, r: 2, s: 0.82 },
      routing: { x: 415, y: 700, cx: 590, cy: 520, r: -2, s: 0.82 },
      checks: { x: 880, y: 40, cx: 630, cy: 440, r: 5, s: 0.82 },
      check: { x: 880, y: 360, cx: 640, cy: 520, r: 4, s: 0.82 },
      parts: { x: 880, y: 600, cx: 560, cy: 515, r: -4, s: 0.82 },
      molda: { x: 420, y: 950, cx: 550, cy: 995, r: 0, s: 1 }
    },
    order: ['model', 'views', 'checks', 'point', 'routing', 'check', 'parts', 'order'],
    cables: [
      { from: 'model', fs: 'right', fa: 0.5, to: 'board', ts: 'left', ta: 0.24, at: 1 },
      { from: 'views', fs: 'bottom', fa: 0.5, to: 'board', ts: 'top', ta: 0.5, at: 2 },
      { from: 'checks', fs: 'left', fa: 0.5, to: 'board', ts: 'right', ta: 0.24, at: 3 },
      { from: 'point', fs: 'right', fa: 0.5, to: 'board', ts: 'left', ta: 0.56, at: 4 },
      { from: 'routing', fs: 'top', fa: 0.5, to: 'board', ts: 'bottom', ta: 0.5, at: 5 },
      { from: 'check', fs: 'left', fa: 0.5, to: 'board', ts: 'right', ta: 0.56, at: 6, check: true },
      { from: 'parts', fs: 'left', fa: 0.5, to: 'board', ts: 'bottom', ta: 0.86, at: 7 },
      { from: 'order', fs: 'right', fa: 0.3, to: 'board', ts: 'left', ta: 0.84, at: 8 }
    ],
    focus: [['board'], ['board', 'model'], ['views'], ['checks'], ['point'], ['routing'], ['check'], ['parts'], ['order'], ['molda', 'board']],
    checkAt: 6.05,
    alive,

    step (s, set, api) {
      set('view', s < 1.85 ? 1 : s < 2.1 ? 0 : s < 2.35 ? 1 : 2, v => viewTo(api, v))
      set('checks', s < 2.6 ? 3 : Math.min(3, Math.max(0, Math.floor((s - 2.6) * 6))), n => checksTo(api, n))
      set('point', s > 3.7 && s < 4.6, on => pointTo(api, on))
      set('route', s < 4.6 ? 1 : Math.round(api.ss(4.6, 5.1, s) * 20) / 20, p => routeTo(api, p))
      set('check', s >= 6.05 ? 'passing' : 'unchecked', st => checkTo(api, st))
    },
    reset (api) { viewTo(api, 1); checksTo(api, 3); pointTo(api, true); routeTo(api, 1); checkTo(api, 'passing') },
    seen (id, on, api) {
      if (!on) return this.reset(api)
      if (id === 'views') api.play(id, [[1400, () => viewTo(api, 0)], [1400, () => viewTo(api, 2)], [1400, () => viewTo(api, 1)]])
      if (id === 'checks') api.play(id, [[10, () => checksTo(api, 0)], [600, () => checksTo(api, 1)], [600, () => checksTo(api, 2)], [600, () => checksTo(api, 3)], [2600, () => {}]])
      if (id === 'point') api.play(id, [[10, () => pointTo(api, false)], [900, () => pointTo(api, true)], [3000, () => {}]])
      if (id === 'routing') {
        const steps = [[10, () => routeTo(api, 0)]]
        for (let i = 1; i <= 10; i++) steps.push([180, () => routeTo(api, i / 10)])
        steps.push([2600, () => {}])
        api.play(id, steps)
      }
      if (id === 'check') api.play(id, [[10, () => checkTo(api, 'unchecked')], [1800, () => checkTo(api, 'passing')], [3000, () => {}]])
    }
  }
})()
