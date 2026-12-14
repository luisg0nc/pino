# pino

pino makes circuit boards. A board is a Python file, `board.py`, which says what the parts are, how they're connected
and where they go. MOLDA builds it into a KiCad 10 project each time the board's files are saved, runs KiCad's
electrical and design rule checks and pino's own, and draws the schematic, the board and a 3D model. You describe the
board and point at things. Claude does the work, placement and routing included.

pino is not a PCB editor. You don't place parts or draw tracks by hand.

It is made for boards of 2 or 4 copper layers within JLCPCB's limits. It adds one kind of item, the board, which is a
folder named by its id with `board.py` in it.

## What it needs

- MOLDA 1.4 or later, on x86-64 Linux or an Apple silicon Mac. An Intel Mac cannot run it. On a Mac, MOLDA is a
  preview: "built and smoke-tested by CI; a chat with Claude was not tried on a Mac".
- uv, which runs pino's engine. The MOLDA package comes with it. If you run MOLDA from source, install it from
  [docs.astral.sh/uv](https://docs.astral.sh/uv/).
- Python 3.12 or later for the engine. uv fetches one if your computer has none, so the first setup may need the
  network.
- [KiCad 10](https://www.kicad.org/), with `kicad-cli` and its symbol and footprint libraries. You install it. The 3D
  model library is optional, and without it every part's 3D model counts as missing. For a Mac, see below.
- The router, only for routing. You install it from MOLDA (below), on Linux and on a Mac alike, and that needs git.
- A network connection for part lookups.

On Linux with an x86-64 processor, you can instead have MOLDA run pino's engine in a container, with Docker or Podman.
Then you install neither KiCad nor uv, nor the router: see "Running the engine in a container".

On a Mac, install KiCad with [Homebrew](https://brew.sh):

```sh
brew install --cask kicad
```

pino looks for `kicad-cli` on `PATH` and for the libraries in `/usr/share/kicad`, `/usr/local/share/kicad` and the
library extension of KiCad's Flatpak. On a Mac it also finds both inside `/Applications/KiCad/KiCad.app`, where the
cask puts KiCad, so there is nothing to set. If yours are somewhere else, set `PINO_KICAD_CLI`,
`PINO_KICAD_SYMBOL_DIR`, `PINO_KICAD_FOOTPRINT_DIR` and, for the 3D models, `PINO_KICAD_3DMODEL_DIR` before you start
MOLDA. `PINO_KICAD_CLI` may hold arguments, such as a `flatpak run` line. pino runs KiCad with no window and with
settings of its own, so it doesn't change yours.

## First setup

1. Open the Toolkits room. pino reads "Not set up yet" until its Python environment exists.
2. Press "Make it now".
3. Check the KiCad line. If KiCad or its libraries are missing, install them and press "Check again".
4. To route boards, press "Install the router" on the Router line. It fetches
   [KiCadRoutingTools](https://github.com/drandyhaas/KiCadRoutingTools) 0.17.7 and its prebuilt core from GitHub,
   and numpy, scipy and shapely from the Python package index, and checks each against a SHA-256 kept in pino. It stops
   after 15 minutes if it hasn't ended. The router is optional: without it you can still build and check boards.

If KiCad is missing, a build still runs and says which checks it skipped.

With a container, step 2 is: choose "In a container" under pino, then press "Get the image". Steps 3 and 4 are not
needed, since KiCad and the router come with the image.

## Running the engine in a container

If you have Docker or Podman, MOLDA can run pino's engine in pino's own image instead of on your computer. It is
optional, and only for Linux on x86-64: there is no image for ARM, since the router's prebuilt core has no build for
Linux on ARM.

1. In the Toolkits room, under pino, choose "In a container". The line under it names Docker or Podman and the size.
2. Press "Get the image, about 566 MB". The image takes about 2.2 GB on disk.
3. When the checks read "Ready", build as usual.

The image holds KiCad 10.0.8's `kicad-cli` with its symbol and footprint libraries, from KiCad's packages for Ubuntu
24.04, the router pino pins, KiCadRoutingTools 0.17.7, and the engine's Python environment. It holds none of pino's
code, which MOLDA runs from the toolkit's folder. The engine runs as you and sees only the project, the toolkit and its
own folders. Its KiCad settings stay in pino's folders, as on your computer.

All of KiCad's 3D models take over 3 GB, so the image has only those of common parts: 13 families, among them SMD
resistors, capacitors, inductors, diodes and LEDs, fuses, SOT, SO and QFN packages, 2.54 mm pin headers, USB
connectors, SMD buttons and crystals. `engine/image/3d-models.txt` in pino's repository lists them, and pino's "KiCad 3D
models" line in the Toolkits room points there. A part of another family, such as a radio module, has no body in the 3D
view, and its model counts as missing in the findings. To see every part in 3D, run the engine on your computer with
KiCad's 3D models installed.

The container has the network, which the parts lookup needs. MOLDA does not narrow it to one address: pino's engine only
calls jlcsearch, and the container could reach any address. Routing needs no network there.

When a new pino needs another image, its image line says "The engine's image is out of date" and no build runs in the
old one: press "Get the image" again. `engine/image/SOURCES` in pino's repository says where the source of each program
in the image is, and the image's `/licenses` folder holds their licences.

## A worked board: a 5 V header with an LED

You need a project with pino switched on and ready.

1. Ask in the chat:

   > Make a small board, 30 by 20 mm, with a two pin 5 V input header on the left edge and a red LED with a 1 kΩ
   > resistor that shows the power is there. Use JLC basic parts where you can. I'll solder the header myself.

2. Claude makes the item. In the "Ask before edits" mode, MOLDA shows you a card first. Say it is called `led`. You
   can also make an empty board yourself on the Map: press the "New item" card, pick "Board", type an id and press
   "Make item".
3. Claude writes `led/board.py`. It looks like this:

   ```python
   from pino import Board

   b = Board("led", layers=2, outline=(30, 20))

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

   - A block is a group on the schematic. Parts go into it by the way they're drawn: in series along its line
     (`path`), from a node down to ground (`shunt`), from a supply down to a node (`tap`) or bridging two nodes
     (`across`).
   - `lcsc` is JLC's part number. `hand_fit=True` means you solder the part, so it's left out of JLC's files.
   - Every pin of every part has to be on a net or marked as not connected.
   - Positions are in millimetres from the centre of the outline, x to the right and y up. pino places what you leave
     alone.

4. Saving the file builds the board. The verdict counts errors, warnings and unrouted connections. A build with errors
   is still made. A failed build made nothing, and the last good one stays on screen.
5. Look at the Schematic and Board views and the 3D model. Point at a part and say what you want, or pin a note to it.
6. Ask Claude to route it. Routing runs in the background and takes minutes. The Routing panel and the status line
   show how far it is, and the status line has "Cancel". When it ends well, the board is built again.
7. If something moves after routing, the copper is out of date. Route again.
8. When the board is routed and has no errors, open the Export page and press "Make usual" on the board's row. It makes
   the export "Fab files for JLCPCB": the Gerbers and drill files, the BOM, the placement file and a README that says
   what to upload.

pino orders nothing. Before you pay, check every part's position and rotation in JLC's placement preview. The
rotation corrections pino applies haven't been checked there yet. The export is refused for a board that is unrouted,
has stale copper or errors, or changed since its last build.

For a board with a shape of its own, mounting holes or keep-outs, Claude writes an `outline.json` beside `board.py` and
uses `outline="outline.json"`.

## Views and panels

| View | What it shows |
| --- | --- |
| Schematic | KiCad's sheet, redrawn from the build's own drawing. Click a part, pin or wire to select it, drag to pan and scroll to zoom. |
| Board | The layers as a technical drawing, with the build's findings and your pins on it. "Fit", or the F key, frames the board. |

A part you select stays selected across the Schematic, the Board and the 3D model. In 3D you can pick the board and
parts that have a 3D model, not pads or tracks.

| Panel | What it does |
| --- | --- |
| Layers | Picks the copper layer on top, and switches pours, ratsnest, silk and net colours. |
| Checks | The build's findings as errors, warnings and notes. Click one to go to its place. |
| Net | For the selected net, its parts and pins, and whether the checks found it connected as `board.py` says. |
| Routing | How the route stands: progress while one runs, open nets and rule errors after one, or why the copper is stale, and the board's size and counts. |

## What a board needs

MOLDA can ask an item what it takes to make it, so that a toolkit that gathers a project's needs, such as a build
booklet, can list them. pino answers from a good build of the board:

- The bare board, to order: "Circuit board led", with its layers, size and thickness. No supplier is named.
- One line to buy for each distinct component, with how many the board takes, its value and package, and its
  designators, such as `R1, R2`. Where `board.py` names an LCSC number, parts with that number are one line, with a
  link to the part at LCSC. Without one, parts with the same symbol, value and footprint are one line.

A part you solder yourself (`hand_fit=True`) is on the list, since you still have to buy it. A part with `dnp=True` is
left off, and so is one whose footprint KiCad keeps out of the BOM, as its test point pads, mounting holes, fiducials,
solder jumpers and net ties are. The list has no prices or stock.

## What Claude gets

| Tool | What it does |
| --- | --- |
| `pino_check` | Every check with its verdict, then the findings with their places and refs. |
| `pino_measure` | Gaps, distances, distance to the board edge, and a net's length, width, area or vias, from the board file. |
| `pino_nets`, `pino_trace`, `pino_ratsnest` | What a net or a part joins, where a pin leads, and how the placement is doing. |
| `pino_parts` | Looks up or searches JLC parts, with stock, price, package and whether JLC calls them basic or extended. |
| `pino_route_start`, `pino_route` | Routes in the background, and reports or cancels a route. |
| `pino_route_net`, `pino_nudge`, `pino_keep` | Try one net again, try a part moved, or keep a routed net's copper. Each answers with a line for `board.py` and changes nothing. |

For a board with many design rule errors, Claude can hand them to pino's sub-agent, which runs on Claude Sonnet. It
moves parts and labels, builds at most 5 times, and reports what it cleared and what it left. It doesn't move parts
that the brief or a link names, change sizes you gave or waive a finding.

Claude doesn't waive findings either. If one can't be fixed, it says that it stays and why. Whether to accept it is
your call.

## Parts and the network

pino looks parts up on [jlcsearch](https://github.com/tscircuit/jlcsearch) for stock, price and package. A request
carries pino's version and nothing about you. Answers are cached on your computer, stock for 24 hours. Every build
checks the assembled parts again, so a part JLC doesn't have or can't supply is a finding. This lookup is why pino's
container has the network. An extended part costs a setup fee at JLC, so pino asks `board.py` to say why one was
chosen.

With only an LCSC number, pino picks the KiCad symbol and footprint for the numbers it knows, mostly plain resistors,
capacitors and LEDs. For any other part, `board.py` names them, and you or Claude should check the pins against the
datasheet.

## What goes well, and what doesn't

pino's router, KiCadRoutingTools, may not finish a dense board, and Claude then finishes the rest. pino routes a USB
pair as a pair and keeps keep-out areas clear, but it checks no impedance. Give measured sizes, part numbers or
datasheet values rather than descriptions.
