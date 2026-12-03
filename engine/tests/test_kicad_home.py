"""kicad-cli ignores a config home whose path has letters outside ASCII and uses the person's own. Such a home is
reached through an ASCII link of the user's own, and where none can be made, no kicad-cli runs."""

import json
import os
import tempfile
from pathlib import Path

import pytest

from helpers import SMALL_BOARD_PY
from pino_kernel import cli
from pino_kernel.kicad_cli import KicadCli, NoKicadHome
from test_kicad_cli import FAKE, make
from workspace import build, route_net, route_project

WORDS = "KiCad ignores a config home whose path has letters outside ASCII"


@pytest.fixture
def runtime(tmp_path, monkeypatch):
    folder = tmp_path / "run"
    folder.mkdir()
    monkeypatch.setenv("XDG_RUNTIME_DIR", str(folder))
    return folder


@pytest.fixture
def no_link(tmp_path, monkeypatch):
    """Nowhere to make the link: the runtime folder it is made in is not there."""
    monkeypatch.setenv("XDG_RUNTIME_DIR", str(tmp_path / "no-such-folder"))


def home_in(tmp_path, libs) -> KicadCli:
    return KicadCli(libs, tmp_path / "ação" / "kicad", ["unused"])


def test_the_link_is_in_the_runtime_folder(tmp_path, fixture_libs, runtime):
    seen = Path(home_in(tmp_path, fixture_libs).env()["KICAD_CONFIG_HOME"]).parent
    assert seen.parent == runtime and seen.name.startswith("pino-kicad-") and str(seen).isascii()
    assert seen.is_symlink() and seen.resolve() == (tmp_path / "ação" / "kicad").resolve()


def test_with_no_runtime_folder_the_name_in_the_temp_folder_is_the_users(tmp_path, fixture_libs, monkeypatch):
    temp = tmp_path / "temp"
    temp.mkdir()
    monkeypatch.delenv("XDG_RUNTIME_DIR", raising=False)
    monkeypatch.setattr(tempfile, "tempdir", str(temp))
    seen = Path(home_in(tmp_path, fixture_libs).env()["KICAD_CONFIG_HOME"]).parent
    assert seen.parent == temp and seen.name.startswith(f"pino-kicad-{os.getuid()}-")


def test_a_link_that_leads_elsewhere_is_made_again(tmp_path, fixture_libs, runtime):
    link = Path(home_in(tmp_path, fixture_libs).env()["KICAD_CONFIG_HOME"]).parent
    link.unlink()
    link.symlink_to(tmp_path / "elsewhere", target_is_directory=True)
    home_in(tmp_path, fixture_libs).env()
    assert link.resolve() == (tmp_path / "ação" / "kicad").resolve()


@pytest.mark.parametrize("why", ["not there", "not ascii", "taken", "another user's"])
def test_with_no_ascii_home_it_says_so(tmp_path, fixture_libs, monkeypatch, runtime, why):
    kicad = home_in(tmp_path, fixture_libs)
    if why == "not there":
        monkeypatch.setenv("XDG_RUNTIME_DIR", str(tmp_path / "no-such-folder"))
    elif why == "not ascii":
        (tmp_path / "corrida-é").mkdir()
        monkeypatch.setenv("XDG_RUNTIME_DIR", str(tmp_path / "corrida-é"))
    elif why == "taken":
        link = Path(kicad.env()["KICAD_CONFIG_HOME"]).parent
        link.unlink()
        link.write_text("not a link")
    else:
        kicad.env()
        mine = os.getuid()
        monkeypatch.setattr(os, "getuid", lambda: mine + 1)
    with pytest.raises(NoKicadHome, match=WORDS):
        kicad.env()


def test_a_step_with_no_home_fails_in_words_and_runs_nothing(tmp_path, fixture_libs, no_link):
    kicad = make(tmp_path / "ação", fixture_libs)
    run = kicad.erc(tmp_path / "board.kicad_sch", tmp_path / "erc.json")
    assert not run.ok and WORDS in run.output and '"argv"' not in run.output


def test_a_build_with_no_home_skips_kicad_with_an_error(tmp_path, make_project, fixture_libs, kicad_fake, no_link):
    from test_build import write_project

    r = build(write_project(tmp_path / "ação", SMALL_BOARD_PY), kicad_fake)
    said = [f for f in r.findings if f.code.startswith("kicad_cli")]
    assert [(f.code, f.severity) for f in said] == [("kicad_cli_failed", "error")] and WORDS in said[0].message
    assert r.verdict == "errors" and r.kicad_cli is None and not any(t.step == "drc" for t in r.timings)


def test_a_route_and_a_trial_with_no_home_say_why(tmp_path, monkeypatch, built_project, request):
    p = built_project(name="placa ação")
    monkeypatch.setenv("XDG_RUNTIME_DIR", str(tmp_path / "no-such-folder"))
    routed = route_project(p)
    assert routed.state == "failed" and [f.code for f in routed.findings] == ["kicad_cli_failed"]
    assert WORDS in routed.findings[0].message
    tried = route_net(p, "STATUS")
    assert not tried.ok and WORDS in json.dumps(tried.to_dict(), ensure_ascii=False)


def test_version_with_no_home_says_why(tmp_path, fixture_libs, kicad_fake, no_link, capsys):
    assert cli.main(["version", "--cache", str(tmp_path / "cache ação")]) == 0
    said = json.loads(capsys.readouterr().out)
    assert said["kicad_cli"] is None and WORDS in said["kicad_problem"]
