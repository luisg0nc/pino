"""The folders a request on a board names. The engine reads the board's own folder and writes only into the others.

    project   the board's folder: board.py and what it reads
    out       one build's folder. A build writes all it makes straight into it; every later request on that build
              (routing, a trial, parts refresh, diff) only reads it
    store     the project's pino storage, which every board of a project may share:
                  kicad/            KiCad's config and cache home
                  routes/<board>/   the board's routes, their history and their lock
                  trials/<n>/       the finishing tools' trials
    cache     this computer's, and safe to delete: parts/ (what jlcsearch said), krt/ (the router) and kicad/
              (kicad-cli's home for `version`)

A board is told apart from the others in `store` by the name of its folder, which is its item's id.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Folders:
    project: Path
    out: Path
    store: Path
    cache: Path

    def __post_init__(self):
        for name in ("project", "out", "store", "cache"):
            object.__setattr__(self, name, Path(getattr(self, name)).resolve())

    @property
    def board(self) -> str:
        return self.project.name

    @property
    def kicad_home(self) -> Path:
        return self.store / "kicad"

    @property
    def routes(self) -> Path:
        return self.store / "routes" / self.board

    @property
    def trials(self) -> Path:
        return self.store / "trials"

    def in_store(self, path: Path) -> str:
        """A path under `store` as results name it."""
        return Path(path).relative_to(self.store).as_posix()


def folder_argv(folders: Folders) -> list[str]:
    """The folders as the CLI takes them: the board's folder first, then the three it writes or reads."""
    return [str(folders.project), "--out", str(folders.out), "--store", str(folders.store), "--cache",
            str(folders.cache)]


def finished_build(out: Path) -> dict | None:
    """The result of the build in `out`; None unless a build finished there with a board. result.json is written last
    and whole, and a failed build writes none, so a half-made folder is never taken for a build."""
    out = Path(out)
    try:
        result = json.loads((out / "result.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(result, dict) or result.get("verdict") not in ("ok", "errors"):
        return None
    return result if (out / "board.kicad_pcb").is_file() else None
