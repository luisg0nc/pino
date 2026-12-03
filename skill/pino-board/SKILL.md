---
name: pino-board
description: How to design a pino circuit board in MOLDA, the item folder and its board.py (parts, pins, nets, placement, rules, routing lines, labels, outline.json), how it is built, checked, measured and routed, the rules for findings and JLC parts, and the refs and tools to use. Use before making or changing a board, when a build or a check of one has findings, and before routing it.
---

# A pino board

A pino board is an item of the project: a folder named by the item's id, with `board.py` in it. Make one with
`mcp__molda__item_new`, `toolkit` `pino`, `kind` `board`; the person is asked first. A new one's `board.py` has
comments and a `Board` with nothing on it: it builds to nothing ("Nothing to show yet"), and the item shows nothing
until you write the board. `example.py`, beside this file, is a small worked board to start from. Once a `Board` has
a part or anything else on it, it needs its outline. A new item is not placed in the Assembly:
`mcp__molda__project` says which are not, and `mcp__molda__item_place` places one. `mcp__molda__project` lists the
items there are. The person describes the board and points at things; you do
the work, placement and routing included. Nobody edits a board by hand.

## Rules

- Never waive a finding yourself. A waiver is the person's call. Fix the cause. `board.py` has no way to exclude a
  check: don't loosen a rule, drop an `expect_` line or rename things to quiet one. If a finding cannot be fixed, say
  that it stays and why.
- Take numbers from the board file with `mcp__molda__pino_measure`, never from a picture.
- When you picture the board, look at the picture, say what you see, and say what it does not show.
- State each job's scope and depth before you start, and name every step you left out.
- Say choices in plain words and gloss any jargon.
- Offer nothing the fab cannot build. pino builds boards of 2 or 4 copper layers, within JLC's limits. A track or via
  under them is refused or is a finding.
- Use JLC parts by LCSC number, basic ones first (an extended part costs a setup fee). An extended part needs `why=`
  in `board.py`. Check stock and class with `mcp__molda__pino_parts` before you use a part.

## Builds

MOLDA builds the board when a `.py` or `.json` file in its folder is saved. Don't run `board.py` yourself. A run of it
has 30 s.

`board.py` reads only `.py` and `.json` files in its folder: the modules it imports and its data, such as the outline
file. A change to any other file, or to one outside the folder, starts no build, and the history doesn't keep it.

- After an edit, call `mcp__molda__build_wait` (with `item`). It answers the verdict and the problems.
- A verdict reads `On #4: 0 errors, 2 warnings, 18 unrouted`. A build with errors is still made. A failed one made
  nothing: the tools then read the last good build, and say so.
- `mcp__molda__pino_check` lists every check with its verdict, then the findings with their places and refs. Narrow it
  with `source`, `severity` or `near` (a part, pad or net).
- A turn does not end while a build started in it runs, or after one failed that you have not answered.
- `mcp__molda__builds` lists the builds. `mcp__molda__compare` says what changed between two: circuit and layout, not
  a route's tracks.

### Many design-rule errors

When a board has many DRC errors, you can hand them to the sub-agent `molda:pino:drc`. It moves parts and labels,
builds and checks, 5 builds at most, then reports what it cleared and what it left. You can also do all of this
yourself with the tools here.

It does not see the conversation. Give it one board's id, and every part that must stay where it is and every size the
person gave that the brief doesn't hold. Check its report with `mcp__molda__pino_check`. What it left because it needs
a choice goes to the person. It cannot route, so route again if it says the copper is stale.

## board.py

```python
from pino import Board, via

# outline=(width, height) in mm, or a file beside board.py: outline="outline.json"
b = Board("ctl", layers=2, outline=(30, 20))

power = b.block("power", "Power in and its light")
j1 = power.path("J1", "Connector_Generic:Conn_01x02", "5V in",
                footprint="Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical", hand_fit=True)
r1 = power.path("R1", "Device:R", "1k", footprint="Resistor_SMD:R_0402_1005Metric", lcsc="C11702")
d1 = power.shunt("D1", "Device:LED", "red", footprint="LED_SMD:LED_0603_1608Metric", lcsc="C2286")

b.supply("+5V", j1[1], r1[1], external=True)
b.net("LED_A", r1[2], d1["A"])
b.gnd(j1[2], d1["K"], external=True)

b.place(j1, edge="left", center=True)
b.zone("GND", layer="B.Cu")
```

Positions are millimetres from the centre of the outline, x right, y up. Angles are degrees counter-clockwise.

### Parts

A block (`b.block(key, title)`) is a group of the schematic. A part is added to one by its role, which is how the
sheet draws it:

| Call | Role |
|---|---|
| `block.path(...)` | in series along the block's main line, left to right in the order declared |
| `block.shunt(...)` | from a node down to ground: two pins, exactly one on GND |
| `block.tap(...)` | from a supply down to a node, such as a pull-up: two pins, exactly one on a supply |
| `block.across(...)` | bridging two nodes of the main line: two pins |

Each takes `(ref, symbol, value, footprint=, lcsc=, why=, hand_fit=, dnp=, rotation=, id=)`.

- `ref` is capitals then a number, such as `R1` or `SW1`, each used once.
- `symbol` and `footprint` are KiCad's, as `Library:Name`. With `lcsc=` alone, `r.path("R1", lcsc="C25744")`, pino
  picks both for the numbers it knows, mostly plain passives. `mcp__molda__pino_parts` says which line to write. For
  any other part, give `symbol=` and `footprint=` and keep `lcsc=`, and check the pins against the datasheet.
- Search KiCad's libraries before you draw a footprint or a symbol by hand. Call `mcp__molda__library` with
  `toolkit` `pino`, `library` `kicad` and a `query`: it lists entries named as `board.py` names them
  (`Resistor_SMD:R_0603_1608Metric`), under `Symbols` or `Footprints`. Give an `entry` from the list to read its pads or
  pins and the line to write. A footprint that is there is used as it is; draw one yourself only when the search finds
  none that fits.
- `hand_fit=True`: the person solders it, so it is left out of JLC's files. `dnp=True`: not fitted.
- `why="..."` (one line) says why an extended part was chosen. `rotation=` corrects one part's angle in JLC's
  placement file.

A pin is `part["VBUS"]`, `part.VBUS` or `part[1]`. A name on several pads stands for all of them.

### Connections

- `b.net(name, *pins)` for a signal, `b.supply(name, *pins, external=False)` for a power rail (KiCad must have a
  `power:<name>` symbol, or pass `symbol=`), `b.gnd(*pins, external=False)` for ground.
- A net's name takes letters, digits and `_ + . -`, and cannot start with `-`.
- Every pin of every part is on a net or marked: `b.nc(*pins)`, or `b.nc_rest(part)` for all that are left.
- A net needs two pins, unless `external=True` says it leaves the board.
- Connections are checked by part and pin, never by name. Say what must hold:
  `b.expect_path(a, b, through=[f1])` (joined, directly or through those parts) and `b.expect_apart(a, b)`.

### Placement

`b.place(target, edge=, center=, along=, near=, side=, at=, rot=, back=)`, once for a part or a group
(`b.group(name, *parts)`, kept together). pino places what you leave alone.

- `edge="left"` (`right`, `top`, `bottom`), with `center=True` or `along=` mm from the middle of that edge.
- `near=` a part, a pin or a group, with `side=` to say which side of it.
- `at=(x, y)` fixes a position. It cannot go with `edge=` or `near=`.
- `back=True` puts it on the bottom.

### Rules and routing lines

- `b.zone(net, layer="B.Cu", region=None)`: a copper pour.
- `b.keepout(region=(x0, y0, x1, y1), layers="all", why="", forbid=...)`: forbid `tracks`, `vias`, `pads`,
  `copperpour` or `footprints` there.
- `b.net_class(name, nets, width=, clearance=, via_diameter=, via_drill=)`: wider tracks for some nets.
- `b.diff_pair("USB_D+", "USB_D-", width=None, gap=None)`: names ending `+` and `-`, or `_P` and `_N`.
- `b.fixed_via(net, at=(x, y))`: a via that stays, for stitching or heat.
- `b.route_hint(net, region=, layers=, corridor=, rip=)` and
  `b.keep_route(net, frm=, to=, layer=, points=[(x, y), via(x, y, to="B.Cu")], width=)`: take these lines from the
  trial tools below.

### Labels

pino puts each part's reference label beside the part on every build, smaller, or hidden with an info finding where
there is no room. To place one yourself: `b.label(part, side="left")`, or `at=(dx, dy)` mm from the part, `rot=90`,
or `hide=True`. A label you place is not checked here; KiCad's design rules report one on a pad or on another label.

### outline.json

For a shape of its own, mounting holes and keep-outs, beside `board.py` (`outline="outline.json"`). It has to be a
`.json` file inside the board's folder: a build refuses any other.

```json
{"board": {"width": 56, "height": 44, "corner_radius": 2,
           "notches": [{"corner": "+x+y", "width": 8, "height": 6}]},
 "mounts": [{"x": -24.5, "y": 18.5, "hole": 3.2, "head": 5.5, "name": "H1"}],
 "keepouts": [{"x": 0, "y": 10, "d": 4, "what": "lid screw boss"}]}
```

Every size that has to fit something else needs a source: the person, a datasheet, or a measurement. Ask once, before
you build, for what is not given and would change the board; list what you assumed.

## Reading the board

All of these read the newest good build. `item` is needed only when the project has more than one board and no ref
says which.

- `mcp__molda__pino_measure`: `gap` (copper edge to copper edge of `a` and `b`), `distance` (centre to centre),
  `edge` (`a` to the board edge), `length`, `width` or `area` of a `net`, or `vias`.
- `mcp__molda__pino_nets`: a net's pins (`net`), a part's pins with their nets (`part`), or every net.
- `mcp__molda__pino_trace`: where a `pin` such as `U1.3` leads, and which pins copper joins already.
- `mcp__molda__pino_ratsnest`: how the placement is doing, and each open connection.
- `mcp__molda__pino_parts`: a JLC part by `lcsc`, or a `search`, with class, package, stock and price.

Refs are `<item>` (the board), `<item>/<part>` (`ctl/U1`), `<item>/<part>.<pin>` (`ctl/U1.3`) and
`<item>/net:<name>` (`ctl/net:VBUS`). pino's tools also take the short names `U1`, `U1.3` and `net:VBUS`. Parts,
pins and nets keep their refs from build to build; tracks, vias and zones don't.

A requirement on a link between two items is checked from one ref of each, so name the ref that has the shape the check
needs. `<item>` or `<item>/board` gives the board's outline on its top face and its box. The outline is the rectangle of
its width and height: notches, round corners and cuts inside are not in it. A part such as `ctl/J1` gives its position,
an axis pointing out of the side it is on, and its courtyard's outline where it has one. These lie on the top face, or
on the bottom face (z = 0) for a part on the back, so they say nothing of how tall the part is or how far it overhangs
its courtyard. Pins and nets give nothing. To hold the board's own size to a limit, such as the inside of an enclosure,
make a requirement with pino's check `fits-within` (`width` along X and `height` along Y, mm).

`mcp__molda__look` pictures `assembly` or `<item>/scene`, the 3D model: parts that have a 3D model and the board can
be picked there, pads and tracks cannot. `mcp__molda__show` takes the person to a view, `mcp__molda__select` selects
refs so they see what you mean, and `mcp__molda__describe` says what a ref is. `mcp__molda__marks` lists the pins the
person put on things; `mcp__molda__mark_resolve` resolves one once what it asks for is done.

## Routing

- `mcp__molda__pino_route_start` routes the newest good build in the background; it takes minutes. When it ends well,
  the board is built again. The next prompt says how it ended (`mcp__molda__jobs` too).
- `mcp__molda__pino_route` with `action: "status"` says how far a route is, or where the copper stands and which nets
  are open; `action: "cancel"` stops one.
- Routing needs the router, which only the person installs (the Toolkits room). While it is missing,
  `pino_route_start` and `pino_route_net` are refused, and so is `pino_nudge` with `route: true`.
  `pino_route` still answers.
- Copper is stale once something it depends on changed, such as a part or a label that moved. Route again.
- To finish what the router left, try: `mcp__molda__pino_route_net` (one net, with a `region`, `layers`, a
  `corridor` or nets to `rip`), `mcp__molda__pino_nudge` (a part moved or turned; `route: true` routes the board with
  it there) and `mcp__molda__pino_keep` (a routed net's copper as `keep_route` lines). None changes anything: each
  answers the line to write into `board.py`.

## Fab files

The files for JLCPCB (Gerbers and drill files, BOM, placement file and a README of what to upload) are the board's
export `fab`. `mcp__molda__export` with `item` and `export: "fab"` makes them from the newest good build and answers
the set's folder and files. The same build again answers the set made earlier. The person can also save the export on
the Export page, and MOLDA then writes its files to `exports/<item>/`. File names have no build number; the README and
`manifest.json` say which build they are from.

It refuses a board that is unrouted, whose copper is stale or that has errors, or whose `board.py` changed since the
build, and it orders nothing. It runs as the board's job, which the person can cancel, so it's refused while the board
is routing. `mcp__molda__pino_check` with `source: "release"` lists what the last one said of the newest good build.

Folders under `.molda/pino/fab/`, if the project has any, are older sets. They're left as they are: don't move, delete
or add to them. For fab files, use `export`.
