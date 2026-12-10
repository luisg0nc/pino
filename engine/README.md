# pino's engine

The engine of MOLDA's pino toolkit. It runs a board's `board.py`, writes a KiCad 10 project from it (schematic, placed
board, rules), runs the fast checks and reports one build result as JSON. Routing runs apart, in the background, on a
finished build (see Routing). It comes from pino's `kernel/` (see `NOTICE`).

Python 3.12 or later, standard library only at run time. Tests use pytest and jsonschema.

MOLDA runs it on x86-64 Linux and on Apple silicon Macs. An Intel Mac cannot run MOLDA, and pino pins no router core
for one. MOLDA 1.2 or later can also run it in the image `Containerfile` makes, on x86-64 Linux: KiCad 10 with its symbol
and footprint libraries and the 3D models of the families `image/3d-models.txt` lists, the router at `/opt/krt` named by `PINO_KRT_DIR` and `PINO_KRT_PYTHON`, which
`router install` puts there as it puts one in a cache folder, and an environment with no package at `/opt/venv`. None of
the engine's code is in it, and no request names another folder there than natively. On a Mac it needs KiCad 10, which `brew install --cask kicad` installs and the engine finds in `KiCad.app`
(see "Libraries and kicad-cli"). Installing the router needs git and the network, on either system.

## Folders

The engine reads the board's folder and never writes in it. Every request on a board names the folders it works with,
all absolute paths:

| Name | What it is |
|---|---|
| `project` | The board's folder: `board.py` and what it reads. Read only. The file `outline=` names has to be a `.json` file inside it. |
| `out` | One build's folder. A build writes everything straight into it. Every later request on that build (routing, a trial, release, a parts refresh, diff) only reads it. |
| `store` | The project's pino storage, which the boards of a project share: `kicad/`, `routes/<board>/`, `trials/<n>/`, `exports/<board>/<build>/<set>/` (a release into MOLDA's folder for it), `fab/<board>/<name>/` (one from the command line) and `release/<board>/` (the lock and work of a release). |
| `cache` | This computer's, and safe to delete: `parts/` (what jlcsearch said), `krt/` (the router) and `kicad/` (kicad-cli's home for `version`). |

`<board>` is the name of the board's folder, which in MOLDA is the item's id. Each board has its own routes, route
history and route lock, so one board never sees another's copper.

The engine keeps no build history, numbers no builds and reuses none. Whoever calls it does that, and may delete a
build's folder while a route, a trial or a release works from it: each reads what it needs of the build first.

One thing can be written outside these folders. kicad-cli ignores its config home when the path has letters outside
ASCII, so for such a home (`store/kicad/`, and `cache/kicad/` for `version`) the engine reaches it through a link:
`$XDG_RUNTIME_DIR/pino-kicad-<hash>`, or with no runtime folder set `pino-kicad-<user id>-<hash>` in the system's
temporary folder. Where that gives no ASCII link of the user's own (the folder's path is not ASCII, it cannot be
written, or something else has the name), no kicad-cli is run and the engine says why: a build skips KiCad's steps with
the error `kicad_cli_failed`, a route or a trial fails, a release fails at its DRC and `version` adds `kicad_problem`.

## Run it

`F` below is `--out <build folder> --store <storage> --cache <cache>`. The engine runs as a module from `src/` and has no
console script: MOLDA never installs it into its environment, and puts `src/` on `PYTHONPATH` instead. Here, after
`uv sync --frozen`, uv has installed it, so these work as they are. In the rest of this page `pino-kernel` stands for
`uv run python -m pino_kernel.cli`.

```sh
uv run python -m pino_kernel.cli build <board folder> F --number 1
uv run python -m pino_kernel.cli version --cache <cache>
uv run python -m pino_kernel.cli serve
uv run python -m pino_kernel.cli route <board folder> F
uv run python -m pino_kernel.cli router status --cache <cache>
uv run python -m pino_kernel.cli parts get C25804 --cache <cache>
uv run python -m pino_kernel.cli release <board folder> F --dry-run
```

A program the engine starts (kicad-cli, the router's steps) gets no `PYTHONPATH`.

`build` prints the result on stdout and exits 0 when the verdict is `ok`, 1 for `errors` and 2 for `failed`.
Options: `--number N` (what the headline calls the build), `--timeout S` (how long board.py may run, 30 s by default),
`--render` (also a top render of the board), `--no-kicad` (skip every kicad-cli step) and `--offline` (look no parts
up; use what the parts cache holds).

`version` prints `{"kernel", "schema", "kicad_cli", "libraries"}`; kicad-cli's config home for it is `<cache>/kicad/`.
Its steps, and those of `router status` all together, have 10 s. SIGTERM ends any command, with every step it started;
one with more to do about it, such as `serve` or `route`, handles the signal itself.

## Serve protocol

`serve` reads one JSON request per line on stdin and writes one JSON object per line on stdout, flushed. Logs go
to stderr. In the requests below, `…` stands for the four folders, `"project"`, `"out"`, `"store"` and `"cache"`.

```json
{"id": 1, "op": "ping"}
{"id": 2, "op": "build", …, "number": 4, "options": {"timeout": 30, "render": false, "kicad": true, "parts_network": true}}
{"id": 3, "op": "route", …, "options": {"timeout": 900, "step_timeout": 300, "install": true, "cache": true}}
{"id": 4, "op": "route_status", …}
{"id": 5, "op": "cancel", "job": 3}
{"id": 6, "op": "route_net", …, "net": "SDA", "region": [0, 0, 5, 5], "layers": ["F.Cu"], "corridor": [[1, 1]], "rip": ["SCL"], "options": {"install": false}}
{"id": 7, "op": "nudge", …, "part": "R1", "by": [1, 0], "rot": 90, "back": false, "route": false}
{"id": 8, "op": "keep", …, "net": "SDA"}
{"id": 9, "op": "parts", "action": "get", "lcsc": "C25804", "cache": "/…"}
{"id": 10, "op": "fab_profiles"}
{"id": 11, "op": "release_status", …}
{"id": 12, "op": "release", …, "dest": "<store>/exports/<board>/1/fab-0123abcd", "options": {"version": "1", "network": true}}
{"id": 13, "op": "diff", "from": "/path/to/a/build/folder", "to": "/path/to/another"}
{"id": 14, "op": "shutdown"}
```

`parts` takes `cache` alone, and `out` too for `"action": "refresh"`, which asks again about every part of that build.
`out` is the build's folder: `build` writes it, and the others take the folder of a build that finished. For `route`
and the trials that is normally the newest one.

`route`, `route_net` and `nudge` with `route` install a router that is missing, unless `options` has
`"install": false`: then they say that it is missing. A trial says so with `number` 0 and the finding
`router_missing`, and takes no trial number.

Ordered ops are answered in request order: `ping` gives `{"id": 1, "ok": true, "pong": {"kernel": "0.3.0",
"schema": "pino.build/2", "serve": 4, "route_schema": "pino.route/2", "trial_schema": "pino.trial/2",
"parts_schema": "pino.parts/1", "release_schema": "pino.release/2"}}`, `build` gives
`{"id": 2, "ok": true, "result": {...}}`, `route_status` gives `{"id": 4, "ok": true, "status": {...}}` (the `routing`
field of that build as it stands now), `keep` and `nudge` without `route` give `{"id": 8, "ok": true, "result": {...}}`,
`fab_profiles` gives the fab's limits, `release_status` says whether a release would go through, `diff` gives what
changed between the boards of two build folders (see below), and `shutdown` gives `{"id": 14, "ok": true}`.

Job ops (`route`, `route_net`, `nudge` with `route`, `parts`, `release`) run in child processes and do not hold up the
ordered ops. Their progress comes back as `{"id": 3, "event": {...}}` lines and their end as one
`{"id": 3, "ok": true, "result": {...}}`. `cancel` (or its older name `route_cancel`) is answered at once, out of
order, with `{"id": 5, "ok": true, "cancelled": true}` (`false` when no such job runs). `shutdown` and the end of input
cancel running jobs and wait up to 10 s for them.

SIGTERM stops the engine at once, an ordered request half done or not, and it exits 143. This is how MOLDA cancels a
build: it closes the engine's input, signals it 2 s later and kills it 2 s after that. Every step the engine runs
(kicad-cli, board.py, a router script) leads a process group of its own, which neither of the last two reaches, so the
engine ends them itself. Its jobs get 0.5 s to cancel, then are told to end their own steps. A build that is cut off
writes no `result.json`. Only a SIGKILL with no SIGTERM before it, or a crash of the engine, can leave a step running.

A line that is not JSON, an unknown op, or a request that lacks a folder it needs gets
`{"id": <id or null>, "ok": false, "error": "..."}` and the loop goes on. Each build still runs board.py in a fresh
child process.

## Routing

pino routes with KiCadRoutingTools (MIT), pinned to tag v0.17.7 (commit `bc48cce8ac60`). pino does not ship it.
`pino-kernel router install --cache <cache>` fetches it into `<cache>/krt/bc48cce8ac60/`, and so does a route whose
`install` option is not `false`. That folder gets its own Python 3.12 venv (numpy, scipy, shapely) and the release's
prebuilt router core, which pino pins for Linux x86_64 and macOS arm64. Three things are checked against a sha256
pinned in the engine: the fetched source's files, before anything of them runs (`KRT_SOURCE_SHA256`); each package's
wheel, installed with `--require-hashes` and no source builds (`routing/krt-requirements.txt`); and the core. A Python
3.12 that uv has to download is checked by uv, against uv's own list. Nothing is built from source. With `--events`,
`router install` says each line on stdout as `{"event": "log", "line": ...}` before the status. SIGTERM stops the
install and the step it is in.
`pino-kernel router status` reports what is there. The install needs the network, so it runs its own commands without
`UV_OFFLINE`.
`PINO_KRT_DIR` and `PINO_KRT_PYTHON` point pino at a checkout you made yourself. Any other version is refused.

`route` routes the board of the build in `out`. The chain runs one router script per step, each in its own
process group with no display:

1. planes (fill-zone nets, on boards of 4 or more layers; on 2 layers the zone net is routed as tracks)
2. fanout of each four-sided fine-pitch part (QFN, DFN, QFP)
3. each `diff_pair` (a pair the router cannot couple goes on to the next step single-ended)
4. every other net with two or more pads
5. plane repair
6. the `route_hint` lines of `board.py`, in order

pino passes the board's own floors as the router's fab overrides, never lets the router rewrite the rules, and
runs DRC with its own `board.kicad_pro` and `board.kicad_dru`. The router does not keep a hole clearance larger
than its copper clearance, so pino grows its vias until their holes keep it. It also puts router keep-outs round
unplated holes and round copper a footprint draws with no net (an antenna, say). The grid is 0.05 mm when a part
has pads 0.5 mm apart or closer, else 0.1 mm.

After the chain, pino takes only the copper back into its own board, gives it UUIDs hashed from its geometry,
refills the zones, removes stubs, duplicates and dead ends, and runs DRC with schematic parity. Then come its own
checks: floating copper, stubs, loops, pours that reach one pad, tracks thinner than their class, and pairs off
their gap or not coupled. Last it exports `board.glb` from the routed, zone-filled board, as a build exports its
own (a build's model has no routed tracks, so the 3D view takes this one while the copper is a route's); if
that export fails, the route stands, with a warning. The route lands in `store/routes/<board>/<key>/` (`board.kicad_pcb`,
`filled/`, `board.glb`, `copper.json`, `drc.json`, `plan.json`, `key.json`, `route.json`, `log.txt`). The key is a
hash of what the copper depends on: nets by pad, placement, footprints, outline, zones, kept copper, rules, routing
instructions, and the router and kernel versions. The reference labels are in it too: the routed board is the
build's board with the copper on it, and its DRC checks them. A value change keeps the key; moving a part or a label
does not. When the newest kept route's board differs from the new one only by its labels (`labels moved` and nothing
else), a route does not run the router, nor look for or install one: it puts that route's tracks, arcs and vias on
the new build's board, fills the zones, runs DRC with parity and pino's checks, exports `board.glb` and stores the
result as a new route (3 s on the reference board, most of it the model export). Its result says so in `reused` (`{"number", "key"}` of the route it
took the copper from, else `null`) and in its headline (`copper of r3 kept (labels moved)`), and keeps that route's
steps, share and log. `--no-cache` always runs the router. The fast build reports routing as `none`, `running`,
`current` or `stale` (with the reasons), and stale copper is never used as it is: only a new route, by the router or
by this step, makes it current again. One route runs per board.
Routes are cached by key (a kept one with no `board.glb` gets it exported from its kept board, without routing
again), can be cancelled (SIGTERM, or
`route_cancel` in serve) and stop after 300 s per step and 900 s in all.

Claude finishes a route with three trial tools. Each works in `store/trials/<n>/` (the newest 20 are kept) and returns
`board.py` lines; pino never edits `board.py` itself. A route result's `artifacts`, a trial's and the `route` of a
routing state are paths relative to `store`.

- `route-net`: one net again, in a region, on given layers, along a corridor, moving the nets in `rip`. Returns a
  `route_hint` line that replays what it found.
- `nudge`: a part moved or turned, with its courtyard and fit checks and the ratsnest score. With `--route` it also
  routes the whole board. Returns a `place` line and the line it replaces.
- `keep`: a net's routed copper as `keep_route` lines, by pins, with `via(x, y, to=layer)` steps. The board writer
  then writes that copper locked, and the router leaves it alone.

In serve these are `route_net` and `nudge` with `route` (job ops, streamed), and `keep` and `nudge` (ordered).
`--no-install`, `options.install: false` in serve, keeps a trial from installing a router that is missing.

Measured with KiCad 10.0.6 on a desktop computer:

- Reference board (2 layers, 22 parts): the router routes 14 of 14 nets in about 20 s, DRC clean, with nothing to
  finish. GND as a B.Cu plane also gives 14 of 14, in 32 s, so tracks stay the default on 2 layers. The USB pair
  ends up single-ended (a `pair_uncoupled` warning).
- Watchy (4 layers, 86 parts, MIT, fetched by the tests): the router routes 45 of 50 nets (0.90) in about 52 s.
  5 nets are left near the QFN and the accelerometer, and 7 DRC errors are new. 4 of those come from the antenna
  footprint, whose two pads sit inside its own no-net copper, and the hand-routed original has them too. The strict
  pass mark is not met on this board, and its test is marked as an expected failure with these numbers.

## Parts

A part can be named by its LCSC number, JLC's part number. pino asks jlcsearch
(https://github.com/tscircuit/jlcsearch, MIT) about it: stock, price, package, and whether JLC calls it basic,
preferred or extended (an extended part costs a setup fee per part type). `pino-kernel parts search <text>`
(`--basic`, `--preferred`, `--package`, `--limit`), `parts get <LCSC>`, `parts fetch <LCSC>...` and
`parts refresh --out <build folder>`, each with `--cache <cache>`, print one `pino.parts/1` result. Text search leaves out parts whose stock jlcsearch does
not know, which includes many basic parts, so look those up by number.

What jlcsearch said is cached under `<cache>/parts/` with its date. Stock is fresh for 24 hours, and "no such part"
is remembered for 6 hours. When jlcsearch cannot be reached, the fast build waits 5 minutes before asking again,
so a bad connection slows one build and not every save; `parts` and `release` always ask. `PINO_JLCSEARCH_URL` points at another server,
`PINO_PARTS_OFFLINE=1` makes pino ask nothing, and `PINO_PARTS_RECORDED=<folder>` answers from recorded files (tests
use it; `scripts/record_parts.py` records them by hand). A request carries pino's version in its User-Agent and
nothing about you.

board.py can name a part by number alone, `r.path("R1", lcsc="C25744")`. Then pino picks the KiCad symbol and
footprint from KiCad's own libraries: `data/jlc/kicad_map.csv` has a row per number checked by hand, and rules for
plain two-pin passives (0402 to 1206 resistors and capacitors, 0402 to 0805 LEDs) from jlcsearch's category and
package. For any other part, board.py fails at that line and asks for `symbol=` and `footprint=` (with `lcsc=`
kept). pino does not use EasyEDA's library. The build looks up the numbers board.py spells out before it runs,
because board.py's own process only reads the cache.

`hand_fit=True` marks a part you solder yourself: it is left out of JLC's BOM and CPL and of KiCad's position
files. `why="..."` says why board.py chose an extended part. `rotation=` replaces pino's CPL rotation correction
for one part, in degrees counter-clockwise.

Every build checks the assembled parts again (source `parts`): a number JLC does not have, no stock or less than the
board needs (errors), less than five boards' worth or stock that cannot be confirmed (warnings), a part with no
number, and extended parts without `why=`. Stock changes by the day, so these findings are never stored with the
build.

## Fab files

`release` writes the fab files of the build in `out` and of its route into `dest`, which must be one of two folders:

- `store/exports/<board>/<build>/<set>/`, the folder MOLDA makes for a set of pino's export `fab`. It may be there
  already, empty. Its files are named `<slug>-gerbers.zip`, `<slug>-bom.csv` and `<slug>-cpl.csv`, with no version,
  because MOLDA keeps an export's names the same from build to build. This is what the toolkit asks for.
- `store/fab/<board>/<name>/`, from the command line. It must not be there. The names carry the version, as below.

```
fab/<board>/<name>/
  README.md                  what to upload, the parts and what to check in JLC's preview
  manifest.json              the version, the build and route, hashes and the circuit this release holds
  <slug>-v<version>-gerbers.zip  Gerbers and drill files, for the PCB order
  <slug>-v<version>-bom.csv      Comment, Designator, Footprint, JLCPCB Part #, Quantity
  <slug>-v<version>-cpl.csv      Designator, Val, Package, Mid X, Mid Y, Rotation, Layer
  gerbers/                       the same files, unzipped
```

Release refuses, and says why, when:

- `out` holds no build, or one that failed, has errors or ran without kicad-cli
- board.py, or any `.py` or `.json` file of the board's folder, changed since that build (a build's result carries a
  digest of them, `sources`)
- the board is not routed, a route is running, the copper is stale or incomplete, or it has DRC errors
- a part has no LCSC number, an extended part has no `why=`, or a part is out of stock
- the board is outside the sizes JLC assembles

Before plotting, it puts the route's copper onto the build's board, refills it and runs DRC with parity once
more, so the Gerbers match the BOM and CPL even when only a value changed after the route. It asks jlcsearch for
stock again, and the headline and the README name the parts whose stock it could not confirm.

The engine numbers no releases. A release is called its `version` option, or the name of its folder. It never writes
over a folder that has anything in it. The manifest carries the circuit and two fingerprints (`circuit_fingerprint`,
`fab_fingerprint`), which is what numbering releases will need. The same build and route give the same bytes, zip
included. `release_status` (`--dry-run`) only says whether a release would go through.

Positions in the CPL are millimetres from the centre of the board outline, y up, and the Gerbers use the same
origin. The CPL's rotation is KiCad's angle plus a correction per footprint family (`data/jlc/rotations.csv`,
worked out from EIA-481-D tape orientations; its docstring and `NOTICE` say how). None of the corrections has been
checked in JLC's placement preview yet, so release lists every part whose rotation could matter. Look at each one in
the preview before you pay.

`diff` compares the boards of two build folders and answers
`{"id": 4, "ok": true, "changes": {"circuit": [...], "layout": [...]}, "data": {...}}`. `changes` is in words, 50
lines of each at most, the rest counted. `data` is the same for a view to draw: `moved`, each part in both boards that
was moved, turned or put on the other side, as `{"ref": "R1", "from": pose, "to": pose}` with a pose
`{"x", "y", "rot", "back"}` in board millimetres; `nets`, each net whose connections differ, as
`{"name", "change": "added"|"removed"|"changed", "gains": [[ref, pad]], "loses": [...]}`, with `was` for a changed net
that was renamed too (a net only renamed is no change); and `truncated`, when more than 500 parts or nets, or more
than 50 pins of one net, were cut. A build's board has only the copper `board.py` keeps, so a route's tracks are not
compared. A folder with no board answers `the first build has no board to compare` (or `the second build`).

## Reference labels

After placement, the board writer moves each part's reference label (its Reference text) to the first clear spot
beside the part: above, below, left, right (centred, then flush with either end of that side), then the same four
turned 90 degrees. A spot is clear when the text keeps the fab's silk to pad distance from every pad, stays off every
part's body (a label under a part is not seen once it is assembled), off every other label and footprint silk line, and
the fab's copper to edge distance inside the outline. A part's body is its F.Fab or B.Fab outline on that side, or, for
a footprint that draws none, the outline round its pads and silk; the courtyard's margin outside the body does not
block, so a label may sit there (it can still be read). Tracks and zones do not count, since silk over copper is fine
for the fab. When nothing fits, the text gets smaller, never below the fab's minimum text height and line width; when
still nothing fits, the label is hidden and one `label_hidden` info finding names those parts. Bottom parts get their
labels on B.SilkS, mirrored, by the same rules. The text's size is worked out from KiCad's stroke font
(`pcb/labels.py`). The route starts from the build's board, so it keeps them, and a label that moves makes the
route stale (`labels moved`). The next route then keeps the copper (see Routing). On the reference board 3 of 22
labels are hidden (C3, C5, C7).

`b.label(part, ...)` in board.py sets one label by hand and wins: `side="left"` (top, bottom, left or right, centred),
`at=(dx, dy)` (mm from the part's origin, board frame), `rot=90` (degrees; alone it only turns the automatic search) or
`hide=True`. A hand label is not checked; DRC reports one that lands on a pad or another label. A `b.label()` on a
part whose footprint draws no reference on the silkscreen places nothing and gives a `label_not_drawn` warning.

## Design rules

`board.kicad_pro` holds each net class's widths and clearance, with the fab's smallest track and clearance as floors.
`board.kicad_dru` adds the fab limits that differ for vias and pads, plus the copper-to-edge and silkscreen limits.
It has no blanket clearance rule: in KiCad a custom clearance rule replaces every net class's clearance. JLC's
0.15 mm pad to pad rule applies to pads of the Default class only, for the same reason.

## Libraries and kicad-cli

The engine reads KiCad's symbol, footprint and 3D model libraries itself. For each kind it takes
`PINO_KICAD_SYMBOL_DIR`, `PINO_KICAD_FOOTPRINT_DIR` or `PINO_KICAD_3DMODEL_DIR` when set (a wrong one is reported,
not replaced), else `KICAD10_*_DIR`, else the first of `/usr/share/kicad`, `/usr/local/share/kicad`, Flatpak's
`org.kicad.KiCad.Library` extension (system wide, then per user) and, on macOS,
`/Applications/KiCad/KiCad.app/Contents/SharedSupport`. A missing 3D model folder is allowed; every model then counts
as missing.

kicad-cli is `PINO_KICAD_CLI` when set (it may hold arguments, such as a `flatpak run` line), else `kicad-cli` on
`PATH`, else on macOS `/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli`. Every call runs without `DISPLAY` or
`WAYLAND_DISPLAY`, with KiCad's config and cache in `store/kicad/`, and with the library paths passed in, so it never
opens a window or touches the user's KiCad settings. Without kicad-cli the build still runs and says which checks it
skipped.

## The build folder

A build writes straight into `out`, which it expects empty:

```
<out>/
  circuit.json                the circuit board.py declared
  placement.json              poses and ratsnest edges
  board.kicad_sch  board.kicad_pcb  board.kicad_pro  board.kicad_dru  sym-lib-table  fp-lib-table
  filled/                     a copy of the project, with the board's zones filled by kicad-cli
  erc.json  netlist.xml  drc.json
  schematic.svg               the sheet without KiCad's drawing sheet (no border or title block)
  sheet.json                  where each symbol, pin, wire, label and block frame is, in sheet mm
  svg/board-<layer>.svg  board.glb  render-top.png (with --render)
  result.json                 written last and whole; a failed build writes it too
```

A `board.py` whose `Board` has no outline and nothing on it yet (no part, net or rule; a block with no part aside) is
no board yet, which is no failure: the verdict is `ok`, the result says `"empty": true`, and `result.json` is all the
build writes.

A folder counts as a build to route or try only when its `result.json` says the build finished (`ok` or `errors`) and
the board is there, so a half-made folder never counts. The same board gives the same bytes in every file but
`result.json`, which has the timings. The stored result keeps the fast build's own findings and counts. Stock and
routing are added to the result the request answers with.

## The result

`schema/build-result-1.schema.json` describes `pino.build/2` exactly, and `schema/sheet-1.schema.json` describes
`sheet.json`. A result has the build's `number` (the one the request gave, or `null`), a verdict (`ok`, `errors` or
`failed`), a headline such as `On #4: 0 errors, 2 warnings, 18 unrouted` (no `On #4:` without a number), counts, at
most 200 findings (the rest counted in `truncated`), artifact paths relative to `out`, timings per step, the placement
score, what still waits (`routing: not started`), the routing state and the digest of the board's files (`sources`).

Every finding has a source, a code, a severity and a plain message, and where it applies a position: board
millimetres (origin at the outline centre, y up), sheet millimetres (top left, y down) or a file and line.
Connections are checked by the parts and pins on each net, never by net names.

## The 3D model

Every `board.glb`, a build's and a route's, is KiCad's own export, as it writes it: metres, Y up. The engine passes
`--user-origin` with pino's origin, so its zero is the centre of the board outline and the bottom face of the board:
board (x, y) is at glb (x, height, -y). Without it the zero is the corner of KiCad's page.

KiCad 10.0.6 writes one unnamed root. Under it is a node for each footprint that has a 3D model, named by its
designator (two nodes of that name for two models; a part on the back keeps its name), and a node for each layer of the
board, whose mesh is `board_<what>` after the input file, `board.kicad_pcb`: `PCB`, `copper`, `pad`, `via`,
`silkscreen` and `soldermask`. The nodes under a footprint's are its model's, with names that every footprint of the
same model shares. All pads are in one mesh and all copper in another, so no pad and no net has a node of its own. A
footprint with no model file on the computer has no node.

## Nets in refs

`refs.net_rest` writes a net's name as the rest of a MOLDA ref, `net:<name>`: white space, `/` and `%` are
percent-encoded and nothing else changes. `board.py` allows only letters, digits and `_ + . -` in a net's name, so
today its names are written as they are. A net whose `<item>/net:<name>` would be over 200 characters has no ref, and
the build says so with a `net_ref_too_long` warning (source `kernel`). The toolkit's `main/refs.ts` writes refs by
the same rule, and both are tested against `../test/fixtures/net-refs.json`.

## pcbnew

pcbnew: none. Zone fill and DRC use kicad-cli, and the router runs in its own venv, which has no pcbnew. Nothing to
replace in KiCad 11.

## Tests

From this folder:

```sh
uv run pytest
```

Tests that need kicad-cli or KiCad's own libraries carry the `kicad_cli` and `kicad_libs` markers and skip with a
message when those are missing. Tests marked `krt` run a router that is already installed (`PINO_TEST_KRT_CACHE` names the cache folder it is in, or
`PINO_KRT_DIR` a checkout) and skip when there is none (they never install it). Tests marked `network` fetch from GitHub and run only with `PINO_TEST_NETWORK=1`. Every test gets its
own cache folder and runs with parts offline (`tests/workspace.py` plays the caller: it makes the build folders); a test that tries to open an internet socket fails. Parts tests
answer from `tests/fixtures/parts/jlcsearch/` (recorded by hand, with a few made-up parts marked `synthetic`). The fake router in `tests/fake_krt/` stands in for KiCadRoutingTools everywhere else. The unit tests use hand-written libraries in `tests/fixtures/libs/`.
`tests/fixtures/reference/` holds the reference board, built end to end.

## Licences

Apache-2.0, like the rest of pino. Some modules are ported from pcb-kit (MIT); `NOTICE` lists them with pcb-kit's
licence. KiCadRoutingTools (MIT) is fetched on first use, not shipped; `NOTICE` carries its licence too. The CPL
rotation table is pino's own.
