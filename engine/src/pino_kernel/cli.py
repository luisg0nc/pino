"""pino-kernel: build a board once, or serve builds over JSON lines.

    pino-kernel build <project> FOLDERS [--number N] [--timeout S] [--render] [--no-kicad] [--offline]
    pino-kernel version --cache DIR
    pino-kernel serve
    pino-kernel router status|install --cache DIR
    pino-kernel route <project> FOLDERS [--timeout S] [--step-timeout S] [--no-install] [--no-cache]
                                [--keep-steps] [--events]
    pino-kernel route-net <project> FOLDERS --net N [--region=x0,y0,x1,y1] [--layers L ...] [--corridor=x,y ...]
                                    [--rip P ...] [--events]
    pino-kernel nudge <project> FOLDERS --part REF [--by=dx,dy] [--rot DEG] [--back | --front] [--route] [--events]
    pino-kernel keep <project> FOLDERS --net N
    pino-kernel release <project> FOLDERS --dest DIR [--version V] [--offline] [--events]
    pino-kernel release <project> FOLDERS --dry-run [--offline]
    pino-kernel parts search <text> --cache DIR [--package P] [--basic] [--preferred] [--limit N] [--events]
    pino-kernel parts get <LCSC> | fetch <LCSC>... | refresh --out DIR, each with --cache DIR [--events]

<project> is the board's folder, which is only read. FOLDERS is --out DIR (the build's folder: `build` writes it,
the others read it), --store DIR (the project's pino storage) and --cache DIR (this computer's), as folders.py says.

`build` prints one build result (schema pino.build/2) on stdout and exits 0 for ok, 1 for errors,
2 for failed. `serve` reads one JSON request per stdin line and answers one JSON object per stdout
line (see serve.py). `route` prints one route result (schema pino.route/2), or with --events one
progress event per line and last {"event": "done", "result": ...}; it exits 0 ok, 1 errors, 2 failed,
timed out or busy, 130 cancelled. `parts` prints one parts result (schema pino.parts/1), or with --events
{"event": "done", "result": ...}; it exits 0, or 2 when jlcsearch could not answer and nothing was cached.
`--no-cache` of `route` runs the router again for a route that is kept.
`release` writes the fab files of the build in --out into --dest, which is `<store>/fab/<board>/<name>/`, calls the
release --version (the folder's name when not given) and prints one release result (schema pino.release/2); with
--dry-run it prints what stands in the way and writes nothing. It exits 0 released, 1 refused, 2 failed, busy or
asked wrongly, 130 cancelled; SIGTERM and SIGINT cancel.
Logs go to stderr; nothing else is written to stdout.
"""

from __future__ import annotations

import argparse
import json
import signal
import sys
import time
from pathlib import Path

from . import __version__, children
from .build import BuildOptions, build
from .folders import Folders
from .kicad_cli import KicadCli, NoKicadHome
from .libraries import LibrariesNotFound, discover
from .result import SCHEMA

EXIT = {"ok": 0, "errors": 1, "failed": 2}
# What the steps of `version`, and of `router status` all together, have. The app's readiness check asks both and gives
# each PROBE_MS (the toolkit's main/index.ts), which is more: the engine answers in words before it is ended.
PROBE_TIMEOUT_S = 10.0


def _version(cache: Path) -> dict:
    try:
        libs = discover()
        libraries = libs.path_vars()
    except LibrariesNotFound:
        libs, libraries = None, None
    kicad, problem = None, None
    argv = KicadCli.find()
    if argv and libs is not None:
        # A home that stays: one made for the run would be left behind by a run that is ended.
        cli = KicadCli(libs, cache.resolve() / "kicad", argv)
        try:
            cli.ascii_home()
            kicad = cli.version(timeout=PROBE_TIMEOUT_S) or None
        except NoKicadHome as e:
            problem = str(e)
    out = {"kernel": __version__, "schema": SCHEMA, "kicad_cli": kicad, "libraries": libraries}
    return {**out, "kicad_problem": problem} if problem else out


def _router(action: str, cache: Path, events: bool = False) -> int:
    """`events`: an install says its lines on stdout, one {"event": "log", "line"} each, before the status."""
    from .routing import krt as K

    def say(line: str) -> None:
        if events:
            print(json.dumps({"event": "log", "line": line}, ensure_ascii=False), flush=True)
        else:
            print(line, file=sys.stderr)

    out = {"router": "KiCadRoutingTools", "version": K.KRT_VERSION, "commit": K.KRT_COMMIT, "installed": False,
           "root": None, "problems": []}
    deadline = None
    try:
        if action == "install":
            import threading

            # Each step of an install leads a group of its own, which a signal to the engine does not reach.
            cancel = threading.Event()
            signal.signal(signal.SIGTERM, lambda s, f: cancel.set())
            found = K.install(cache, on_line=say, cancel=cancel)
        else:
            deadline = time.monotonic() + PROBE_TIMEOUT_S
            found = K.locate(cache, deadline=deadline)
        out["installed"], out["root"] = True, str(found.root)
        out["problems"] = [f.to_json() for f in K.check(found, deadline=deadline)]
    except K.RouterMissing as e:
        out["problems"] = [e.finding.to_json()]
    sys.stdout.write(json.dumps(out, ensure_ascii=False) + "\n")
    return 0 if out["installed"] and not out["problems"] else 1


ROUTE_EXIT = {"ok": 0, "errors": 1, "failed": 2}


def _numbers(text: str, n: int, what: str) -> list[float]:
    try:
        out = [float(v) for v in text.split(",")]
    except ValueError:
        raise SystemExit(f"pino-kernel: {what} takes {n} numbers, comma separated") from None
    if len(out) != n:
        raise SystemExit(f"pino-kernel: {what} takes {n} numbers, comma separated")
    return out


def _folders_of(args) -> Folders:
    return Folders(args.project, args.out, args.store, args.cache)


def _trial(args) -> int:
    import threading

    from .routing import trials
    from .routing.job import RouteOptions

    cancel = threading.Event()
    signal.signal(signal.SIGTERM, lambda s, f: cancel.set())
    signal.signal(signal.SIGINT, lambda s, f: cancel.set())
    lock = threading.Lock()

    def emit(event: dict) -> None:
        if getattr(args, "events", False):
            with lock:
                sys.stdout.write(json.dumps(event, ensure_ascii=False) + "\n")
                sys.stdout.flush()

    if args.command == "route-net":
        result = trials.route_net(_folders_of(args), args.net,
                                  region=_numbers(args.region, 4, "--region") if args.region else None,
                                  layers=args.layers or None,
                                  corridor=[tuple(_numbers(c, 2, "--corridor")) for c in args.corridor or []] or None,
                                  rip=args.rip or (), options=RouteOptions(install=not args.no_install),
                                  events=emit, cancel=cancel)
    elif args.command == "nudge":
        back = True if args.back else False if args.front else None
        result = trials.nudge(_folders_of(args), args.part, by=tuple(_numbers(args.by, 2, "--by")) if args.by else (0.0, 0.0),
                              rot=args.rot, back=back, route=args.route,
                              options=RouteOptions(install=not args.no_install), events=emit, cancel=cancel)
    else:
        result = trials.keep(_folders_of(args), args.net)
    if getattr(args, "events", False):
        emit({"event": "done", "result": result.to_dict()})
    else:
        sys.stdout.write(result.to_json())
        sys.stdout.flush()
    return 0 if result.ok else 1


def _route(args) -> int:
    import threading

    from .routing.job import RouteOptions, route_project

    cancel = threading.Event()

    def stop(signum, frame):
        cancel.set()

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    lock = threading.Lock()

    def emit(event: dict) -> None:
        if args.events:
            with lock:
                sys.stdout.write(json.dumps(event, ensure_ascii=False) + "\n")
                sys.stdout.flush()

    options = RouteOptions(timeout=args.timeout, step_timeout=args.step_timeout, install=not args.no_install,
                           cache=not args.no_cache, keep_steps=args.keep_steps)
    result = route_project(_folders_of(args), options=options, events=emit, cancel=cancel)
    if args.events:
        emit({"event": "done", "result": result.to_dict()})
    else:
        sys.stdout.write(result.to_json())
        sys.stdout.flush()
    if result.state == "cancelled":
        return 130
    return ROUTE_EXIT.get(result.verdict, 2)


def _parts_arguments(parser) -> None:
    actions = parser.add_subparsers(dest="action", required=True)
    search = actions.add_parser("search", help="search jlcsearch")
    search.add_argument("text")
    search.add_argument("--package", default=None)
    search.add_argument("--basic", action="store_true", help="basic parts only")
    search.add_argument("--preferred", action="store_true", help="preferred parts only")
    search.add_argument("--limit", type=int, default=8)
    get = actions.add_parser("get", help="one part by its LCSC number")
    get.add_argument("lcsc", nargs=1)
    fetch = actions.add_parser("fetch", help="several parts by their LCSC numbers")
    fetch.add_argument("lcsc", nargs="+")
    refresh = actions.add_parser("refresh", help="ask again about every part of a build")
    refresh.add_argument("--out", type=Path, required=True, help="the build's folder")
    for a in (search, get, fetch, refresh):
        a.add_argument("--cache", type=Path, required=True, help="this computer's cache folder")
        a.add_argument("--events", action="store_true")


def _parts(args) -> int:
    from .parts.ops import run_parts

    result, code = run_parts(args.action, cache=args.cache, q=getattr(args, "text", None), lcsc=getattr(args, "lcsc", None),
                             package=getattr(args, "package", None), basic=getattr(args, "basic", False),
                             preferred=getattr(args, "preferred", False), limit=getattr(args, "limit", 8),
                             out=getattr(args, "out", None))
    if args.events:
        sys.stdout.write(json.dumps({"event": "done", "result": result.to_dict()}, ensure_ascii=False) + "\n")
    else:
        sys.stdout.write(result.to_json())
    sys.stdout.flush()
    return code


def _release(args) -> int:
    import threading

    from .release.job import ReleaseOptions, check_dest, check_version, readiness, release_project

    folders = _folders_of(args)
    if args.dry_run:
        status = readiness(folders, network=not args.offline)
        sys.stdout.write(json.dumps(status.to_json(), indent=1, sort_keys=True, ensure_ascii=False) + "\n")
        return 0 if status.ready else 1
    if args.dest is None:
        print("pino-kernel: release needs --dest, the folder to write, or --dry-run", file=sys.stderr)
        return 2
    try:
        check_dest(folders, args.dest)
        if args.version is not None:
            check_version(args.version)
    except ValueError as e:
        print(f"pino-kernel: {e}", file=sys.stderr)
        return 2
    cancel = threading.Event()
    signal.signal(signal.SIGTERM, lambda s, f: cancel.set())
    signal.signal(signal.SIGINT, lambda s, f: cancel.set())

    def emit(event: dict) -> None:
        if args.events:
            sys.stdout.write(json.dumps(event, ensure_ascii=False) + "\n")
            sys.stdout.flush()

    result = release_project(folders, args.dest, ReleaseOptions(version=args.version, network=not args.offline),
                             events=emit, cancel=cancel)
    if args.events:
        emit({"event": "done", "result": result.to_dict()})
    else:
        sys.stdout.write(result.to_json())
        sys.stdout.flush()
    return {"released": 0, "refused": 1, "cancelled": 130}.get(result.state, 2)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="pino-kernel", description="pino's engine: board.py to a KiCad project")
    sub = parser.add_subparsers(dest="command", required=True)
    def board_parser(name: str, help: str):
        """A command on a board: its folder, and the three the engine writes or reads."""
        one = sub.add_parser(name, help=help)
        one.add_argument("project", type=Path, help="the board's folder, which is only read")
        one.add_argument("--out", type=Path, required=True, help="the build's folder")
        one.add_argument("--store", type=Path, required=True, help="the project's pino storage")
        one.add_argument("--cache", type=Path, required=True, help="this computer's cache folder")
        return one

    b = board_parser("build", "build a board once and print the result")
    b.add_argument("--number", type=int, default=None, help="the build's number, as its headline says it")
    b.add_argument("--timeout", type=float, default=30.0, help="seconds board.py may run (default 30)")
    b.add_argument("--render", action="store_true", help="also render a picture of the board's top")
    b.add_argument("--no-kicad", action="store_true", help="skip every kicad-cli step")
    b.add_argument("--offline", action="store_true", help="look no parts up; use what the parts cache holds")
    v = sub.add_parser("version", help="print versions and where the libraries are")
    v.add_argument("--cache", type=Path, required=True, help="this computer's cache folder")
    sub.add_parser("serve", help="answer JSON-line requests on stdin")
    r = sub.add_parser("router", help="show or install the router (KiCadRoutingTools)")
    r.add_argument("action", choices=["status", "install"])
    r.add_argument("--cache", type=Path, required=True, help="this computer's cache folder")
    r.add_argument("--events", action="store_true", help="install: say each line on stdout, one JSON object per line")
    rt = board_parser("route", "route a build's board and print the result")
    rt.add_argument("--timeout", type=float, default=900.0, help="seconds the whole route may take (default 900)")
    rt.add_argument("--step-timeout", type=float, default=300.0, help="seconds one router step may take (default 300)")
    rt.add_argument("--no-install", action="store_true", help="fail instead of installing the router")
    rt.add_argument("--no-cache", action="store_true", help="route again even when this board was routed before")
    rt.add_argument("--keep-steps", action="store_true", help="keep every router step's files in the route folder")
    rt.add_argument("--events", action="store_true", help="print progress events, one JSON object per line")
    rn = board_parser("route-net", "try one net with the router and print a route_hint line")
    rn.add_argument("--net", required=True)
    rn.add_argument("--region", default=None, help="x0,y0,x1,y1 in mm (write --region=-5,-5,5,5)")
    rn.add_argument("--layers", nargs="+", action="extend", default=None)
    rn.add_argument("--corridor", action="append", default=None, help="x,y in mm, once per point (--corridor=0,0)")
    rn.add_argument("--rip", nargs="+", action="extend", default=None,
                    help="nets (or patterns) the router may move; write --rip=-5V for a name that starts with -")
    rn.add_argument("--no-install", action="store_true", help="fail instead of installing the router")
    rn.add_argument("--events", action="store_true")
    nd = board_parser("nudge", "try a part somewhere else and print a place line")
    nd.add_argument("--part", required=True)
    nd.add_argument("--by", default=None, help="dx,dy in mm (write --by=-1,0)")
    nd.add_argument("--rot", type=float, default=None)
    side = nd.add_mutually_exclusive_group()
    side.add_argument("--back", action="store_true")
    side.add_argument("--front", action="store_true")
    nd.add_argument("--route", action="store_true", help="also route the board with the part moved")
    nd.add_argument("--no-install", action="store_true", help="with --route: fail instead of installing the router")
    nd.add_argument("--events", action="store_true")
    kp = board_parser("keep", "print keep_route lines for a net's routed copper")
    kp.add_argument("--net", required=True)
    _parts_arguments(sub.add_parser("parts", help="look up JLC parts: stock, price, basic or extended"))
    rl = board_parser("release", "write a build's fab files for JLC")
    rl.add_argument("--dest", type=Path, default=None, help="the folder to write: <store>/fab/<board>/<name>")
    rl.add_argument("--version", default=None, help="what the release is called (default: the folder's name)")
    rl.add_argument("--dry-run", action="store_true", help="say whether a release would go through; write nothing")
    rl.add_argument("--offline", action="store_true", help="look no parts up; use what the parts cache holds")
    rl.add_argument("--events", action="store_true", help="print each step, then the result, one JSON per line")
    args = parser.parse_args(argv)
    if args.command == "parts":
        return _parts(args)
    if args.command in ("release", "route-net", "nudge", "keep"):
        if not args.project.is_dir():
            print(f"pino-kernel: no project folder at {args.project}", file=sys.stderr)
            return 2
        if args.command == "release":
            return _release(args)
        try:
            return _trial(args)
        except Exception as e:  # noqa: BLE001 - a fault is exit 2, in plain words on stderr
            print(f"pino-kernel: the trial failed: {type(e).__name__}: {e}", file=sys.stderr)
            return 2
    if args.command == "router":
        return _router(args.action, args.cache, args.events)
    if args.command == "route":
        if not args.project.is_dir():
            print(f"pino-kernel: no project folder at {args.project}", file=sys.stderr)
            return 2
        return _route(args)
    if args.command == "version":
        sys.stdout.write(json.dumps(_version(args.cache), ensure_ascii=False) + "\n")
        return 0
    if args.command == "serve":
        from .serve import main as serve_main

        return serve_main()
    if not args.project.is_dir():
        print(f"pino-kernel: no project folder at {args.project}", file=sys.stderr)
        return 2
    result = build(_folders_of(args), BuildOptions(timeout=args.timeout, render=args.render, kicad=not args.no_kicad,
                                                   parts_network=not args.offline), number=args.number)
    sys.stdout.write(result.to_json())
    sys.stdout.flush()
    return EXIT[result.verdict]


if __name__ == "__main__":
    # How `serve` has a job that did not leave end its steps before it is killed.
    children.end_on(children.END_STEPS_SIGNAL)
    # How the app ends any run: its steps lead groups of their own, which the signal does not reach. A command with
    # more to do about it (`serve`, and those that cancel) puts its own handler in this one's place.
    children.end_on(signal.SIGTERM)
    sys.exit(main())
