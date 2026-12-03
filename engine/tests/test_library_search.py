"""The library's search, description and preview over the fixture libraries: no KiCad is needed."""

import json
import re
from pathlib import Path

import pytest

from pino_kernel.libraries import Libraries, LibrariesNotFound, describe, preview, search
from pino_kernel.libops import serve_ops

LIBS = Path(__file__).resolve().parent / "fixtures" / "libs"


@pytest.fixture
def libs() -> Libraries:
    return Libraries(LIBS / "symbols", LIBS / "footprints", LIBS / "3dmodels")


def names(found) -> list[str]:
    return [e["name"] for e in found["entries"]]


def test_search_finds_a_footprint_and_a_symbol_by_name(libs):
    found = search(libs, "r_0603", 50)
    assert "pino_test:R_0603" in names(found)
    assert "pino_test:R_0603_oneline" in names(found)
    assert found["more"] == 0
    found = search(libs, "led", 50)
    kinds = {e["id"].split(":")[0] for e in found["entries"]}
    assert kinds == {"symbol", "footprint"}


def test_an_entry_has_an_id_a_one_line_summary_and_a_group(libs):
    [entry] = [e for e in search(libs, "R_0603", 50)["entries"] if e["name"] == "pino_test:R_0603"]
    assert entry["id"] == "footprint:pino_test:R_0603"
    assert entry["group"] == "Footprints"
    assert "\n" not in entry["line"] and entry["line"]
    [symbol] = [e for e in search(libs, "pino_test:R", 50)["entries"] if e["id"] == "symbol:pino_test:R"]
    assert symbol["group"] == "Symbols"


def test_a_search_by_group_narrows_to_that_kind(libs):
    footprints = search(libs, "footprints led", 50)["entries"]
    assert footprints and all(e["group"] == "Footprints" for e in footprints)
    symbols = search(libs, "symbols led", 50)["entries"]
    assert symbols and all(e["group"] == "Symbols" for e in symbols)


def test_every_word_must_match_and_case_does_not(libs):
    assert search(libs, "SOIC6", 50)["entries"]
    assert search(libs, "soic6 nothingelse", 50) == {"entries": [], "more": 0}


def test_an_exact_name_comes_before_a_longer_one(libs):
    found = search(libs, "r", 50)["entries"]
    ids = [e["id"] for e in found]
    assert ids.index("symbol:pino_test:R") < ids.index("symbol:pino_test:R_Derived")


def test_sub_units_of_a_symbol_are_no_entries(libs):
    assert not [e for e in search(libs, "ic6", 50)["entries"] if re.search(r"_\d+_\d+$", e["id"])]


def test_the_limit_cuts_and_the_rest_is_counted(libs):
    everything = search(libs, "", 500)
    total = len(everything["entries"])
    assert total > 5 and everything["more"] == 0
    cut = search(libs, "", 5)
    assert len(cut["entries"]) == 5 and cut["more"] == total - 5


def test_no_libraries_is_said_in_pinos_words(tmp_path):
    from pino_kernel import libraries

    with pytest.raises(LibrariesNotFound) as e:
        libraries.discover({"PINO_KICAD_SYMBOL_DIR": str(tmp_path / "none"), "HOME": "/nowhere"}, roots=())
    assert "PINO_KICAD_SYMBOL_DIR" in str(e.value)


def test_describe_a_footprint_says_what_it_is_and_how_to_name_it(libs):
    said = describe(libs, "footprint:pino_test:R_0603")
    assert "pino_test:R_0603" in said["words"]
    assert "2 pads" in said["words"]
    assert 'footprint="pino_test:R_0603"' in said["use"]


def test_describe_a_symbol_lists_its_pins(libs):
    said = describe(libs, "symbol:pino_test:R")
    assert "pino_test:R" in said["words"] and "Pins" in said["words"]
    assert 'symbol="pino_test:R"' in said["use"]


def test_describe_refuses_an_entry_that_is_not_there(libs):
    with pytest.raises(ValueError, match="no footprint"):
        describe(libs, "footprint:pino_test:NOPE")
    with pytest.raises(ValueError, match="no symbol"):
        describe(libs, "symbol:nolib:R")
    with pytest.raises(ValueError, match="not an entry"):
        describe(libs, "R_0603")


@pytest.mark.parametrize("entry", ["footprint:pino_test:R_0603", "footprint:pino_test:SOIC6", "footprint:pino_test:PIN_TH", "symbol:pino_test:R", "symbol:pino_test:IC6"])
def test_a_preview_is_a_small_self_contained_svg_inside_out(libs, tmp_path, entry):
    out = tmp_path / "out"
    out.mkdir()
    name = preview(libs, entry, out)
    assert name == "preview.svg"
    text = (out / name).read_text(encoding="utf-8")
    assert text.startswith("<svg xmlns=") and "</svg>" in text
    assert len(text.encode()) < 1024 * 1024
    assert not re.search(r"<script|href=|xlink|http://(?!www\.w3\.org)|https://|url\(", text)
    assert sorted(p.name for p in out.iterdir()) == ["preview.svg"]


def test_a_footprints_preview_draws_its_pads(libs, tmp_path):
    preview(libs, "footprint:pino_test:R_0603", tmp_path)
    assert (tmp_path / "preview.svg").read_text().count('data-pad="') == 2


def serve(libs, monkeypatch, req):
    from pino_kernel import libops

    monkeypatch.setattr(libops, "discover", lambda: libs)
    [(op, handler)] = [(o, h) for o, h in serve_ops(None).items() if o == req["op"]]
    return handler(req)


def test_the_serve_ops_answer_search_describe_and_preview(libs, monkeypatch, tmp_path):
    found = serve(libs, monkeypatch, {"id": 1, "op": "library_search", "query": "soic6", "limit": 10})
    assert found["ok"] and found["id"] == 1 and found["entries"] and found["more"] == 0
    said = serve(libs, monkeypatch, {"id": 2, "op": "library_describe", "entry": "footprint:pino_test:SOIC6"})
    assert said["ok"] and said["words"] and said["use"]
    made = serve(libs, monkeypatch, {"id": 3, "op": "library_preview", "entry": "footprint:pino_test:SOIC6", "out": str(tmp_path)})
    assert made == {"id": 3, "ok": True, "file": "preview.svg"}
    json.dumps(found)


def test_the_serve_ops_refuse_in_words(libs, monkeypatch, tmp_path):
    assert not serve(libs, monkeypatch, {"id": 1, "op": "library_search", "query": "x", "limit": 0})["ok"]
    assert "absolute" in serve(libs, monkeypatch, {"id": 2, "op": "library_preview", "entry": "footprint:pino_test:SOIC6", "out": "rel"})["error"]
    gone = serve(libs, monkeypatch, {"id": 3, "op": "library_describe", "entry": "footprint:pino_test:NOPE"})
    assert gone["ok"] is False and "no footprint" in gone["error"]


def test_serve_ops_say_when_the_libraries_are_not_found(monkeypatch):
    from pino_kernel import libops

    def none():
        raise LibrariesNotFound(["symbols"], ["/x"])

    monkeypatch.setattr(libops, "discover", none)
    reply = serve_ops(None)["library_search"]({"id": 1, "op": "library_search", "query": "", "limit": 5})
    assert reply["ok"] is False and "PINO_KICAD_SYMBOL_DIR" in reply["error"]
