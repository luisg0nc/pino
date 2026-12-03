"""What a release holds, for its manifest: the circuit, and fingerprints of it and of the files that make the board.

Numbering releases (what counts as a new one, and which part of a version it moves) is not the engine's: a release is
called what it is asked to be. The manifest carries what that needs. Net names are not part of the circuit: nets are
compared by their pins.
"""

from __future__ import annotations

import hashlib
import json
from typing import Mapping

from ..circuit import Circuit

FAB_SCHEMA = "pino.fab/2"


def circuit_summary(c: Circuit) -> dict:
    parts = {p.ref: [p.value, p.footprint, p.lcsc, p.dnp, p.hand_fit] for p in c.parts}
    nets = sorted(sorted(f"{p.ref}.{p.number}" for p in n.pins) for n in c.nets if n.pins)
    return {"parts": parts, "nets": nets}


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def circuit_fingerprint(summary: dict) -> str:
    return _sha(json.dumps(summary, sort_keys=True).encode("utf-8"))


def fab_fingerprint(files: Mapping[str, bytes]) -> str:
    """Of the files that make the board: Gerbers, drill files, BOM and CPL, by name and content."""
    return _sha("".join(f"{name}\0{_sha(files[name])}\n" for name in sorted(files)).encode("utf-8"))
