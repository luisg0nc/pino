"""The host's part, for the tests: the folders the engine is handed with a board.

Beside a board's folder, as MOLDA keeps them outside it:

    <board>-builds/<n>/   one folder for each build (a build's `out`), numbered as the host numbers them
    <board>-store/        the project's pino storage (`store`)

and one cache for the computer (`cache`), which conftest.py puts in the test's own temporary folder.

`build`, `route_project`, `route_net`, `nudge` and `keep` are the engine's, with those folders filled in: a route or a
trial works on the newest build that finished, which is what the host hands it.
"""

from __future__ import annotations

import json
import os
import shutil
import threading
from contextlib import contextmanager
from pathlib import Path

from pino_kernel import build as _build
from pino_kernel.folders import Folders, finished_build
from pino_kernel.release import job as _job_release
from pino_kernel.routing import job as _job
from pino_kernel.routing import state as _state
from pino_kernel.routing import trials as _trials

CACHE_ENV = "PINO_TEST_CACHE"


def cache_dir() -> Path:
    return Path(os.environ[CACHE_ENV])


def store_dir(project) -> Path:
    project = Path(project)
    return project.parent / f"{project.name}-store"


def builds_dir(project) -> Path:
    project = Path(project)
    return project.parent / f"{project.name}-builds"


def routes_dir(project) -> Path:
    return store_dir(project) / "routes" / Path(project).name


def _numbered(folder: Path) -> list[int]:
    return sorted(int(d.name) for d in folder.iterdir() if d.name.isdigit()) if folder.is_dir() else []


def new_out(project) -> tuple[int, Path]:
    """The next build's folder, made empty, with its number."""
    root = builds_dir(project)
    root.mkdir(parents=True, exist_ok=True)
    n = max(_numbered(root), default=0) + 1
    while True:
        try:
            (root / str(n)).mkdir()
            return n, root / str(n)
        except FileExistsError:
            n += 1


def latest_out(project) -> Path:
    """The newest build that finished with a board, as the host hands one over; a folder with no build in it when none
    did."""
    root = builds_dir(project)
    for n in reversed(_numbered(root)):
        if finished_build(root / str(n)) is not None:
            return root / str(n)
    return root / "none"


def newest_out(project) -> Path:
    """The newest build's folder, however that build ended."""
    root = builds_dir(project)
    numbers = _numbered(root)
    return root / (str(numbers[-1]) if numbers else "none")


def fab_dir(project) -> Path:
    return store_dir(project) / "fab" / Path(project).name


def out_of(project, result) -> Path:
    return builds_dir(project) / str(result.number)


def folders(project, out: Path | None = None) -> Folders:
    return Folders(Path(project), Path(out) if out else latest_out(project), store_dir(project), cache_dir())


def build(project, options: _build.BuildOptions = _build.BuildOptions()):
    number, out = new_out(project)
    return _build.build(folders(project, out), options, number=number)


def route_project(project, **kw):
    return _job.route_project(folders(project), **kw)


@contextmanager
def held_route(run, timeout: float = 120.0):
    """`run(events)`, a route, on a thread of its own, held at its first event until the block ends: it has its board's
    lock by then, and has not finished. Yields the list its result goes in. `timeout` only keeps a broken route from
    hanging the tests."""
    started, release = threading.Event(), threading.Event()
    results: list = []

    def events(event):
        if not started.is_set():
            started.set()
            release.wait(timeout)

    def route():
        try:
            results.append(run(events))
        finally:
            started.set()

    thread = threading.Thread(target=route, daemon=True)
    thread.start()
    try:
        assert started.wait(timeout), "the route said nothing"
        assert not results, f"the route ended before it said anything: {results[0].headline}"
        yield results
    finally:
        release.set()
        thread.join(timeout)
    assert not thread.is_alive() and results, "the route did not end"


def route_net(project, net, **kw):
    return _trials.route_net(folders(project), net, **kw)


def nudge(project, ref, **kw):
    return _trials.nudge(folders(project), ref, **kw)


def release_project(project, options: "_job_release.ReleaseOptions | None" = None, *, name: str = "1.0.0",
                    out: Path | None = None, **kw):
    """A release of the newest finished build (or the one in `out`) into `store/fab/<board>/<name>/`."""
    return _job_release.release_project(folders(project, out), fab_dir(project) / name,
                                        options or _job_release.ReleaseOptions(), **kw)


def readiness(project, *, out: Path | None = None, **kw):
    return _job_release.readiness(folders(project, out), **kw)


def keep(project, net):
    return _trials.keep(folders(project), net)


def routing_of(project) -> dict | None:
    return _state.build_routing(folders(project), latest_out(project))


def request(project, op: str, id, out: Path | None = None, **fields) -> dict:
    """One serve request on a board, with its four folders. A build gets a new `out`."""
    if out is None:
        number, out = new_out(project) if op == "build" else (None, latest_out(project))
        if number is not None:
            fields.setdefault("number", number)
    f = folders(project, out)
    return {"id": id, "op": op, "project": str(f.project), "out": str(f.out), "store": str(f.store),
            "cache": str(f.cache), **fields}


def cli_folders(project, out: Path | None = None) -> list[str]:
    f = folders(project, out)
    return ["--out", str(f.out), "--store", str(f.store), "--cache", str(f.cache)]


def copy_board(project, to) -> Path:
    """A copy of a board with its builds and its pino storage, as a copy of a whole project has them."""
    project, to = Path(project), Path(to)
    shutil.copytree(project, to)
    for kept, copy in ((builds_dir(project), builds_dir(to)), (store_dir(project), store_dir(to))):
        if kept.is_dir():
            shutil.copytree(kept, copy)
    routes = store_dir(to) / "routes" / project.name
    if routes.is_dir():
        routes.rename(routes_dir(to))
    return to


def stored_result(out: Path) -> dict:
    return json.loads((Path(out) / "result.json").read_text(encoding="utf-8"))
