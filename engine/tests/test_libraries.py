import platform

import pytest

from pino_kernel import libraries
from pino_kernel.libraries import LibrariesNotFound, default_roots, discover

LINUX_ROOTS = (
    "/usr/share/kicad",
    "/usr/local/share/kicad",
    "/var/lib/flatpak/runtime/org.kicad.KiCad.Library/x86_64/stable/active/files",
    "~/.local/share/flatpak/runtime/org.kicad.KiCad.Library/x86_64/stable/active/files",
)


def test_linux_s_search_order_is_unchanged():
    assert default_roots("Linux") == LINUX_ROOTS


def test_this_machine_s_roots_are_its_system_s():
    assert libraries.DEFAULT_ROOTS == default_roots(platform.system())


def test_on_darwin_the_libraries_roots_include_kicad_app_s_shared_support():
    assert default_roots("Darwin") == LINUX_ROOTS + ("/Applications/KiCad/KiCad.app/Contents/SharedSupport",)


def test_on_darwin_the_libraries_are_found_in_kicad_app(tmp_path, monkeypatch):
    shared = tmp_path / "KiCad.app" / "Contents" / "SharedSupport"
    for folder in ("symbols", "footprints", "3dmodels"):
        (shared / folder).mkdir(parents=True)
    monkeypatch.setattr(libraries, "MAC_SHARED_SUPPORT", str(shared))
    libs = discover({}, roots=default_roots("Darwin")[len(LINUX_ROOTS):])
    assert (libs.symbols, libs.footprints, libs.models) == (shared / "symbols", shared / "footprints", shared / "3dmodels")


def test_pino_variables_win(tmp_path):
    for d in ("s", "f", "m"):
        (tmp_path / d).mkdir()
    env = {"PINO_KICAD_SYMBOL_DIR": str(tmp_path / "s"), "PINO_KICAD_FOOTPRINT_DIR": str(tmp_path / "f"),
           "PINO_KICAD_3DMODEL_DIR": str(tmp_path / "m"), "KICAD10_SYMBOL_DIR": "/nowhere"}
    libs = discover(env)
    assert libs.symbols == tmp_path / "s" and libs.path_vars()["KICAD10_3DMODEL_DIR"] == str(tmp_path / "m")


def test_nothing_found_lists_what_was_tried():
    with pytest.raises(LibrariesNotFound) as e:
        discover({"PINO_KICAD_SYMBOL_DIR": "/nowhere/s", "HOME": "/nowhere"}, roots=())
    assert "/nowhere/s" in e.value.tried


def test_missing_models_dir_is_allowed(tmp_path):
    (tmp_path / "s").mkdir(); (tmp_path / "f").mkdir()
    libs = discover({"PINO_KICAD_SYMBOL_DIR": str(tmp_path / "s"), "PINO_KICAD_FOOTPRINT_DIR": str(tmp_path / "f"),
                     "HOME": "/nowhere"}, roots=())
    assert libs.footprints == tmp_path / "f" and not libs.models.is_dir()


def test_a_wrong_pino_variable_is_not_replaced(tmp_path):
    (tmp_path / "s").mkdir(); (tmp_path / "f").mkdir()
    with pytest.raises(LibrariesNotFound) as e:
        discover({"PINO_KICAD_SYMBOL_DIR": "/nowhere/symbols", "KICAD10_SYMBOL_DIR": str(tmp_path / "s"),
                  "PINO_KICAD_FOOTPRINT_DIR": str(tmp_path / "f")})
    assert e.value.missing == ["symbols"] and e.value.tried[:2] == ["/nowhere/symbols", str(tmp_path / "f")]
