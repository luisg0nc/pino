"""Release: the gates, the fab folder, what the release is called, and every wrong moment to ask for one."""

import csv
import fcntl
import hashlib
import json
import shutil
import threading
import zipfile
from pathlib import Path

import jsonschema
import pytest

from helpers import SMALL_BOARD_PY
from pino_kernel.build import BuildOptions
from pino_kernel.release import job
from pino_kernel.release.job import ReleaseOptions
from test_cli import run_cli
from test_serve_jobs import serve
from workspace import (build, cli_folders, copy_board, fab_dir, folders, latest_out, newest_out, readiness,
                       release_project, request, route_project, routes_dir, store_dir)

SCHEMA = json.loads((Path(__file__).resolve().parents[1] / "schema" / "release-result-1.schema.json").read_text())
EXTENDED_WHY = "the only regulator in this footprint with stock"


def release_board(name: str = "small", **changes) -> str:
    """The small board as it would go to JLC: U1 extended with a reason, R1 and two caps basic, three parts soldered
    by hand and one left unfitted."""
    swaps = [
        ('Board("small",', f'Board({name!r},'),
        ('footprint="pino_test:USB_Edge")', 'footprint="pino_test:USB_Edge", hand_fit=True)'),
        ('"pino_test:C", "10uF")', '"pino_test:C", "10uF", lcsc="C900003")'),
        ('reg.path("U1", "pino_test:LDO3")', f'reg.path("U1", "pino_test:LDO3", lcsc="C900002", why={EXTENDED_WHY!r})'),
        ('"pino_test:C", "1uF")', '"pino_test:C", "1uF", lcsc="C900003")'),
        ('mcu.path("U2", "pino_test:IC6")', 'mcu.path("U2", "pino_test:IC6", hand_fit=True)'),
        ('"pino_test:C", "100nF")', '"pino_test:C", "100nF", hand_fit=True)'),
        ('"pino_test:R", "10k")', '"pino_test:R", "10k", lcsc="C900001")'),
        ('"pino_test:LED", "green")', '"pino_test:LED", "green", dnp=True)'),
    ]
    text = SMALL_BOARD_PY
    for old, new in swaps:
        assert old in text, old
        text = text.replace(old, new)
    for old, new in changes.get("swap", []):
        assert old in text, old
        text = text.replace(old, new)
    return text


def built_and_routed(project: Path, options) -> None:
    r = build(project, options)
    assert r.verdict == "ok", [f.to_json() for f in r.findings if f.severity == "error"]
    routed = route_project(project)
    assert routed.state == "done" and routed.complete, routed.headline


@pytest.fixture
def released_project(make_project, fixture_libs, fake_krt, kicad_fake, recorded_env):
    """A small board ready to release: built and routed with the fake kicad-cli and router."""
    project = make_project(release_board())
    built_and_routed(project, kicad_fake)
    return project


def edit(project: Path, old: str, new: str) -> None:
    board = project / "board.py"
    text = board.read_text()
    assert old in text, old
    board.write_text(text.replace(old, new))


def tree(folder: Path) -> dict:
    return {p.relative_to(folder).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(folder.rglob("*")) if p.is_file()}


def codes(result) -> list[str]:
    return [f.code for f in result.findings]


def nothing_half_done(project: Path) -> bool:
    work = store_dir(project) / "release" / project.name
    left = [p for p in work.glob("*") if p.name != "lock"] if work.is_dir() else []
    return not left and (not fab_dir(project).exists() or not list(fab_dir(project).glob("*.tmp-*")))


def nothing_released(project: Path) -> bool:
    return not (store_dir(project) / "fab").exists()


def test_release_writes_the_folder(released_project):
    steps = []
    r = release_project(released_project, events=steps.append)
    d = fab_dir(released_project) / "1.0.0"
    assert r.state == "released" and r.version == "1.0.0" and r.folder == "fab/project/1.0.0", r.headline
    assert {p.name for p in d.iterdir()} == {"README.md", "manifest.json", "small-v1.0.0-gerbers.zip",
                                             "small-v1.0.0-bom.csv", "small-v1.0.0-cpl.csv", "gerbers"}
    assert [t.step for t in r.timings] == ["gates", "parts", "gerbers", "bom", "cpl", "write"]
    assert [e["step"] for e in steps if e["event"] == "step"] == [t.step for t in r.timings]
    cpl = list(csv.DictReader((d / "small-v1.0.0-cpl.csv").open()))
    assert [row["Designator"] for row in cpl] == ["C1", "C2", "R1", "U1"]
    bom = list(csv.DictReader((d / "small-v1.0.0-bom.csv").open()))
    assert [(row["Designator"], row["JLCPCB Part #"]) for row in bom] == [
        ("C1,C2", "C900003"), ("R1", "C900001"), ("U1", "C900002")]
    assert r.counts == {"assembled": 4, "bom_lines": 3, "hand_fit": 3, "dnp": 1, "basic": 2, "preferred": 0,
                        "extended": 1, "easyeda": 0, "gerbers": 9, "drills": 2}
    assert r.headline == "Release v1.0.0 (#1, r1): JLC places 4 parts in 3 BOM lines, 3 by hand: fab/project/1.0.0/"
    zf = zipfile.ZipFile(d / "small-v1.0.0-gerbers.zip")
    assert sorted(zf.namelist()) == sorted(p.name for p in (d / "gerbers").iterdir())
    readme = (d / "README.md").read_text()
    assert "build #1 and route r1" in readme
    assert "U1 C900002" in readme and EXTENDED_WHY in readme and "—" not in readme
    assert "D1" in readme and "soldered by hand" in readme and "preview" in readme and "2026" not in readme
    manifest = json.loads((d / "manifest.json").read_text())
    assert manifest["schema"] == "pino.fab/2" and manifest["version"] == "1.0.0" and manifest["build"]["number"] == 1
    # what stage 7 needs to number releases by: the circuit, and the fingerprints of it and of the fab files
    assert manifest["circuit"]["parts"]["R1"][2] == "C900001"
    assert {len(manifest["circuit_fingerprint"]), len(manifest["fab_fingerprint"])} == {64}
    for f in manifest["files"]:
        data = (store_dir(released_project) / f["path"]).read_bytes()
        assert (len(data), hashlib.sha256(data).hexdigest()) == (f["bytes"], f["sha256"])
    assert {f["path"] for f in r.files} == {p.relative_to(store_dir(released_project)).as_posix()
                                           for p in d.rglob("*") if p.is_file()}
    jsonschema.validate(json.loads(r.to_json()), SCHEMA)
    assert nothing_half_done(released_project)


def export_folder(project, name: str = "fab-0123abcd", number: str = "1") -> Path:
    """The folder the app makes, empty, for one set of an export of a board."""
    made = store_dir(project) / "exports" / Path(project).name / number / name
    made.mkdir(parents=True)
    return made


def test_a_release_into_the_apps_export_folder_names_its_files_with_no_version(released_project):
    d = export_folder(released_project)
    r = job.release_project(folders(released_project), d, ReleaseOptions(version="7"))
    assert r.state == "released" and r.folder == "exports/project/1/fab-0123abcd", r.headline
    # The same names from build to build: the app writes them out again under them.
    assert {p.name for p in d.iterdir()} == {"README.md", "manifest.json", "small-gerbers.zip", "small-bom.csv",
                                             "small-cpl.csv", "gerbers"}
    readme = (d / "README.md").read_text()
    assert "`small-gerbers.zip`" in readme and "`small-bom.csv`" in readme and "small-v7-" not in readme
    # The release is still called what it was asked to be.
    assert r.version == "7" and r.headline.startswith("Release v7 (#1, r1)")
    assert json.loads((d / "manifest.json").read_text())["version"] == "7"
    assert {f["path"] for f in r.files} == {p.relative_to(store_dir(released_project)).as_posix()
                                           for p in d.rglob("*") if p.is_file()}
    jsonschema.validate(json.loads(r.to_json()), SCHEMA)
    assert nothing_released(released_project)
    assert [p.name for p in d.parent.iterdir()] == ["fab-0123abcd"]


def test_an_export_folder_with_something_in_it_is_never_written_into(released_project):
    d = export_folder(released_project)
    (d / "mine.txt").write_text("x")
    r = job.release_project(folders(released_project), d, ReleaseOptions(version="1"))
    assert r.state == "failed" and "never writes over a release" in r.headline
    assert tree(d) == {"mine.txt": hashlib.sha256(b"x").hexdigest()}


@pytest.mark.parametrize("which", ["exports", "exports/project", "exports/project/1", "exports/project/1/fab-x"])
def test_an_export_folder_behind_a_link_is_refused(released_project, tmp_path, which):
    elsewhere = tmp_path / "elsewhere"
    (elsewhere / "project" / "1" / "fab-x").mkdir(parents=True)
    inside = {"exports": elsewhere, "exports/project": elsewhere / "project",
              "exports/project/1": elsewhere / "project" / "1",
              "exports/project/1/fab-x": elsewhere / "project" / "1" / "fab-x"}[which]
    link = store_dir(released_project) / which
    link.parent.mkdir(parents=True, exist_ok=True)
    link.symlink_to(inside)
    before = tree(elsewhere)
    r = job.release_project(folders(released_project), store_dir(released_project) / "exports/project/1/fab-x",
                            ReleaseOptions(version="1"))
    assert r.state == "failed" and "link" in r.headline and tree(elsewhere) == before


@pytest.mark.parametrize("dest", ["exports/other/1/fab-x", "exports/project/x/fab-x", "exports/project/fab-x",
                                  "exports/project/1/fab-x/deeper", "elsewhere/project/1/fab-x"])
def test_no_other_folder_is_taken_for_an_export_folder(released_project, dest):
    with pytest.raises(ValueError, match="a release is written into"):
        job.release_project(folders(released_project), store_dir(released_project) / dest)


def test_rotation_checks_are_pinned_at_the_parts(released_project):
    r = release_project(released_project)
    checks = [f for f in r.findings if f.code == "rotation_unchecked"]
    assert [f.refs for f in checks] == [("C1",), ("C2",), ("R1",), ("U1",)]     # fixture footprints have no rule
    assert all(f.severity == "info" and f.at.space == "board" and f.source == "release" for f in checks)


def test_same_bytes_from_two_copies(released_project, tmp_path):
    other = copy_board(released_project, tmp_path / "again" / released_project.name)  # a project's copy keeps names
    release_project(released_project)
    release_project(other)
    assert tree(fab_dir(released_project) / "1.0.0") == tree(fab_dir(other) / "1.0.0")
    text = b"".join(p.read_bytes() for p in fab_dir(other).rglob("*") if p.is_file())
    assert str(tmp_path).encode() not in text


def test_a_release_is_called_what_its_folder_is_unless_a_version_is_given(released_project):
    r = release_project(released_project, name="7")
    assert (r.state, r.version, r.folder) == ("released", "7", "fab/project/7"), r.headline
    assert (fab_dir(released_project) / "7" / "small-v7-bom.csv").is_file()
    named = release_project(released_project, ReleaseOptions(version="2.1.0"), name="8")
    assert (named.version, named.folder) == ("2.1.0", "fab/project/8")
    assert (fab_dir(released_project) / "8" / "small-v2.1.0-gerbers.zip").is_file()
    assert json.loads((fab_dir(released_project) / "8" / "manifest.json").read_text())["version"] == "2.1.0"


@pytest.mark.parametrize("bad", ["", "a/b", "..", " 1", "x" * 41, "1\n2"])
def test_a_version_that_cannot_name_a_file_is_refused(released_project, bad):
    with pytest.raises(ValueError, match="a release's version"):
        release_project(released_project, ReleaseOptions(version=bad))
    assert nothing_released(released_project)


def test_a_release_of_a_newer_build_takes_that_builds_board(released_project, kicad_fake):
    release_project(released_project)
    edit(released_project, '"10k", lcsc="C900001"', '"4.7k", lcsc="C900001"')
    assert build(released_project, kicad_fake).routing["state"] == "current"    # values are not part of the copper
    r = release_project(released_project, name="2")
    assert r.state == "released" and r.build["number"] == 2, r.headline
    # the Gerbers come from the build released, not the older one the route was made on
    first = (fab_dir(released_project) / "1.0.0/gerbers/small-F_Cu.gtl").read_bytes()
    assert (fab_dir(released_project) / "2/gerbers/small-F_Cu.gtl").read_bytes() != first


@pytest.mark.parametrize("where", ["elsewhere/1", "store/1", "store/fab/1", "store/fab/other-board/1",
                                   "store/fab/project/deeper/1", "store/fab/project/..", "board/fab/1"])
def test_a_release_is_written_only_into_its_boards_fab_folder(released_project, tmp_path, where):
    from pino_kernel.release import job

    root, _, rest = where.partition("/")
    dest = {"elsewhere": tmp_path / "elsewhere", "store": store_dir(released_project),
            "board": released_project}[root] / rest
    before = tree(released_project)
    with pytest.raises(ValueError, match="a release is written into store/fab/project/<name>/"):
        job.release_project(folders(released_project), dest)
    assert nothing_released(released_project) and tree(released_project) == before


def test_a_release_outlives_its_builds_folder(released_project):
    """The host keeps only its newest build folders, so one may be deleted while its release runs."""
    out = latest_out(released_project)

    def drop(e):
        if e.get("step") == "parts":
            shutil.rmtree(out)

    r = release_project(released_project, events=drop)
    assert not out.exists() and r.state == "released", r.headline


def test_refused_without_a_build(make_project):
    project = make_project("x = 1\n")
    r = release_project(project)
    assert r.state == "refused" and codes(r) == ["release_no_build"] and nothing_released(project)
    assert r.headline.startswith("Release refused: build the board first")


def test_refused_without_a_route(make_project, fixture_libs, fake_krt, kicad_fake, recorded_env):
    project = make_project(release_board())
    build(project, kicad_fake)
    r = release_project(project)
    assert r.state == "refused" and codes(r)[0] == "release_not_routed" and nothing_released(project)
    assert r.headline == "Release refused: route the board first"
    jsonschema.validate(json.loads(r.to_json()), SCHEMA)


def test_refused_when_copper_is_stale(released_project, kicad_fake):
    edit(released_project, "b.nc(u2.IO2)\n", "b.nc(u2.IO2)\nb.place(r1, at=(9, -6))\n")
    build(released_project, kicad_fake)
    r = release_project(released_project)
    assert r.state == "refused" and codes(r)[0] == "release_stale" and "parts moved" in r.headline, r.headline
    assert r.headline.endswith("route again") and nothing_released(released_project)


def test_refused_when_board_py_changed_since_the_build(released_project):
    edit(released_project, '"10k", lcsc="C900001"', '"4.7k", lcsc="C900001"')
    r = release_project(released_project)
    assert r.state == "refused" and codes(r)[0] == "release_build_stale" and "build again" in r.headline
    assert nothing_released(released_project)


def test_refused_after_a_failed_build(released_project, kicad_fake):
    (released_project / "board.py").write_text("x = (\n")
    build(released_project, kicad_fake)
    # the failed build's own folder says it failed
    r = release_project(released_project, out=newest_out(released_project))
    assert r.state == "refused" and codes(r) == ["release_build_failed"] and "#2 failed" in r.findings[0].message
    # and the last good one no longer matches the board's files
    r = release_project(released_project)
    assert r.state == "refused" and codes(r)[0] == "release_build_stale" and nothing_released(released_project)


def test_a_new_file_the_board_reads_makes_the_build_stale(released_project):
    (released_project / "outline.json").write_text("{}")
    r = release_project(released_project)
    assert r.state == "refused" and codes(r)[0] == "release_build_stale"


@pytest.mark.parametrize("path", ["fab/helpers.py", "reference/pins.json", "parts/reference/pins.json"])
def test_a_file_in_any_folder_a_save_builds_makes_the_build_stale(released_project, path):
    """MOLDA builds on a save in these folders, and nothing of pino's is written there: a board may read from them."""
    (released_project / path).parent.mkdir(parents=True)
    (released_project / path).write_text("{}")
    r = release_project(released_project)
    assert r.state == "refused" and codes(r)[0] == "release_build_stale", r.headline


@pytest.mark.parametrize("path", [".kept/pins.json", "__pycache__/a.py", "node_modules/a/package.json"])
def test_a_file_no_save_builds_leaves_the_build_current(released_project, path):
    (released_project / path).parent.mkdir(parents=True)
    (released_project / path).write_text("{}")
    r = release_project(released_project)
    assert r.state == "released", r.headline


def test_refused_for_a_build_that_never_ran_kicad(released_project):
    build(released_project, BuildOptions(kicad=False))
    r = release_project(released_project)
    assert r.state == "refused" and "release_build_unchecked" in codes(r)


def test_refused_for_a_build_with_errors(released_project, kicad_fake):
    edit(released_project, "b.nc(u2.IO2)\n", "b.nc(u2.IO2)\nb.expect_apart(u2.IO1, r1[1])\n")
    build(released_project, kicad_fake)
    r = release_project(released_project)
    assert r.state == "refused" and "release_build_errors" in codes(r)


def test_refused_for_a_part_without_a_number_or_a_reason(released_project, kicad_fake):
    edit(released_project, f', why={EXTENDED_WHY!r}', "")
    edit(released_project, ', lcsc="C900001"', "")
    build(released_project, kicad_fake)
    r = release_project(released_project)
    errors = [f for f in r.findings if f.severity == "error"]
    assert r.state == "refused" and sorted(f.code for f in errors) == ["part_extended", "part_no_lcsc"]
    assert all(f.source == "release" and f.at.space == "board" and f.refs for f in errors)
    assert r.headline.startswith("Release refused: 2 errors (") and "R1 has no LCSC number" in r.headline
    assert nothing_released(released_project)


def test_stock_that_cannot_be_confirmed_is_said_not_hidden(released_project, monkeypatch):
    monkeypatch.delenv("PINO_PARTS_RECORDED")
    monkeypatch.setenv("PINO_PARTS_OFFLINE", "1")
    r = release_project(released_project)
    unknown = [f for f in r.findings if f.code == "part_stock_unknown"]
    assert r.state == "released" and len(unknown) == 3 and all(f.severity == "warning" for f in unknown)


def test_release_checks_stock_again(released_project, tmp_path, monkeypatch):
    from pino_kernel.parts.transport import recorded_name
    from conftest import RECORDED

    folder = tmp_path / "recorded"
    shutil.copytree(RECORDED, folder)
    path = folder / recorded_name("https://jlcsearch.tscircuit.com/api/search?q=C900001&limit=1")
    data = json.loads(path.read_text())
    data["body"]["components"][0]["stock"] = 0        # the build's cache still says 100000, and is fresh
    path.write_text(json.dumps(data))
    monkeypatch.setenv("PINO_PARTS_RECORDED", str(folder))
    r = release_project(released_project)
    assert r.state == "refused" and "part_no_stock" in codes(r), r.headline


def test_a_drc_error_on_the_release_board_refuses(released_project, tmp_path, monkeypatch):
    report = {"coordinate_units": "mm", "violations": [{"type": "clearance", "severity": "error",
              "description": "Clearance violation", "items": []}], "unconnected_items": [], "schematic_parity": []}
    (tmp_path / "bad.json").write_text(json.dumps(report))
    monkeypatch.setenv("FAKE_KICAD_DRC", str(tmp_path / "bad.json"))
    r = release_project(released_project)
    assert r.state == "refused" and "release_drc" in codes(r) and nothing_released(released_project)
    assert nothing_half_done(released_project)


def test_a_route_with_nets_left_refuses(released_project):
    route = next(routes_dir(released_project).glob("*/route.json"))
    data = json.loads(route.read_text())
    data["complete"] = False
    data["counts"]["unrouted"] = 1
    data["findings"] = [{"source": "route", "code": "net_unrouted", "severity": "error",
                         "message": "net STATUS: 1 connection left", "nets": ["STATUS"]}]
    route.write_text(json.dumps(data))
    r = release_project(released_project)
    assert r.state == "refused" and codes(r)[0] == "release_incomplete" and "STATUS" in r.headline


def test_a_running_route_refuses(released_project):
    with open(routes_dir(released_project) / "job.lock", "a+") as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        r = release_project(released_project)
    assert r.state == "refused" and "release_routing" in codes(r)


@pytest.mark.parametrize("outline,code", [("(8, 8)", "assembly_board_size"), ("(500, 480)", "assembly_board_size")])
def test_a_board_outside_the_assembly_sizes_is_refused(released_project, kicad_fake, monkeypatch, outline, code):
    from pino_kernel.release import job

    w, h = (float(v) for v in outline.strip("()").split(","))
    monkeypatch.setattr(job, "outline_size", lambda circuit: (w, h))
    r = release_project(released_project)
    assert r.state == "refused" and code in codes(r)


def test_parts_on_both_sides_need_standard_assembly(released_project, kicad_fake):
    edit(released_project, "b.nc(u2.IO2)\n", "b.nc(u2.IO2)\nb.place(r1, at=(9, -6), back=True)\n")
    built_and_routed(released_project, kicad_fake)
    r = release_project(released_project, name="2")
    two = next(f for f in r.findings if f.code == "assembly_two_sides")
    assert r.state == "released" and two.severity == "warning" and "70 x 70" in two.message
    assert "standard assembly" in (fab_dir(released_project) / "2/README.md").read_text()


def test_busy_when_a_release_runs(released_project):
    lock_file = store_dir(released_project) / "release" / "project" / "lock"
    lock_file.parent.mkdir(parents=True)
    with open(lock_file, "a+") as lock:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        r = release_project(released_project)
    assert r.state == "busy" and "already running" in r.headline and nothing_released(released_project)


def test_never_writes_over_a_folder(released_project):
    (fab_dir(released_project) / "1.0.0").mkdir(parents=True)
    (fab_dir(released_project) / "1.0.0/mine.txt").write_text("x")
    r = release_project(released_project)
    assert r.state == "failed" and "never writes over a release" in r.headline
    assert tree(fab_dir(released_project)) == {"1.0.0/mine.txt": hashlib.sha256(b"x").hexdigest()}
    assert nothing_half_done(released_project)


def test_the_same_folder_is_not_released_into_twice(released_project):
    release_project(released_project)
    first = tree(fab_dir(released_project))
    r = release_project(released_project)
    assert r.state == "failed" and "never writes over a release" in r.headline and r.folder is None
    assert tree(fab_dir(released_project)) == first


def test_an_empty_folder_from_another_hand_is_kept(released_project):
    (fab_dir(released_project) / "1.0.0").mkdir(parents=True)
    r = release_project(released_project)
    assert r.state == "failed" and list((fab_dir(released_project) / "1.0.0").iterdir()) == []


@pytest.mark.parametrize("which", ["fab", "fab/project"])
def test_a_fab_folder_that_is_a_link_is_refused(released_project, tmp_path, which):
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    link = store_dir(released_project) / which
    link.parent.mkdir(parents=True, exist_ok=True)
    link.symlink_to(elsewhere)
    r = release_project(released_project)
    assert r.state == "failed" and "link" in r.headline and list(elsewhere.iterdir()) == []


def test_cancel_cleans_up(released_project):
    cancel = threading.Event()

    def events(e):
        if e.get("step") == "gerbers":
            cancel.set()

    r = release_project(released_project, events=events, cancel=cancel)
    assert r.state == "cancelled" and nothing_released(released_project) and nothing_half_done(released_project)


def test_an_engine_fault_is_a_failed_release(released_project, monkeypatch):
    from pino_kernel.release import job

    def boom(*a, **kw):
        raise RuntimeError("boom")

    monkeypatch.setattr(job, "export", boom)
    r = release_project(released_project)
    assert r.state == "failed" and "internal_error" in codes(r) and nothing_released(released_project)
    assert nothing_half_done(released_project)


def test_leftovers_of_a_killed_release_are_cleared(released_project):
    (fab_dir(released_project) / "1.0.0.tmp-1").mkdir(parents=True)
    (fab_dir(released_project) / "keep.tmp").write_text("mine")
    (store_dir(released_project) / "release/project/work-1-1").mkdir(parents=True)
    r = release_project(released_project)
    assert r.state == "released" and (fab_dir(released_project) / "keep.tmp").read_text() == "mine"
    assert nothing_half_done(released_project)


def test_writes_only_under_store(released_project):
    out = latest_out(released_project)
    before, built = tree(released_project), tree(out)
    release_project(released_project)
    assert tree(released_project) == before and tree(out) == built


def test_release_in_a_path_with_spaces_and_accents(tmp_path, fixture_libs, fake_krt, kicad_fake, recorded_env):
    from test_build import write_project

    project = write_project(tmp_path / "my board ação", release_board("Placa ação #2"))
    built_and_routed(project, kicad_fake)
    r = release_project(project)
    assert r.state == "released", r.headline
    z = fab_dir(project) / "1.0.0/placa-acao-2-v1.0.0-gerbers.zip"
    assert z.is_file() and all("/" not in n and n.isascii() for n in zipfile.ZipFile(z).namelist())


def cli_release(project, *more):
    return run_cli("release", str(project), *cli_folders(project), *more)


def test_dry_run_and_release_status(released_project):
    ready = readiness(released_project)
    assert ready.ready and not ready.blockers and ready.build["number"] == 1 and ready.route["number"] == 1
    p = cli_release(released_project, "--dry-run")
    assert p.returncode == 0 and json.loads(p.stdout) == json.loads(json.dumps(ready.to_json()))
    out = serve([request(released_project, "release_status", 1), {"id": 2, "op": "shutdown"}])
    assert out[0]["ok"] and out[0]["status"] == ready.to_json()
    assert nothing_released(released_project)


def test_cli_events_then_result(released_project):
    dest = ["--dest", str(fab_dir(released_project) / "1")]
    p = cli_release(released_project, *dest, "--events")
    lines = [json.loads(line) for line in p.stdout.splitlines()]
    assert p.returncode == 0 and lines[0] == {"event": "step", "step": "gates"}
    assert lines[-1]["event"] == "done" and lines[-1]["result"]["state"] == "released"
    assert cli_release(released_project, *dest).returncode == 2            # the folder is taken: failed
    again = cli_release(released_project, "--dest", str(fab_dir(released_project) / "2"), "--version", "1.2.0")
    assert again.returncode == 0 and json.loads(again.stdout)["version"] == "1.2.0"


def test_cli_release_needs_a_folder_to_write(released_project):
    p = cli_release(released_project)
    assert p.returncode == 2 and "--dest" in p.stderr
    p = cli_release(released_project, "--dest", str(released_project / "fab"))
    assert p.returncode == 2 and "store/fab/project/<name>/" in p.stderr


def test_cli_refused_exits_1(make_project):
    project = make_project("x = 1\n")
    p = cli_release(project, "--dest", str(fab_dir(project) / "1"))
    assert p.returncode == 1 and json.loads(p.stdout)["state"] == "refused"


def test_serve_release_job(released_project):
    asked = request(released_project, "release", 5, dest=str(fab_dir(released_project) / "1"), options={"network": True})
    out = serve([asked, {"id": 6, "op": "shutdown"}], wait_for=5)
    mine = [o for o in out if o.get("id") == 5]
    assert mine[-1]["ok"] and mine[-1]["result"]["state"] == "released"
    assert [o["event"]["step"] for o in mine[:-1]][:2] == ["gates", "parts"]


@pytest.mark.parametrize("fields,want", [
    ({"options": {"bump": "patch"}}, "unknown option"),
    ({"options": {"version": 3}}, "a release's version"),
    ({"options": {"version": "a/b"}}, "a release's version"),
    ({"dest": None}, "needs dest"),
    ({"dest": "fab/1"}, "needs dest"),
])
def test_serve_release_bad_requests(released_project, fields, want):
    asked = request(released_project, "release", 1, dest=str(fab_dir(released_project) / "1")) | fields
    out = serve([asked, {"id": 2, "op": "shutdown"}])
    assert out[0]["ok"] is False and want in out[0]["error"], out
    assert nothing_released(released_project)


def test_serve_release_refuses_a_folder_outside_the_store(released_project, tmp_path):
    asked = request(released_project, "release", 1, dest=str(tmp_path / "anywhere"))
    out = serve([asked, {"id": 2, "op": "shutdown"}])
    assert out[0]["ok"] is False and "store/fab/project/<name>/" in out[0]["error"], out


def test_the_readme_asks_to_check_where_each_part_sits_too(released_project):
    release_project(released_project)
    text = (fab_dir(released_project) / "1.0.0/README.md").read_text()
    assert "on its pads" in text and "pin 1" in text
    assert "- U1 SOT23: pino has no rule for this footprint, so it keeps KiCad's angle" in text


def test_the_readme_says_how_far_a_rule_turned_a_part():
    from helpers import usb_circuit
    from pino_kernel.fab import jlc_standard_2layer
    from pino_kernel.release.jlc import CplRow
    from pino_kernel.release.readme import readme

    m = {"board": "usb", "version": "1.0.0", "slug": "usb", "kernel": "k", "build": {"number": 1},
         "route": {"number": 1, "key": "r"}, "kicad_cli": "10"}
    c = usb_circuit()
    c.part("U1").lcsc = "C1"
    rows = [CplRow("U1", "MCU", "SOT-23-5", 0, 0, 90, "top", "^SOT", None, True, False, 180.0)]
    text = readme(m, rows, c, {}, jlc_standard_2layer)
    assert "- U1 SOT-23-5: pino turned it 180 degrees by a rule not yet checked in JLC's preview" in text


def test_cancel_during_the_plot_is_cancelled_not_failed(released_project, monkeypatch):
    from pino_kernel.kicad_cli import CliRun, KicadCli

    cancel = threading.Event()

    def cancelled_gerbers(self, *a, **kw):
        cancel.set()                                  # Cancel pressed while kicad-cli plots: it is killed
        return CliRun("gerbers", [], 0.1, -15, "cancelled")

    monkeypatch.setattr(KicadCli, "gerbers", cancelled_gerbers)
    r = release_project(released_project, cancel=cancel)
    assert r.state == "cancelled" and not r.findings and nothing_released(released_project)
    assert nothing_half_done(released_project)


def test_unconfirmed_stock_is_named_in_the_readme_and_the_headline(released_project, monkeypatch):
    monkeypatch.delenv("PINO_PARTS_RECORDED")
    monkeypatch.setenv("PINO_PARTS_OFFLINE", "1")
    r = release_project(released_project)
    assert r.headline.endswith("fab/project/1.0.0/; stock of 3 parts not confirmed"), r.headline
    text = (fab_dir(released_project) / "1.0.0/README.md").read_text()
    assert "Stock pino could not confirm (check it before you order): C900003 (C1, C2), C900002 (U1), C900001 (R1)." \
        in text
