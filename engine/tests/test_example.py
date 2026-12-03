"""The pino-board skill's worked example (../../skill/pino-board/example.py), which Claude may start a board from,
builds with KiCad's own libraries."""

import shutil
from pathlib import Path

import pytest

from pino_kernel.build import BuildOptions
from workspace import build

EXAMPLE = Path(__file__).resolve().parents[2] / "skill" / "pino-board" / "example.py"


@pytest.mark.kicad_libs
def test_the_skills_example_builds_with_nothing_wrong(tmp_path, real_libs):
    project = tmp_path / "board"
    project.mkdir()
    shutil.copy(EXAMPLE, project / "board.py")
    result = build(project, BuildOptions(kicad=False))
    assert result.verdict == "ok", result.headline
    assert (result.counts["errors"], result.counts["warnings"], result.counts["parts"]) == (0, 0, 3)
    assert [p.name for p in project.iterdir()] == ["board.py"]
