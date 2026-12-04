import fcntl
import json
import os
import threading
from pathlib import Path

import jsonschema
import pytest

from pino_kernel.build import BuildOptions
from pino_kernel.routing.state import route_running
from workspace import build, folders, held_route, route_project, routes_dir

KERNEL = Path(__file__).resolve().parents[1]
BUILD_SCHEMA = json.loads((KERNEL / "schema" / "build-result-1.schema.json").read_text())
KICAD_FAKE = BuildOptions(kicad=True)


def edit(project: Path, old: str, new: str) -> None:
    text = (project / "board.py").read_text(encoding="utf-8")
    assert old in text
    (project / "board.py").write_text(text.replace(old, new), encoding="utf-8")


def move_a_part(project: Path) -> None:
    with open(project / "board.py", "a", encoding="utf-8") as fh:
        fh.write("b.place(r1, at=(3, 3))\n")


def on_a_thread(fn):
    """`fn()` on a thread of its own: the thread, and the list its answer goes in."""
    answers = []
    thread = threading.Thread(target=lambda: answers.append(fn()), daemon=True)
    return thread, answers


def is_open_on(fd: int, path: Path) -> bool:
    """Whether the open file `fd` is the one at `path`: asked of the file itself, since only Linux names an fd's path."""
    try:
        return os.path.samestat(os.fstat(fd), os.stat(path))
    except FileNotFoundError:
        return False


@pytest.fixture
def a_question_held(routed_project, monkeypatch):
    """The first thread `of` names is held while it has `job.lock`, as it asks whether a route runs, until `answer`."""
    asking, answer, of = threading.Event(), threading.Event(), []
    real = fcntl.flock
    lock = routes_dir(routed_project) / "job.lock"

    def flock(fd, how):
        real(fd, how)
        if threading.current_thread() in of and how & fcntl.LOCK_EX and not asking.is_set() and is_open_on(fd, lock):
            asking.set()
            answer.wait(60)

    monkeypatch.setattr(fcntl, "flock", flock)
    yield of, asking, answer
    answer.set()


def test_asking_whether_a_route_runs_never_makes_a_starting_one_busy(routed_project, kicad_fake, a_question_held):
    """The question takes the route's lock for a moment, and a route that started in that moment answered `busy`."""
    of, asking, answer = a_question_held
    routes_dir(routed_project).mkdir(parents=True, exist_ok=True)
    (routes_dir(routed_project) / "job.lock").touch()
    asker, said = on_a_thread(lambda: route_running(folders(routed_project)))
    of.append(asker)
    asker.start()
    assert asking.wait(60)
    route, results = on_a_thread(lambda: route_project(routed_project))
    route.start()
    route.join(3)  # one that gives up does so at once; one that waits for the question is still here
    answer.set()
    route.join(120)
    asker.join(60)
    assert said == [False] and results[0].state == "done", results[0].headline


def test_two_questions_at_once_do_not_see_each_other_as_a_route(routed_project, a_question_held):
    of, asking, answer = a_question_held
    routes_dir(routed_project).mkdir(parents=True, exist_ok=True)
    (routes_dir(routed_project) / "job.lock").touch()
    first, said_first = on_a_thread(lambda: route_running(folders(routed_project)))
    second, said_second = on_a_thread(lambda: route_running(folders(routed_project)))
    of.append(first)
    first.start()
    assert asking.wait(60)
    second.start()
    second.join(1)
    answer.set()
    first.join(60)
    second.join(60)
    assert said_first == [False] and said_second == [False]


def test_no_route_yet(routed_project, kicad_fake):
    r = build(routed_project, KICAD_FAKE)
    assert r.routing["state"] == "none" and r.waiting == ["routing: not started"] and r.timings[-1].step == "routing"
    assert r.routing["route"] is None and len(r.routing["key"]) == 12


def test_current_route_sets_unrouted_and_headline(routed_project, kicad_fake):
    route = route_project(routed_project)
    r = build(routed_project, KICAD_FAKE)
    assert r.routing["state"] == "current" and r.routing["key"] == route.key and r.routing["route_key"] == route.key
    assert r.counts["unrouted"] == route.counts["unrouted"] and "routed r1" in r.headline
    assert r.routing["number"] == 1 and r.routing["complete"] is True and r.waiting == []
    assert r.routing["route"] == f"routes/{routed_project.name}/{route.key}" and r.routing["verdict"] == route.verdict


def test_value_change_keeps_copper_current(routed_project, kicad_fake):
    route_project(routed_project)
    edit(routed_project, '"10k"', '"4.7k"')
    r = build(routed_project, KICAD_FAKE)
    assert r.routing["state"] == "current"


def test_move_marks_copper_stale_and_never_reuses_it(routed_project, kicad_fake):
    first = build(routed_project, KICAD_FAKE)
    route_project(routed_project)
    move_a_part(routed_project)
    r = build(routed_project, KICAD_FAKE)
    assert r.routing["state"] == "stale" and r.routing["stale_because"] == ["parts moved"]
    assert r.counts["unrouted"] == first.counts["unrouted"] and "copper stale (parts moved)" in r.headline
    assert r.routing["route"].startswith("routes/") and r.waiting == ["routing: stale (parts moved)"]
    assert r.routing["route_key"] != r.routing["key"]


def test_save_during_route_marks_it_stale(routed_project, kicad_fake):
    with held_route(lambda events: route_project(routed_project, events=events)):
        move_a_part(routed_project)
        during = build(routed_project, KICAD_FAKE)
    after = build(routed_project, KICAD_FAKE)
    assert during.routing["state"] == "running" and during.waiting == ["routing: running"] and "; routing" in during.headline
    assert after.routing["state"] == "stale" and after.routing["stale_because"] == ["parts moved"]
    assert not list(routes_dir(routed_project).glob("*.tmp-*"))


def test_every_build_says_where_routing_stands_now(routed_project, kicad_fake):
    assert build(routed_project, KICAD_FAKE).routing["state"] == "none"
    route_project(routed_project)
    again = build(routed_project, KICAD_FAKE)
    assert again.routing["state"] == "current"


def test_headline_stays_within_160(routed_project, kicad_fake):
    route_project(routed_project)
    edit(routed_project, 'b.nc(u2.IO2)', 'b.nc(u2.IO2)\nb.place(r1, at=(3, 3))\nb.net_class("power", ["VBUS"], width=0.6)\nb.zone("GND", layer="B.Cu")')
    r = build(routed_project, KICAD_FAKE)
    assert r.routing["state"] == "stale" and len(r.routing["stale_because"]) >= 3 and len(r.headline) <= 160


def test_failed_build_has_no_routing(make_project, fixture_libs):
    r = build(make_project("x = (\n"), BuildOptions(kicad=False))
    assert r.routing is None and "routing" not in [t.step for t in r.timings]


def test_result_with_routing_matches_schema(routed_project, kicad_fake):
    jsonschema.validate(json.loads(build(routed_project, KICAD_FAKE).to_json()), BUILD_SCHEMA)
    route_project(routed_project)
    jsonschema.validate(json.loads(build(routed_project, KICAD_FAKE).to_json()), BUILD_SCHEMA)
    move_a_part(routed_project)
    jsonschema.validate(json.loads(build(routed_project, KICAD_FAKE).to_json()), BUILD_SCHEMA)
