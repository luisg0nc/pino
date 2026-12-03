import json
from pathlib import Path

from helpers import small_board_py
from pino_kernel.build import BuildOptions
from pino_kernel.refs import net_rest
from workspace import build

# The toolkit's TypeScript says the same of these (main/refs.test.ts).
CASES = json.loads((Path(__file__).resolve().parents[2] / "test" / "fixtures" / "net-refs.json").read_text("utf-8"))


def test_white_space_slash_and_percent_are_percent_encoded_and_nothing_else_changes():
    assert [[name, net_rest(name)] for name, _ in CASES] == CASES


def test_two_nets_that_differ_by_a_space_and_an_underscore_are_two_refs():
    assert net_rest("SPI CLK") != net_rest("SPI_CLK")


def named(name: str) -> str:
    """The small board with its LED_A net under another name."""
    text = small_board_py()
    assert '"LED_A"' in text
    return text.replace('"LED_A"', f'"{name}"')


def too_long(result):
    return [f for f in result.findings if f.code == "net_ref_too_long"]


def test_a_net_whose_ref_is_too_long_is_a_warning_of_the_build(make_project, fixture_libs):
    # board.py's folder is the item's id, and `<item>/net:<name>` may hold 200 characters
    project = make_project(small_board_py())
    most = 200 - len(f"{project.name}/net:")
    (project / "board.py").write_text(named("N" * (most + 1)), encoding="utf-8")
    result = build(project, BuildOptions(kicad=False))
    found = too_long(result)
    assert [(f.source, f.severity, f.nets, f.at.space, f.at.file) for f in found] == [
        ("kernel", "warning", ("N" * (most + 1),), "source", "board.py")]
    assert "201 characters" in found[0].message and "200" in found[0].message and "N" * (most + 1) in found[0].message
    assert found[0].at.line
    assert result.verdict == "ok"


def test_a_net_whose_ref_just_fits_is_not_said(make_project, fixture_libs):
    project = make_project(small_board_py())
    (project / "board.py").write_text(named("N" * (200 - len(f"{project.name}/net:"))), encoding="utf-8")
    assert too_long(build(project, BuildOptions(kicad=False))) == []
