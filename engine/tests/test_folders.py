"""The engine writes only into the folders each request names: a build's `out`, the project's pino storage (`store`)
and the toolkit's cache on this computer (`cache`). The board's own folder is never written."""

import io
import json
from pathlib import Path

import pytest

from helpers import SMALL_BOARD_PY
from pino_kernel.build import BuildOptions
from pino_kernel.folders import Folders, finished_build
from pino_kernel.parts.cache import parts_root
from pino_kernel.routing.job import RouteOptions
from pino_kernel.routing.krt import RouterMissing, install_dir, locate
from pino_kernel.serve import main as serve
from test_serve_jobs import serve as serve_process
from workspace import (build, builds_dir, cache_dir, folders, held_route, latest_out, out_of, request, route_net,
                       route_project, routes_dir, routing_of, store_dir)

KICAD_FAKE = BuildOptions(kicad=True)


def snapshot(folder: Path) -> dict:
    if not folder.exists():
        return {}
    return {p.relative_to(folder).as_posix(): p.read_bytes() if p.is_file() else None for p in sorted(folder.rglob("*"))}


@pytest.fixture
def no_home(tmp_path, monkeypatch):
    """A home, with the places pino used to keep its cache, that must stay empty."""
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("XDG_CACHE_HOME", str(home / "xdg-cache"))
    monkeypatch.setenv("PINO_CACHE_DIR", str(home / "pino-cache"))
    return home


def test_a_build_and_a_route_leave_the_board_folder_and_home_alone(make_project, fixture_libs, fake_krt, kicad_fake,
                                                                    recorded_env, no_home):
    # a module of the board's own, which Python would leave bytecode beside; a number, so that a part is looked up
    board = "import extra\n" + SMALL_BOARD_PY.replace('"pino_test:R", "10k")', '"pino_test:R", "10k", lcsc="C25804")')
    project = make_project(board, extra={"extra.py": "X = 1\n"})
    before = snapshot(project)
    assert build(project, KICAD_FAKE).verdict != "failed"
    out = latest_out(project)
    built = snapshot(out)
    assert route_project(project).state == "done"
    assert route_net(project, "STATUS").ok
    assert snapshot(project) == before
    assert snapshot(out) == built  # a route and a trial read a build's folder and write nothing there
    assert list(no_home.rglob("*")) == []
    assert (store_dir(project) / "kicad" / "config").is_dir()
    assert {p.name for p in store_dir(project).iterdir()} == {"kicad", "routes", "trials"}
    assert (cache_dir() / "parts" / "stock" / "C25804.json").is_file()


def test_the_build_writes_its_files_straight_into_out(make_project, fixture_libs):
    project = make_project(SMALL_BOARD_PY)
    r = build(project, BuildOptions(kicad=False))
    out = out_of(project, r)
    assert {"circuit.json", "placement.json", "sheet.json", "board.kicad_pcb", "result.json"} <= \
        {p.name for p in out.iterdir()}
    assert r.artifacts["board"] == "board.kicad_pcb" and r.artifacts["sheet"] == "sheet.json"
    assert sorted(p.name for p in builds_dir(project).iterdir()) == [str(r.number)]
    assert not (project / ".pino").exists()


def test_a_failed_builds_folder_is_never_taken_for_a_build(make_project, fixture_libs, fake_krt):
    project = make_project("x = (\n")
    r = build(project, BuildOptions(kicad=False))
    assert r.verdict == "failed" and finished_build(out_of(project, r)) is None
    assert json.loads((out_of(project, r) / "result.json").read_text())["verdict"] == "failed"
    routed = route_project(project)
    assert routed.state == "failed" and "save board.py first" in routed.headline


def test_a_build_into_a_used_folder_does_not_keep_its_old_result(make_project, fixture_libs):
    from pino_kernel.build import build as engine_build

    project = make_project(SMALL_BOARD_PY)
    out = out_of(project, build(project, BuildOptions(kicad=False)))
    (project / "board.py").write_text("x = (\n", encoding="utf-8")
    assert engine_build(folders(project, out), BuildOptions(kicad=False)).verdict == "failed"
    assert (out / "board.kicad_pcb").is_file() and finished_build(out) is None


def test_two_boards_of_a_project_keep_their_own_routes(tmp_path, make_project, fixture_libs, fake_krt, kicad_fake):
    one = make_project(SMALL_BOARD_PY, name="one")
    two = make_project(SMALL_BOARD_PY + "b.place(r1, at=(3, 3))\n", name="two")
    store = tmp_path / "shared-store"

    def of(project):
        return Folders(project, latest_out(project), store, cache_dir())

    from pino_kernel.routing.job import route_project as engine_route
    from pino_kernel.routing.state import build_routing

    build(one, KICAD_FAKE)
    build(two, KICAD_FAKE)
    first = engine_route(of(one))
    assert first.state == "done" and first.number == 1
    assert build_routing(of(one), latest_out(one))["state"] == "current"
    other = build_routing(of(two), latest_out(two))
    assert other["state"] == "none" and other["route"] is None  # not `stale` against the other board's copper
    second = engine_route(of(two))
    assert second.state == "done" and second.number == 1
    assert build_routing(of(one), latest_out(one))["state"] == "current"
    assert {p.name for p in (store / "routes").iterdir()} == {"one", "two"}
    assert first.artifacts["board"] == f"routes/one/{first.key}/board.kicad_pcb"


def test_a_route_of_one_board_does_not_hold_the_other(make_project, fixture_libs, fake_krt, kicad_fake):
    one, two = make_project(SMALL_BOARD_PY, name="one"), make_project(SMALL_BOARD_PY, name="two")
    store = store_dir(one)
    build(one, KICAD_FAKE)
    build(two, KICAD_FAKE)
    from pino_kernel.routing.job import route_project as engine_route
    from pino_kernel.routing.state import build_routing, route_running

    first = Folders(one, latest_out(one), store, cache_dir())
    with held_route(lambda events: engine_route(first, events=events)) as results:
        assert route_running(first)
        second = Folders(two, latest_out(two), store, cache_dir())
        assert not route_running(second)
        assert build_routing(second, second.out)["state"] == "none"
        assert engine_route(second).state == "done"
        assert route_running(first)
    assert results[0].state == "done"


def test_a_route_outlives_its_builds_folder(make_project, fixture_libs, fake_krt, kicad_fake, monkeypatch):
    """The host keeps only its newest build folders, so one may be deleted while its route runs."""
    import shutil

    project = make_project(SMALL_BOARD_PY)
    build(project, KICAD_FAKE)
    out = latest_out(project)
    monkeypatch.setenv("FAKE_KRT_SLOW", "1")
    gone = []

    def drop(event):
        if event.get("event") == "step" and not gone:
            shutil.rmtree(out)
            gone.append(True)

    r = route_project(project, events=drop)
    assert gone and r.state == "done" and r.complete, r.headline
    assert (store_dir(project) / r.artifacts["filled"]).is_file()
    assert (routes_dir(project) / r.key / "filled" / "board.kicad_pro").is_file()


@pytest.mark.parametrize("tool", ["route_net", "nudge"])
def test_a_trial_outlives_its_builds_folder(make_project, fixture_libs, fake_krt, kicad_fake, monkeypatch, tool):
    import shutil

    from workspace import nudge

    monkeypatch.setenv("FAKE_KICAD_DRC", "auto")
    project = make_project(SMALL_BOARD_PY)
    build(project, KICAD_FAKE)
    out = latest_out(project)

    def drop(event):
        shutil.rmtree(out, ignore_errors=True)

    t = route_net(project, "STATUS", events=drop) if tool == "route_net" else \
        nudge(project, "R1", by=(0.0, 0.0), route=True, events=drop)
    assert not out.exists() and t.number == 1 and (store_dir(project) / t.artifacts["board"]).is_file(), t.headline


def test_the_parts_cache_and_the_router_are_under_the_cache_folder(tmp_path, monkeypatch):
    monkeypatch.setenv("PINO_CACHE_DIR", "/nowhere/else")
    monkeypatch.setenv("XDG_CACHE_HOME", "/nowhere/xdg")
    assert parts_root(tmp_path) == tmp_path / "parts"
    assert install_dir(tmp_path).parent == tmp_path / "krt"
    with pytest.raises(RouterMissing) as e:
        locate(tmp_path, {})
    said = e.value.finding.message
    # the message names where it looked; a long path is cut from its start, as under a Mac's temporary folder
    looked = said.split("(looked in ", 1)[1].split(")", 1)[0]
    assert str(install_dir(tmp_path)).endswith(looked.removeprefix("…")) and "/krt/" in looked
    assert "Install the router" in said


def replies(lines):
    out = io.StringIO()
    serve(io.StringIO("".join(json.dumps(line) + "\n" for line in lines)), out)
    return [json.loads(line) for line in out.getvalue().splitlines()]


@pytest.mark.parametrize("op", ["build", "route", "route_status", "route_net", "nudge", "keep", "release", "release_status"])
@pytest.mark.parametrize("name", ["project", "out", "store", "cache"])
def test_an_op_on_a_board_needs_all_four_folders(make_project, op, name):
    project = make_project(SMALL_BOARD_PY)
    whole = request(project, op, 1, net="STATUS", part="R1")
    for broken in ({k: v for k, v in whole.items() if k != name}, {**whole, name: "a/relative/folder"},
                   {**whole, name: 7}):
        [reply] = replies([broken])
        assert reply["ok"] is False and name in reply["error"], reply
    assert not Path("a").exists()


def test_the_parts_op_needs_a_cache():
    [reply] = replies([{"id": 1, "op": "parts", "action": "get", "lcsc": "C25804"}])
    assert reply["ok"] is False and "cache" in reply["error"]


def test_a_build_through_serve(make_project, fixture_libs):
    project = make_project(SMALL_BOARD_PY)
    asked = request(project, "build", 1, options={"kicad": False})
    out = serve_process([asked, {"id": 2, "op": "shutdown"}])
    assert out[0]["ok"] and out[0]["result"]["number"] == 1 and out[0]["result"]["headline"].startswith("On #1: ")
    assert (Path(asked["out"]) / "result.json").is_file() and not (project / ".pino").exists()
