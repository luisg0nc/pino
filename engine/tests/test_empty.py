"""A board.py with no parts and no outline, such as a new board's, is no board yet: it is no failure."""

import json
from pathlib import Path

import jsonschema
import pytest

from pino_kernel.build import BuildOptions
from pino_kernel.folders import finished_build
from workspace import build, newest_out

SCHEMA_JSON = json.loads((Path(__file__).resolve().parents[1] / "schema" / "build-result-1.schema.json").read_text())
NO_KICAD = BuildOptions(kicad=False)
EMPTY = '# Nothing is built from it yet.\nfrom pino import Board\n\nb = Board("ctl", layers=2)\n'


def test_an_empty_board_builds_ok_with_nothing_in_it(make_project, fixture_libs):
    result = build(make_project(EMPTY), NO_KICAD)
    assert (result.verdict, result.empty) == ("ok", True)
    assert result.headline == "On #1: Nothing to show yet: board.py has no parts and no outline"
    assert (result.findings, result.artifacts, result.placement, result.routing) == ([], {}, None, None)
    assert set(result.counts.values()) == {0}


def test_its_result_matches_the_schema_and_is_stored_with_no_board_beside_it(make_project, fixture_libs):
    project = make_project(EMPTY)
    result = build(project, NO_KICAD)
    out = newest_out(project)
    stored = json.loads((out / "result.json").read_text())
    jsonschema.validate(json.loads(result.to_json()), SCHEMA_JSON)
    assert stored["empty"] is True and stored["sources"]
    assert [p.name for p in out.iterdir()] == ["result.json"]
    # No board to route, to try a move on or to release.
    assert finished_build(out) is None


@pytest.mark.parametrize("more", [
    'b.keepout(region=(0, 0, 1, 1))\n',
    'b.zone("GND")\n',
    'b.block("power", "Power").path("J1", "pino_test:CONN_VBUS", footprint="pino_test:USB_Edge")\n',
])
def test_a_board_that_says_something_and_has_no_outline_still_fails(make_project, fixture_libs, more):
    result = build(make_project(EMPTY + more), NO_KICAD)
    assert result.verdict == "failed"
    assert not result.empty


def test_a_board_py_with_no_board_still_fails(make_project, fixture_libs):
    result = build(make_project("# nothing\n"), NO_KICAD)
    assert result.verdict == "failed"
    assert "made no Board" in result.headline
