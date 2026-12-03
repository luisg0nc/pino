"""serve's release job and the release_status op."""

from __future__ import annotations

from pathlib import Path

from ..folders import Folders, folder_argv
from .job import check_dest, check_version

RELEASE_OPTIONS = {"version", "network"}


def release_argv(folders: Folders, dest: Path, raw) -> list[str]:
    raw = raw or {}
    if not isinstance(raw, dict):
        raise ValueError("options must be an object")
    extra = sorted(set(raw) - RELEASE_OPTIONS)
    if extra:
        raise ValueError(f"unknown option {extra[0]!r}")
    argv = ["release", *folder_argv(folders), "--dest", str(check_dest(folders, dest))]
    if raw.get("version") is not None:
        argv.append(f"--version={check_version(raw['version'])}")
    if raw.get("network") is False:
        argv.append("--offline")
    return argv


def serve_ops(server) -> dict:
    from ..serve import _folder, _folders

    def release(req: dict) -> None:
        folders = _folders(req, "release")
        server.start_job(req, release_argv(folders, _folder(req, "dest", "release"), req.get("options")))
        return None

    def release_status(req: dict) -> dict:
        from .job import readiness

        status = readiness(_folders(req, "release_status"))
        return {"id": req.get("id"), "ok": True, "status": status.to_json()}

    return {"release": release, "release_status": release_status}
