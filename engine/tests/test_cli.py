import json
import subprocess
import sys

from helpers import SMALL_BOARD_PY
from pino_kernel import __version__
from workspace import cache_dir, cli_folders, new_out, request


def build_args(project):
    number, out = new_out(project)
    return ["build", str(project), *cli_folders(project, out), "--number", str(number)]


def run_cli(*args, **kw):
    return subprocess.run([sys.executable, "-m", "pino_kernel.cli", *args], capture_output=True, text=True, **kw)


def test_build_prints_one_json_result(make_project, fixture_libs):
    p = run_cli(*build_args(make_project(SMALL_BOARD_PY)), "--no-kicad")
    r = json.loads(p.stdout)
    assert r["schema"] == "pino.build/2" and p.returncode == {"ok": 0, "errors": 1, "failed": 2}[r["verdict"]]
    assert len(p.stdout.strip().splitlines()) > 0 and p.stdout.count('"schema": "pino.build/2"') == 1


def test_failed_board_exits_2(make_project, fixture_libs):
    assert run_cli(*build_args(make_project("x = (\n")), "--no-kicad").returncode == 2


def test_build_options(make_project, fixture_libs):
    p = make_project(SMALL_BOARD_PY)
    run_cli(*build_args(p), "--no-kicad")
    again = json.loads(run_cli(*build_args(p), "--no-kicad", "--timeout", "20").stdout)
    assert again["number"] == 2 and again["headline"].startswith("On #2: ")


def test_build_without_its_folders_is_refused(make_project):
    p = run_cli("build", str(make_project(SMALL_BOARD_PY)))
    assert p.returncode == 2 and "--out" in p.stderr and "--store" in p.stderr and "--cache" in p.stderr


def test_serve_answers_in_order_and_survives_bad_lines(make_project, fixture_libs):
    good, bad = make_project(SMALL_BOARD_PY), make_project("x = (\n", name="bad")
    lines = [{"id": 1, "op": "ping"}, "not json", request(bad, "build", 2, options={"kicad": False}),
             request(good, "build", 3, options={"kicad": False}), {"id": 4, "op": "nope"}, {"id": 5, "op": "shutdown"}]
    p = run_cli("serve", input="\n".join(l if isinstance(l, str) else json.dumps(l) for l in lines) + "\n", timeout=60)
    out = [json.loads(l) for l in p.stdout.splitlines()]
    assert [o["id"] for o in out] == [1, None, 2, 3, 4, 5] and p.returncode == 0
    assert out[0]["pong"]["serve"] == 4 and out[0]["pong"]["kernel"] == __version__
    assert out[1]["ok"] is False and out[2]["result"]["verdict"] == "failed" and out[3]["result"]["verdict"] != "failed"
    assert out[4]["error"] == "unknown op 'nope'"


def test_serve_ends_at_end_of_input(fixture_libs):
    p = run_cli("serve", input=json.dumps({"id": "a", "op": "ping"}) + "\n", timeout=30)
    assert p.returncode == 0 and json.loads(p.stdout)["id"] == "a"


def test_serve_build_without_project(fixture_libs):
    p = run_cli("serve", input=json.dumps({"id": 7, "op": "build"}) + "\n", timeout=30)
    out = json.loads(p.stdout)
    assert out["ok"] is False and "project" in out["error"]


def test_version(fixture_libs):
    v = json.loads(run_cli("version", "--cache", str(cache_dir())).stdout)
    assert v["schema"] == "pino.build/2" and v["kernel"] == __version__ and v["libraries"]["KICAD10_SYMBOL_DIR"].endswith("symbols")
