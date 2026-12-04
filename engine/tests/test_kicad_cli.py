import json
import os
import platform
import sys
from pathlib import Path

import pytest

from pino_kernel import kicad_cli
from pino_kernel.kicad_cli import KicadCli
from pino_kernel.libraries import discover

FAKE = Path(__file__).resolve().parent / "fake_kicad_cli.py"


def make(tmp_path, libs):
    return KicadCli(libs, tmp_path / "home", [sys.executable, str(FAKE)])


def first_json(run):
    return json.loads(run.output.splitlines()[0])


def test_environment_has_no_display_and_an_isolated_home(tmp_path, fixture_libs, monkeypatch):
    monkeypatch.setenv("DISPLAY", ":0"); monkeypatch.setenv("WAYLAND_DISPLAY", "wayland-0")
    run = make(tmp_path, fixture_libs).erc(tmp_path / "board.kicad_sch", tmp_path / "erc.json")
    seen = first_json(run)
    assert seen["env"]["DISPLAY"] is None and seen["env"]["WAYLAND_DISPLAY"] is None
    assert seen["env"]["KICAD_CONFIG_HOME"] == str(tmp_path / "home" / "config")
    assert f"KICAD10_SYMBOL_DIR={fixture_libs.symbols}" in seen["argv"]
    assert seen["argv"][:4] == ["sch", "erc", "--format", "json"] and "--severity-all" in seen["argv"]


def test_a_program_pino_starts_gets_no_pythonpath(tmp_path, fixture_libs, monkeypatch):
    """The host runs pino from its source through PYTHONPATH, which is pino's alone: KiCad's own Python must not see it."""
    monkeypatch.setenv("PYTHONPATH", str(tmp_path / "pino-src"))
    run = make(tmp_path, fixture_libs).erc(tmp_path / "board.kicad_sch", tmp_path / "erc.json")
    assert first_json(run)["env"]["PYTHONPATH"] is None
    assert os.environ["PYTHONPATH"] == str(tmp_path / "pino-src")  # pino's own is as it was


def test_stale_report_is_deleted_first(tmp_path, fixture_libs):
    out = tmp_path / "erc.json"; out.write_text("{}")
    make(tmp_path, fixture_libs).erc(tmp_path / "board.kicad_sch", out)
    assert not out.exists()


def test_glb_flags_match_the_spec(tmp_path, fixture_libs):
    argv = first_json(make(tmp_path, fixture_libs).glb(tmp_path / "b.kicad_pcb", tmp_path / "b.glb"))["argv"]
    for flag in ("--include-tracks", "--include-pads", "--include-zones", "--include-silkscreen", "--include-soldermask"):
        assert flag in argv
    # pino's origin, the outline's centre, so that the model stands in the board's own frame
    assert argv[argv.index("--user-origin") + 1] == "100x100mm"


def test_drc_flags(tmp_path, fixture_libs):
    run = make(tmp_path, fixture_libs).drc(tmp_path / "b.kicad_pcb", tmp_path / "d.json", refill=True, save=True, parity=True)
    argv = first_json(run)["argv"]
    assert {"--refill-zones", "--save-board", "--schematic-parity", "--severity-all"} <= set(argv)


def test_paths_with_spaces_stay_one_argument(tmp_path, fixture_libs):
    pcb = tmp_path / "my board ação" / "b.kicad_pcb"
    argv = first_json(make(tmp_path, fixture_libs).drc(pcb, tmp_path / "d.json"))["argv"]
    assert argv[-1] == str(pcb)


def test_timeout_kills_the_child_and_says_so(tmp_path, fixture_libs):
    run = make(tmp_path, fixture_libs).run("sleep", "sleep", timeout=1.0)
    assert run.returncode != 0 and "timed out after 1 s" in run.output and run.seconds < 5


def test_find_honours_pino_kicad_cli(tmp_path):
    assert KicadCli.find({"PINO_KICAD_CLI": f"{sys.executable} {FAKE}", "PATH": ""}) == [sys.executable, str(FAKE)]
    assert KicadCli.find({"PINO_KICAD_CLI": "/nowhere/kicad-cli", "PATH": ""}) is None


def program(folder: Path) -> str:
    folder.mkdir(parents=True)
    path = folder / "kicad-cli"
    path.write_text("#!/bin/sh\n")
    path.chmod(0o755)
    return str(path)


@pytest.fixture
def bundled(tmp_path, monkeypatch):
    """A stand-in for KiCad.app's own kicad-cli."""
    path = program(tmp_path / "KiCad.app" / "Contents" / "MacOS")
    monkeypatch.setattr(kicad_cli, "MAC_KICAD_CLI", path)
    return path


def test_the_bundle_s_kicad_cli_is_looked_for_where_kicad_10_puts_it():
    assert kicad_cli.MAC_KICAD_CLI == "/Applications/KiCad/KiCad.app/Contents/MacOS/kicad-cli"


def test_on_darwin_kicad_cli_is_found_in_kicad_app_when_not_on_path(bundled, monkeypatch):
    monkeypatch.setattr(platform, "system", lambda: "Darwin")
    assert KicadCli.find({"PATH": ""}) == [bundled]


def test_on_darwin_kicad_cli_on_path_wins(tmp_path, bundled, monkeypatch):
    monkeypatch.setattr(platform, "system", lambda: "Darwin")
    mine = program(tmp_path / "bin")
    assert KicadCli.find({"PATH": str(tmp_path / "bin")}) == [mine]


def test_on_darwin_a_wrong_pino_kicad_cli_is_not_replaced(bundled, monkeypatch):
    monkeypatch.setattr(platform, "system", lambda: "Darwin")
    assert KicadCli.find({"PINO_KICAD_CLI": "/nowhere/kicad-cli", "PATH": ""}) is None


def test_on_darwin_with_no_kicad_app_none_is_found(tmp_path, monkeypatch):
    monkeypatch.setattr(platform, "system", lambda: "Darwin")
    monkeypatch.setattr(kicad_cli, "MAC_KICAD_CLI", str(tmp_path / "no" / "kicad-cli"))
    assert KicadCli.find({"PATH": ""}) is None


def test_linux_looks_on_path_alone(bundled, monkeypatch):
    monkeypatch.setattr(platform, "system", lambda: "Linux")
    assert KicadCli.find({"PATH": ""}) is None


@pytest.mark.kicad_cli
def test_real_version_is_10(tmp_path):
    libs = discover(); cli = KicadCli(libs, tmp_path / "home", KicadCli.find())
    assert cli.version().startswith("10.")


def test_a_saving_drc_passes_paths_by_environment_only(tmp_path, fixture_libs):
    seen = first_json(make(tmp_path, fixture_libs).drc(tmp_path / "b.kicad_pcb", tmp_path / "d.json", refill=True, save=True))
    assert not any(a.startswith("KICAD10_") for a in seen["argv"])
    assert seen["env"]["KICAD10_FOOTPRINT_DIR"] == str(fixture_libs.footprints)
