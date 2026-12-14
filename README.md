<p align="center">
  <img src="icons/pino.svg" alt="The pino logo: a chip seen from above" width="96" height="96">
</p>

<h1 align="center">pino</h1>

<p align="center">
  Circuit boards, written in Python by an AI coding agent.<br>
  You point at the board. The agent writes <code>board.py</code>. MOLDA builds it with KiCad every time it's saved.
</p>

<p align="center">
  <a href="https://github.com/luisg0nc/pino/actions/workflows/ci.yml"><img src="https://github.com/luisg0nc/pino/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="Apache-2.0 licence"></a>
</p>

<p align="center">
  A toolkit for <a href="https://github.com/luisg0nc/molda">MOLDA</a> ·
  <a href="https://molda.luisg.me/pino/">pino in the MOLDA manual</a>
</p>

<p align="center">
  <a href="#why-pino">Why</a> ·
  <a href="#features">Features</a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#contributing">Contributing</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/luisg0nc/pino/main/docs/images/hero-dark.png">
    <img src="https://raw.githubusercontent.com/luisg0nc/pino/main/docs/images/hero.png" alt="The button board of a MOLDA demo project in 3D: six push buttons, a module, a USB socket and a few small parts, with its case drawn faintly below" width="700">
  </picture>
</p>

> [!NOTE]
> pino is new as a toolkit for MOLDA, which runs on x86-64 Linux and on Apple silicon Macs. On a Mac, MOLDA is a
> preview: "built and smoke-tested by CI; a chat with Claude was not tried on a Mac". Expect rough edges, and please
> [open an issue](https://github.com/luisg0nc/pino/issues) when you find one.

## Why pino

pino is a toolkit for [MOLDA](https://molda.luisg.me), a desktop workbench where an AI coding agent builds
things. With pino, the agent writes a circuit board in Python. pino builds it into a KiCad project on your computer,
runs the checks and shows the schematic and the board. You describe the board and point at things, and the agent does
the work, placement and routing included.

pino is not a PCB editor. You don't place parts or draw tracks by hand. It is made for boards of 2 or 4 copper layers
within JLCPCB's limits.

## Features

- **Built on every save.** Each save of the board's files makes a KiCad 10 project, with a schematic, a board and a 3D
  model.
- **Checked every time.** KiCad's electrical and design rule checks run with pino's own. Click a finding to go to its
  place.
- **Point, don't describe.** Select a part, pin or wire on the schematic, a part on the board or in 3D, or pin a note,
  and tell the agent what you want.
- **Routing.** pino can route the board in the background, with
  [KiCadRoutingTools](https://github.com/drandyhaas/KiCadRoutingTools). It may not finish a dense board, and the agent
  then finishes the rest. It routes a USB pair as a pair but checks no impedance.
- **JLC parts.** It can look up and search JLC parts, with stock and price, which uses the network.
- **A list of what to get.** It tells MOLDA the board to order and the components to buy, each once with its count.
- **Files for ordering.** It exports what a board maker asks for. For JLCPCB that is the Gerbers and drill files, the
  BOM, the placement file and a README that says what to upload.

pino orders nothing. Before you pay, check every part's position and rotation in JLC's placement preview: the rotation
corrections pino applies haven't been checked there yet.

## Getting started

### Requirements

- MOLDA 1.4 or later, on x86-64 Linux or an Apple silicon Mac, with [Claude Code](https://code.claude.com/docs)
  installed and signed in. An Intel Mac cannot run it.
- [KiCad 10](https://www.kicad.org/), with `kicad-cli` and its symbol and footprint libraries. Install it yourself. The
  3D model library is optional. For a Mac, see [KiCad on a Mac](#kicad-on-a-mac).
- [uv](https://docs.astral.sh/uv/), which makes the Python environment for pino's engine. The MOLDA package comes with
  uv. If you run MOLDA from source, install uv yourself. The engine needs Python 3.12 or later, and uv downloads one if
  your computer has none.
- For routing, [KiCadRoutingTools](https://github.com/drandyhaas/KiCadRoutingTools). pino downloads it only when you
  press "Install the router", on Linux and on a Mac alike, and that needs git. You can do everything else without it.
- A network connection for looking up JLC parts.

#### Or in a container

On Linux with an x86-64 processor, MOLDA can run pino's engine in a container instead, with Docker or Podman. Then
you install neither KiCad nor uv, and nothing for the router. In the Toolkits room, choose "In a container" under pino
and press "Get the image". The image is about 566 MB to download and takes about 2.2 GB on disk.

It holds KiCad 10.0.8's `kicad-cli` with its symbol and footprint libraries and the 3D models of common parts, from
KiCad's own packages for Ubuntu 24.04,
the router pino pins (KiCadRoutingTools 0.17.7 with its Python packages and prebuilt core), and the engine's Python
environment. It holds none of pino's code: MOLDA runs the engine from the toolkit's folder, as it does on your computer.
In the container the engine runs as you and sees the project, the toolkit and its own folders.

All of KiCad's 3D models take over 3 GB, so the image has only 13 common families of them, which
[engine/image/3d-models.txt](engine/image/3d-models.txt) lists: SMD passives and LEDs, fuses, common IC packages, pin
headers, USB connectors, buttons and crystals. In the container a part of another family has no body in a board's 3D
view, and pino's "KiCad 3D models" line in the Toolkits room says so.

The container has the network, for the parts lookup. MOLDA gives it the whole network: the engine only calls
jlcsearch.tscircuit.com, but the container could reach any address.

The container is optional. There is no image for ARM computers, a Mac among them, since the router's prebuilt core has
no build for Linux on ARM. [engine/image/SOURCES](engine/image/SOURCES) says where the source of each program in the
image is, and `/licenses` in the image holds their licences.

#### KiCad on a Mac

With [Homebrew](https://brew.sh) installed, run this in a terminal:

```sh
brew install --cask kicad
```

pino finds `kicad-cli` and the libraries inside `KiCad.app` in your Applications folder, so there is nothing to set.
If MOLDA was open meanwhile, press "Check again" in the Toolkits room.

### Install

The [MOLDA package](https://github.com/luisg0nc/molda/releases/latest) comes with pino. To add another version, open
the Toolkits room with no project open and press "Add a toolkit". Then give it a
[release's](https://github.com/luisg0nc/pino/releases) `pino-<version>.tgz`, either as a file or as its `https`
address. When MOLDA has two versions of pino, it runs the newer one that it can load.

A toolkit is trusted code. It runs with your rights and MOLDA doesn't sandbox it.

### First setup

Open the Toolkits room and press "Make it now" under pino. If the KiCad line says KiCad or its libraries are missing,
install them and press "Check again". To route boards, press "Install the router". Then, in a project with pino
switched on, ask for a board in the chat:

> Make a small board, 30 by 20 mm, with a two pin 5 V input header on the left edge and a red LED with a 1 kΩ resistor
> that shows the power is there. Use JLC basic parts where you can. I'll solder the header myself.

The [manual](https://molda.luisg.me/pino/) follows this board to the files for ordering it, and says what to set if
KiCad is somewhere pino doesn't look.

## How it works

A board is a folder of a MOLDA project, named by its id, with a `board.py` that says what the parts are, how they're
connected and where they go. The agent, Claude Code, writes it:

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

MOLDA builds the board each time its files are saved. pino's engine, a Python package in `engine/`, runs `board.py`,
writes the KiCad project and runs the checks. The agent gets tools from pino to read the findings, measure, look up
parts and route.

## Contributing

Issues and pull requests are welcome. For anything bigger than a small fix, open an issue first.
[CONTRIBUTING.md](https://github.com/luisg0nc/pino/blob/main/CONTRIBUTING.md) says how to send a change. Report a
security problem in private, as [SECURITY.md](https://github.com/luisg0nc/pino/blob/main/SECURITY.md) says.

### Work on it

You need Node 22.12 or later and pnpm.

```sh
pnpm install
pnpm typecheck
pnpm test          # the unit tests, against a stand-in engine
pnpm run pack      # builds dist/ and writes pino-<version>.tgz
```

`pnpm install` takes `@molda/sdk` from the `sdk-v1.4.0` release of [MOLDA](https://github.com/luisg0nc/molda), at the
address `package.json` names. The `@molda` name on npm belongs to someone else, so never install `@molda/sdk` from
the npm registry.

Keep the `run` in `pnpm run pack`. `pnpm pack` is pnpm's own command and makes an npm package.

The engine is in `engine/`, described in [its README](engine/README.md). Its tests can run without KiCad or the router:

```sh
cd engine
uv sync --frozen
uv run --no-sync pytest -m "not kicad_cli and not kicad_libs and not krt and not network"
```

No unit test runs KiCad. After a change to the engine, or to how the toolkit reads a build, run the check that does.
It needs KiCad 10. From the repository's root:

```sh
export UV_PROJECT_ENVIRONMENT="$PWD/engine/.venv"
uv sync --frozen --no-install-project --project engine
node test/real-build.mjs
```

That check routes nothing. This one installs the router into an empty folder, as "Install the router" does, and runs
the engine's tests that route a real board. It needs KiCad 10, git and the network:

```sh
uv sync --frozen --project engine
bash test/real-route.sh <an empty folder outside the checkout>
```

The engine's image is made from `engine/Containerfile`. Build it from the repository's root:

```sh
docker build -f engine/Containerfile --build-arg LOCK_SHA256="$(sha256sum engine/uv.lock | cut -d' ' -f1)" -t pino-engine .
```

The same check of the reference board runs in it, each engine process in a container as MOLDA runs one, with no KiCad
and no environment on your computer:

```sh
node test/real-build.mjs --image pino-engine
```

CI builds the image, and pushes nothing, when the Containerfile, the lock or the router's pins change. Only the "Engine
image" workflow, which is run by hand for a release, pushes it. It prints the digest and the size that `container` in
`toolkit.json` takes. A new KiCad, router or lock needs a new image; a change to the engine's own code does not.

To try a change in MOLDA, pack it and add the archive as a file. Give it a higher version in `toolkit.json` than the
one MOLDA has, or MOLDA won't switch to it. [Writing a toolkit](https://github.com/luisg0nc/molda/blob/main/docs/toolkits.md)
is the guide to the contract between a toolkit and MOLDA.

## Licence

Apache-2.0. See [LICENSE](LICENSE). The engine has code ported from other projects, and their notices are in
[engine/NOTICE](engine/NOTICE). The engine's image carries KiCad (GPL-3.0), KiCad's libraries and some of its 3D
models (CC-BY-SA-4.0 with KiCad's exception) and the router (MIT), each as it was built by its makers, with their
licences and where their source is.
