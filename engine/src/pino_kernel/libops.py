"""Serve's library ops: `library_search`, `library_describe` and `library_preview`, over the KiCad libraries found.

They read the libraries and write only `preview.svg` in the folder `out` a preview names. No project is read.
"""

from __future__ import annotations

from pathlib import Path

from .libraries import LibrariesNotFound, MAX_LIMIT, describe, discover, preview, search


def _libraries():
    return discover()


def _answer(req: dict, work) -> dict:
    rid = req.get("id")
    try:
        return {"id": rid, "ok": True, **work(_libraries())}
    except LibrariesNotFound as e:
        return {"id": rid, "ok": False, "error": str(e)}
    except (ValueError, OSError) as e:
        return {"id": rid, "ok": False, "error": str(e)}


def _search(req: dict) -> dict:
    query, limit = req.get("query", ""), req.get("limit")
    if not isinstance(query, str):
        raise ValueError("library_search needs a query, a string")
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= MAX_LIMIT:
        return {"id": req.get("id"), "ok": False, "error": f"library_search needs a limit from 1 to {MAX_LIMIT}"}
    return _answer(req, lambda libs: search(libs, query, limit))


def _describe(req: dict) -> dict:
    return _answer(req, lambda libs: describe(libs, req.get("entry")))


def _preview(req: dict) -> dict:
    out = req.get("out")
    if not isinstance(out, str) or not Path(out).is_absolute() or not Path(out).is_dir():
        return {"id": req.get("id"), "ok": False, "error": "library_preview needs out, a folder's absolute path"}
    return _answer(req, lambda libs: {"file": preview(libs, req.get("entry"), out)})


def serve_ops(server) -> dict:
    return {"library_search": _search, "library_describe": _describe, "library_preview": _preview}
