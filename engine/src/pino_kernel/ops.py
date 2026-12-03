"""Serve ops beyond ping, build and shutdown, which the CLI's loop hands here."""

from __future__ import annotations

from pathlib import Path

from .diff import changes, details
from .result import cap_changes


def _board(folder: str) -> str | None:
    path = Path(folder) / "board.kicad_pcb"
    return path.read_text(encoding="utf-8") if path.is_file() else None


def _diff(req: dict) -> dict:
    rid = req.get("id")
    given = [req.get("from"), req.get("to")]
    if not all(isinstance(f, str) and Path(f).is_absolute() for f in given):
        return {"id": rid, "ok": False, "error": "diff needs two build folders, from and to, as absolute paths"}
    try:
        boards = [_board(f) for f in given]
        for which, board in zip(("the first build", "the second build"), boards):
            if board is None:
                return {"id": rid, "ok": False, "error": f"{which} has no board to compare"}
        found = cap_changes(changes(boards[0], boards[1]))
        data = details(boards[0], boards[1])
    except Exception as e:  # noqa: BLE001 - the loop must survive a board it cannot read
        return {"id": rid, "ok": False, "error": f"the builds could not be compared: {type(e).__name__}: {e}"}
    return {"id": rid, "ok": True, "changes": found, "data": data}


def extra_op(req: dict) -> dict | None:
    """The reply to an op this module answers, or None for any other op."""
    if req.get("op") == "diff":
        return _diff(req)
    return None
