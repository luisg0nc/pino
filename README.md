# pino

pino is a toolkit for [MOLDA](https://molda.luisg.me), a Linux desktop workbench where an AI coding agent builds
things. With pino, the agent writes a circuit board in Python. pino builds it into a KiCad project on your computer,
runs the checks and shows the schematic and the board. It can route the board, and it exports the files a board maker
asks for. It can also look up JLC parts, which uses the network.

## What it needs

- KiCad 10, with `kicad-cli` and its symbol and footprint libraries. Install it yourself.
- [uv](https://docs.astral.sh/uv/), which makes the Python environment for pino's engine. The MOLDA package comes with
  uv. If you run MOLDA from source, install uv yourself. The first time, press "Make it now" in MOLDA's Toolkits room.
  The engine needs Python 3.12 or later, and uv downloads one if your computer has none.
- For routing, [KiCadRoutingTools](https://github.com/drandyhaas/KiCadRoutingTools). pino downloads it only when you
  press "Install the router". You can do everything else without it.

## Add it to MOLDA

The MOLDA package comes with pino. To add another version, open the Toolkits room with no project open and press
"Add a toolkit". Then give it a release's `pino-<version>.tgz`, either as a file or as its `https` address. When MOLDA
has two versions of pino, it runs the newer one that it can load.

A toolkit is trusted code. It runs with your rights and MOLDA doesn't sandbox it.

## Work on it

You need Node 22.12 or later and pnpm.

```sh
pnpm install
pnpm typecheck
pnpm test          # the unit tests, against a stand-in engine
pnpm run pack      # builds dist/ and writes pino-<version>.tgz
```

`pnpm install` takes `@molda/sdk` from the `sdk-v1.0.0` release of [MOLDA](https://github.com/luisg0nc/molda), at the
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

To try a change in MOLDA, pack it and add the archive as a file. Give it a higher version in `toolkit.json` than the
one MOLDA has, or MOLDA won't switch to it. [Writing a toolkit](https://github.com/luisg0nc/molda/blob/main/docs/toolkits.md)
is the guide to the contract between a toolkit and MOLDA.

## Licence

Apache-2.0. See [LICENSE](LICENSE). The engine has code ported from other projects, and their notices are in
[engine/NOTICE](engine/NOTICE).
