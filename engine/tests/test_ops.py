"""The serve ops beyond ping, build and shutdown: diff between the boards of two build folders."""

import io
import json
import shutil

import pytest

from helpers import SMALL_BOARD_PY
from pino_kernel.build import BuildOptions
from pino_kernel.serve import main as serve
from pino_kernel.ops import extra_op
from workspace import build, out_of

NO_KICAD = BuildOptions(kicad=False)


@pytest.fixture
def two_builds(make_project, fixture_libs):
    """A board built, R1 moved, built again: (the first build's folder, the second's)."""
    project = make_project(SMALL_BOARD_PY + "b.place(r1, at=(4, 3))\n")
    a = build(project, NO_KICAD)
    (project / "board.py").write_text(SMALL_BOARD_PY + "b.place(r1, at=(6, 3))\n", encoding="utf-8")
    b = build(project, NO_KICAD)
    return str(out_of(project, a)), str(out_of(project, b))


def test_diff_between_two_build_folders(two_builds):
    a, b = two_builds
    out = extra_op({"id": 4, "op": "diff", "from": a, "to": b})
    assert out["id"] == 4 and out["ok"] is True
    assert any("R1" in line for line in out["changes"]["layout"])
    assert isinstance(out["changes"]["circuit"], list)
    assert "R1" in [one["ref"] for one in out["data"]["moved"]] and out["data"]["nets"] == []


@pytest.mark.parametrize("which,words", [("from", "the first build"), ("to", "the second build")])
def test_diff_of_a_folder_with_no_board_says_so(two_builds, which, words):
    a, b = two_builds
    shutil.rmtree(a if which == "from" else b)
    assert extra_op({"id": 5, "op": "diff", "from": a, "to": b}) == {
        "id": 5, "ok": False, "error": f"{words} has no board to compare"}


@pytest.mark.parametrize("bad", ["../../etc", "relative/folder", "", None, 7])
def test_diff_refuses_what_is_not_an_absolute_folder(two_builds, bad):
    _, b = two_builds
    out = extra_op({"id": 6, "op": "diff", "from": bad, "to": b})
    assert out["ok"] is False and out["error"] == "diff needs two build folders, from and to, as absolute paths"


def test_other_ops_are_not_extra():
    assert extra_op({"id": 1, "op": "ping"}) is None


def test_serve_answers_diff_in_order(two_builds):
    a, b = two_builds
    lines = [{"id": 1, "op": "diff", "from": a, "to": b}, {"id": 2, "op": "ping"}, {"id": 3, "op": "nope"}]
    out = io.StringIO()
    serve(io.StringIO("".join(json.dumps(line) + "\n" for line in lines)), out)
    replies = [json.loads(line) for line in out.getvalue().splitlines()]
    assert [r["id"] for r in replies] == [1, 2, 3]
    assert replies[0]["ok"] and "pong" in replies[1] and replies[2]["error"] == "unknown op 'nope'"


def test_pino_kernel_serve_answers_diff(two_builds):
    """The real serve process, which the app talks to, knows diff."""
    from test_serve_jobs import serve as serve_process

    a, b = two_builds
    out = serve_process([{"id": 1, "op": "diff", "from": a, "to": b}, {"id": 2, "op": "shutdown"}])
    assert out[0]["id"] == 1 and out[0]["ok"] and any("R1" in line for line in out[0]["changes"]["layout"]), out


