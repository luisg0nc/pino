"""KiCadRoutingTools (KRT), the router pino runs, managed by pino.

KRT is MIT licensed and is never part of pino: pino fetches it at one pinned commit into the cache folder it is
handed (`<cache>/krt/<commit12>/`), with its own Python 3.12 venv (numpy, scipy, shapely) and the prebuilt router
core from the matching release. The source, the packages' wheels (`krt-requirements.txt`) and the core are each
checked by a sha256 kept here. pino never builds the core from source. A folder that holds another KRT version is
refused, never run. `PINO_KRT_DIR` and `PINO_KRT_PYTHON` point at a checkout made by hand.

Each KRT script runs as `<python> <root>/<script> ...` in its own process group, with no display, and is killed
(group only) on timeout or cancel.
"""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
import platform
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Mapping, Sequence

from .. import children
from ..findings import Finding
from ..result import MAX_MESSAGE, cut

KRT_REPO = "https://github.com/drandyhaas/KiCadRoutingTools"
KRT_COMMIT = "bc48cce8ac603d5300b24eebddd993098a20d0e4"  # tag v0.17.7
KRT_TAG = "v0.17.7"
KRT_VERSION = "0.17.7"
KRT_DEPS = ("numpy==2.5.5", "scipy==1.18.1", "shapely==2.2.0")
KRT_REQUIREMENTS = Path(__file__).with_name("krt-requirements.txt")  # the same three, each with its wheels' sha256
KRT_PYTHON = "3.12"
# What a checkout of KRT_COMMIT holds, as tree_sha256 reads it. git names the commit by SHA-1 and what it fetched is
# run, so the files are checked again, by this.
KRT_SOURCE_SHA256 = "7a9335169609de358a5ae390d283e73c717a41e7b8b0a16d6994e66527d79316"
# The prebuilt router core of the v0.17.7 release, by machine, with its sha256.
KRT_CORE = {
    ("Linux", "x86_64"): ("grid_router-linux-x86_64.so",
                          "345201e34cb2d3df1e5d37af8cd0130507712d7e58f510c6bc6edabdf05ec7c0"),
    ("Darwin", "arm64"): ("grid_router-macos-arm64.so",
                          "9f516d3a5a9915f7571dfb8276ada9f714ad432da86ac006a4caae57c22f5633"),
}
ROUTER_ID = f"KiCadRoutingTools {KRT_VERSION} {KRT_COMMIT[:12]}"
FORBIDDEN_FLAGS = ("--visualize", "-V", "--auto", "--display-time")
SCRIPTS = ("route.py", "route_diff.py", "qfn_fanout.py", "route_planes.py", "route_disconnected_planes.py")
LOG_TAIL = 4000
INSTALL_HINT = "press Install the router in the Toolkits room"
OVERRIDE_HINT = "or set PINO_KRT_DIR and PINO_KRT_PYTHON to a checkout you made yourself"


class RouterMissing(Exception):
    def __init__(self, finding: Finding):
        self.finding = finding
        super().__init__(finding.message)


def _missing(message: str, code: str = "router_missing") -> RouterMissing:
    return RouterMissing(Finding("router", code, "error", message))


def _with_path(before: str, path: Path | str, after: str) -> str:
    """`before`, `path` and `after` as a finding's message. A path that would make it too long is cut from its start,
    so that what to do about it stays whole."""
    shown = str(path)
    room = MAX_MESSAGE - len(before) - len(after)
    if len(shown) > room:
        shown = "…" + shown[len(shown) - max(room - 1, 0):]
    return f"{before}{shown}{after}"


@dataclass(frozen=True)
class Krt:
    root: Path
    python: Path
    version: str
    commit: str | None
    flags: dict[str, frozenset[str]] = field(default_factory=dict, compare=False)

    def script(self, name: str) -> Path:
        return self.root / name


@dataclass
class KrtRun:
    step: str
    argv: list[str]
    seconds: float
    returncode: int
    summary: dict | None
    log: str

    def last_line(self) -> str:
        lines = [ln for ln in self.log.strip().splitlines() if ln.strip()]
        return lines[-1] if lines else ""


def install_dir(cache: Path) -> Path:
    return Path(cache) / "krt" / KRT_COMMIT[:12]


def _read_version(root: Path) -> str | None:
    try:
        return (root / "VERSION").read_text(encoding="utf-8").strip()
    except OSError:
        return None


def _version_refused(root: Path, found: str) -> RouterMissing:
    return _missing(_with_path("KiCadRoutingTools at ", root,
                               f" is version {cut(found, 20)}; pino runs only {KRT_VERSION}. "
                               f"{INSTALL_HINT[0].upper()}{INSTALL_HINT[1:]} to get the pinned one, {OVERRIDE_HINT}."),
                    "router_version")


def _clean_env(env: Mapping[str, str]) -> dict[str, str]:
    # PYTHONPATH is pino's own: the router's Python is another, with its own packages.
    out = {k: v for k, v in env.items() if k not in ("DISPLAY", "WAYLAND_DISPLAY", "PYTHONPATH")}
    out.update({"PYTHONHASHSEED": "0", "PYTHONDONTWRITEBYTECODE": "1", "SDL_VIDEODRIVER": "dummy",
                "MPLBACKEND": "Agg"})
    return out


_FLAG = re.compile(r"(?<![\w-])(--[a-zA-Z][a-zA-Z0-9-]*)")
_PROBED: dict[tuple[str, str, float], dict[str, frozenset[str]]] = {}


def _step_time(deadline: float | None) -> float:
    """What one look at the router has: a minute, and with a `deadline` (of time.monotonic) no more than is left."""
    return 60.0 if deadline is None else max(0.1, min(60.0, deadline - time.monotonic()))


def _probe_flags(root: Path, python: Path, env: Mapping[str, str],
                 deadline: float | None = None) -> dict[str, frozenset[str]]:
    """Each script's options, from its own --help."""
    out = {}
    for name in SCRIPTS:
        if not (root / name).is_file():
            continue
        try:
            p = children.run([str(python), str(root / name), "--help"], cwd=root, env=_clean_env(env),
                             timeout=_step_time(deadline))
            out[name] = frozenset(_FLAG.findall(p.stdout + p.stderr))
        except (OSError, subprocess.TimeoutExpired):
            out[name] = frozenset()
    return out


def _override(env: Mapping[str, str], deadline: float | None = None) -> Krt:
    root = Path(env["PINO_KRT_DIR"])
    if env.get("PINO_KRT_PYTHON"):
        python = Path(env["PINO_KRT_PYTHON"])
    elif (root / ".venv" / "bin" / "python").exists():
        python = root / ".venv" / "bin" / "python"
    else:
        python = Path(shutil.which(f"python{KRT_PYTHON}", path=env.get("PATH")) or sys.executable)
    found = _read_version(root)
    if found is None:
        raise _missing(_with_path("PINO_KRT_DIR is set to ", root,
                                  ", but no KiCadRoutingTools checkout is there (no VERSION file). "
                                  f"Fix PINO_KRT_DIR, or unset it and {INSTALL_HINT}."))
    if found != KRT_VERSION:
        raise _version_refused(root, found)
    try:
        mtime = max((root / s).stat().st_mtime for s in SCRIPTS if (root / s).exists())
    except ValueError:
        mtime = 0.0
    key = (str(root), str(python), mtime)
    if key not in _PROBED:
        _PROBED[key] = _probe_flags(root, python, env, deadline)
    return Krt(root, python, found, None, _PROBED[key])


def _from_cache(cache: Path) -> Krt:
    d = install_dir(cache)
    try:
        stamp = json.loads((d / "stamp.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise _missing(_with_path(f"KiCadRoutingTools {KRT_VERSION} is not installed (looked in ", d,
                                  f"). pino needs it to route: {INSTALL_HINT}, {OVERRIDE_HINT}.")) from None
    if stamp.get("commit") != KRT_COMMIT or stamp.get("version") != KRT_VERSION:
        raise _missing(_with_path("the router in ", d, f" was installed from another commit; {INSTALL_HINT} to replace it."))
    root = d / "src"
    found = _read_version(root)
    if found != KRT_VERSION:
        raise _version_refused(root, found or "unknown")
    flags = {k: frozenset(v) for k, v in stamp.get("flags", {}).items()}
    return Krt(root, d / "venv" / "bin" / "python", found, stamp["commit"], flags)


def locate(cache: Path, env: Mapping[str, str] = os.environ, *, deadline: float | None = None) -> Krt:
    if env.get("PINO_KRT_DIR"):
        return _override(env, deadline)
    return _from_cache(cache)


def check(krt: Krt, *, deadline: float | None = None) -> list[Finding]:
    problems = []
    found = _read_version(krt.root)
    if found != KRT_VERSION:
        problems.append(_version_refused(krt.root, found or "unknown").finding)
        return problems
    if krt.commit is not None and krt.commit != KRT_COMMIT:
        problems.append(Finding("router", "router_version", "error",
                                f"the router at {krt.root} is commit {krt.commit[:12]}; pino runs {KRT_COMMIT[:12]}."))
    code = ("import sys; sys.path.insert(0, sys.argv[1]); import startup_checks; startup_checks.run_all_checks()")
    try:
        p = children.run([str(krt.python), "-c", code, str(krt.root)], cwd=krt.root, env=_clean_env(os.environ),
                         timeout=_step_time(deadline))
        ok, tail = p.returncode == 0, (p.stdout + p.stderr).strip().splitlines()[-1:] or [""]
    except (OSError, subprocess.TimeoutExpired) as e:
        ok, tail = False, [str(e)]
    if not ok:
        problems.append(Finding("router", "router_missing", "error",
                                f"KiCadRoutingTools at {krt.root} does not start: {tail[0][:200]}. "
                                f"{INSTALL_HINT[0].upper()}{INSTALL_HINT[1:]} again."))
    return problems


def ensure(cache: Path, env: Mapping[str, str] = os.environ, *, allow_install: bool = True,
           on_line: Callable[[str], None] = lambda s: None, cancel: threading.Event | None = None) -> Krt:
    try:
        return locate(cache, env)
    except RouterMissing as e:
        if not allow_install or e.finding.code != "router_missing" or env.get("PINO_KRT_DIR"):
            raise
    return install(cache, env, on_line=on_line, cancel=cancel)


# --- install ------------------------------------------------------------------------------------------------


def _step(what: str, argv: Sequence[str], *, cwd: Path, env: Mapping[str, str], timeout: float,
          on_line: Callable[[str], None], cancel: threading.Event | None = None) -> None:
    """Run one install command; raise RouterMissing naming `what` when it fails."""
    tail: deque[str] = deque(maxlen=20)
    try:
        with children.started(list(argv), cwd=cwd, env=dict(env), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              stdin=subprocess.DEVNULL, text=True, errors="replace") as proc:
            _follow(proc, tail, timeout, on_line, cancel)
    except OSError as e:
        raise _missing(f"could not {what}: {e}. {_retry_hint()}") from None
    if cancel is not None and cancel.is_set():
        raise _missing(f"the router install was cancelled; {INSTALL_HINT} to finish it.")
    if proc.returncode != 0:
        last = tail[-1] if tail else f"exit code {proc.returncode}"
        raise _missing(f"could not {what}: {last[:200]}. {_retry_hint()}")


def _follow(proc: subprocess.Popen, tail: deque, timeout: float, on_line: Callable[[str], None],
            cancel: threading.Event | None) -> None:
    """Say what an install step says until it ends, which its timeout or a cancel brings about."""
    timer = threading.Timer(timeout, lambda: _kill_group(proc, signal.SIGKILL))
    timer.start()
    stopped = threading.Event()

    def watch() -> None:  # a cancel stops the install step's own group
        while not stopped.wait(0.2):
            if cancel is not None and cancel.is_set():
                _kill_group(proc, signal.SIGKILL)
                return

    threading.Thread(target=watch, daemon=True).start()
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.rstrip("\n")
            if line.strip():
                tail.append(line)
                on_line(line[:300])
        proc.wait()
    finally:
        timer.cancel()
        stopped.set()


def _retry_hint() -> str:
    return (f"pino needs network access once to install its router; {INSTALL_HINT} again when online, "
            f"{OVERRIDE_HINT}.")


def tree_sha256(root: Path) -> str:
    """The sha256 of a listing of the checkout's files, `<sha256 of the file>  <path>` a line, in the paths' byte
    order. `.git` is left out. A link is listed as one, by where it leads, and is not followed."""
    root = Path(root)
    entries = []
    for folder, folders, files in os.walk(root):
        if Path(folder) == root and ".git" in folders:
            folders.remove(".git")
        links = [name for name in folders if os.path.islink(os.path.join(folder, name))]
        for name in [*files, *links]:
            path = Path(folder) / name
            if path.is_symlink():
                digest = "link " + hashlib.sha256(os.fsencode(os.readlink(path))).hexdigest()
            else:
                digest = hashlib.sha256(path.read_bytes()).hexdigest()
            entries.append((os.fsencode(path.relative_to(root).as_posix()), digest))
    listing = b"".join(digest.encode() + b"  " + name + b"\n" for name, digest in sorted(entries))
    return hashlib.sha256(listing).hexdigest()


def _download_core(dest: Path, on_line: Callable[[str], None]) -> None:
    key = (platform.system(), platform.machine())
    if key not in KRT_CORE:
        raise _missing(f"KiCadRoutingTools {KRT_VERSION} has no prebuilt router core for this machine "
                       f"({key[0]} {key[1]}), and pino does not build it from source; {OVERRIDE_HINT}.")
    asset, sha = KRT_CORE[key]
    url = f"{KRT_REPO}/releases/download/{KRT_TAG}/{asset}"
    on_line(f"downloading {url}")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "pino-kernel"})
        with urllib.request.urlopen(req, timeout=120) as resp:
            data = resp.read()
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise _missing(f"could not download KiCadRoutingTools' router core from {url}: {e}. {_retry_hint()}") from None
    if hashlib.sha256(data).hexdigest() != sha:
        raise _missing(f"the router core downloaded from {url} does not match its pinned sha256, so it was not used. "
                       f"{INSTALL_HINT[0].upper()}{INSTALL_HINT[1:]} again later.")
    dest.write_bytes(data)


def install(cache: Path, env: Mapping[str, str] = os.environ, *, on_line: Callable[[str], None] = lambda s: None,
            timeout: float = 900.0, cancel: threading.Event | None = None) -> Krt:
    krt_dir = Path(cache).resolve() / "krt"
    krt_dir.mkdir(parents=True, exist_ok=True)
    name = KRT_COMMIT[:12]
    final = krt_dir / name
    deadline = time.monotonic() + timeout
    with open(krt_dir / f"{name}.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            kept = _from_cache(cache)  # another process finished it while we waited
            if not check(kept):  # one that does not start is replaced: the readiness check says to install it again
                return kept
        except RouterMissing:
            pass
        for stale in krt_dir.glob(f"{name}.tmp-*"):  # we hold the lock: these are cut-off installs
            shutil.rmtree(stale, ignore_errors=True)
        tmp = krt_dir / f"{name}.tmp-{os.getpid()}"
        tmp.mkdir()
        try:
            krt = _install_into(tmp, env, krt_dir, deadline, on_line, cancel)
            if final.exists():
                shutil.rmtree(final)
            tmp.rename(final)
        except BaseException:
            shutil.rmtree(tmp, ignore_errors=True)
            raise
        finally:
            shutil.rmtree(krt_dir / ".install-cache", ignore_errors=True)
    return Krt(final / "src", final / "venv" / "bin" / "python", krt.version, krt.commit, krt.flags)


def install_env(env: Mapping[str, str], krt_dir: Path) -> dict[str, str]:
    """The environment of the install's own commands. Everything they write stays under <cache>/krt: uv's and pip's
    caches, and a Python uv downloads. UV_OFFLINE goes: the host sets it for an engine that must not sync, and this
    is the one thing the engine does that is meant to fetch."""
    base = {k: v for k, v in env.items()
            if k not in ("DISPLAY", "WAYLAND_DISPLAY", "VIRTUAL_ENV", "PYTHONPATH", "UV_OFFLINE")}
    base.update({"GIT_TERMINAL_PROMPT": "0", "UV_CACHE_DIR": str(krt_dir / ".install-cache" / "uv"),
                 "PIP_CACHE_DIR": str(krt_dir / ".install-cache" / "pip"),
                 "UV_PYTHON_INSTALL_DIR": str(krt_dir / "python"), "PYTHONDONTWRITEBYTECODE": "1"})
    return base


def _install_into(tmp: Path, env: Mapping[str, str], krt_dir: Path, deadline: float,
                  on_line: Callable[[str], None], cancel: threading.Event | None = None) -> Krt:
    repo = env.get("PINO_KRT_REPO") or KRT_REPO
    base = install_env(env, krt_dir)

    def left() -> float:
        return max(1.0, deadline - time.monotonic())

    src = tmp / "src"
    git = shutil.which("git", path=env.get("PATH"))
    if git is None:
        raise _missing(f"could not fetch KiCadRoutingTools from {repo}: git is not installed. {_retry_hint()}")
    on_line(f"fetching KiCadRoutingTools {KRT_VERSION} (commit {KRT_COMMIT[:12]}) from {repo}")
    _step(f"fetch KiCadRoutingTools from {repo}", [git, "init", "-q", str(src)], cwd=tmp, env=base, timeout=left(),
          on_line=on_line, cancel=cancel)
    _step(f"fetch KiCadRoutingTools from {repo}", [git, "-C", str(src), "fetch", "-q", "--depth", "1", repo,
                                                     KRT_COMMIT], cwd=tmp, env=base, timeout=left(), on_line=on_line, cancel=cancel)
    _step(f"fetch KiCadRoutingTools from {repo}", [git, "-C", str(src), "-c", "advice.detachedHead=false",
                                                     "-c", "core.autocrlf=false", "checkout", "-q", "FETCH_HEAD"],
          cwd=tmp, env=base, timeout=left(), on_line=on_line, cancel=cancel)
    if tree_sha256(src) != KRT_SOURCE_SHA256:
        raise _missing(f"what was fetched from {repo} does not match its pinned sha256, so it was not used. "
                       f"{INSTALL_HINT[0].upper()}{INSTALL_HINT[1:]} again later.")
    found = _read_version(src)
    if found != KRT_VERSION:
        raise _version_refused(src, found or "unknown")
    venv = tmp / "venv"
    uv = shutil.which("uv", path=env.get("PATH"))
    py = venv / "bin" / "python"
    # Only wheels, so nothing is built and nothing more is fetched to build it, and only the files listed by their hash.
    wanted = ["--require-hashes", "--only-binary", ":all:", "-r", str(KRT_REQUIREMENTS)]
    on_line(f"making a Python {KRT_PYTHON} environment and installing {', '.join(KRT_DEPS)}")
    if uv:
        _step(f"make a Python {KRT_PYTHON} environment for KiCadRoutingTools",
              [uv, "venv", "-q", "--python", KRT_PYTHON, str(venv)], cwd=tmp, env=base, timeout=left(),
              on_line=on_line, cancel=cancel)
        _step("install numpy, scipy and shapely for KiCadRoutingTools",
              [uv, "pip", "install", "-q", "--python", str(py), *wanted], cwd=tmp, env=base, timeout=left(),
              on_line=on_line, cancel=cancel)
    else:
        python = shutil.which(f"python{KRT_PYTHON}", path=env.get("PATH"))
        if python is None:
            raise _missing(f"could not make a Python {KRT_PYTHON} environment for KiCadRoutingTools: neither uv nor "
                           f"python{KRT_PYTHON} is on PATH. Install one of them, then {INSTALL_HINT} again.")
        _step(f"make a Python {KRT_PYTHON} environment for KiCadRoutingTools", [python, "-m", "venv", str(venv)],
              cwd=tmp, env=base, timeout=left(), on_line=on_line, cancel=cancel)
        _step("install numpy, scipy and shapely for KiCadRoutingTools",
              [str(py), "-m", "pip", "install", "-q", *wanted], cwd=tmp, env=base, timeout=left(),
              on_line=on_line, cancel=cancel)
    _download_core(src / "rust_router" / "grid_router.so", on_line)
    krt = Krt(src, py, found, KRT_COMMIT, {})
    problems = check(krt)
    if problems:
        raise RouterMissing(problems[0])
    flags = _probe_flags(src, py, env)
    stamp = {"commit": KRT_COMMIT, "version": KRT_VERSION, "deps": list(KRT_DEPS),
             "flags": {k: sorted(v) for k, v in sorted(flags.items())}}
    (tmp / "stamp.json").write_text(json.dumps(stamp, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    return Krt(src, py, found, KRT_COMMIT, flags)


# --- running one script -------------------------------------------------------------------------------------


def krt_env(kicad) -> dict[str, str]:
    """The environment of a KRT step: kicad-cli's (no display, isolated KiCad home, library variables) plus no
    windows, a fixed hash seed, and the kicad-cli folder first on PATH (KRT's plane repair calls kicad-cli)."""
    env = _clean_env(kicad.env())
    first = kicad.argv0[0] if kicad.argv0 else ""
    exe = shutil.which(first, path=env.get("PATH")) if first else None
    if exe and Path(exe).name.startswith("kicad-cli"):
        env["PATH"] = os.pathsep.join([str(Path(exe).parent), env.get("PATH", "")])
    return env


def _kill_group(proc: subprocess.Popen, sig: int) -> None:
    try:
        os.killpg(proc.pid, sig)  # only the group this call started
    except (ProcessLookupError, PermissionError):
        pass


def _stop(proc: subprocess.Popen) -> None:
    """SIGTERM to the child's group, SIGKILL after 5 s."""
    _kill_group(proc, signal.SIGTERM)
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        _kill_group(proc, signal.SIGKILL)
        proc.wait()
    _kill_group(proc, signal.SIGKILL)  # anything the step left behind in its group


def run(krt: Krt, step: str, script: str, args: Sequence[str], *, cwd: Path, env: Mapping[str, str], timeout: float,
        on_line: Callable[[str], None], cancel: threading.Event) -> KrtRun:
    bad = [a for a in args if a in FORBIDDEN_FLAGS]
    if bad:
        raise ValueError(f"pino never passes {bad[0]} to KiCadRoutingTools (it opens a window or asks questions)")
    argv = [str(krt.python), str(krt.script(script)), *map(str, args)]
    start = time.monotonic()
    log: deque[str] = deque()
    size = [0]
    summary: list[dict] = []

    def keep(line: str) -> None:
        log.append(line)
        size[0] += len(line) + 1
        while size[0] > LOG_TAIL * 2 and len(log) > 1:
            size[0] -= len(log.popleft()) + 1

    with children.started(argv, cwd=cwd, env=_clean_env(env), stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                          stdin=subprocess.DEVNULL, text=True, encoding="utf-8", errors="replace") as proc:

        def read() -> None:
            assert proc.stdout is not None
            for raw in proc.stdout:
                line = raw.rstrip("\n")
                keep(line)
                if line.startswith("JSON_SUMMARY: "):
                    try:
                        summary.append(json.loads(line[len("JSON_SUMMARY: "):]))
                    except ValueError:
                        pass
                try:
                    on_line(line)
                except Exception:  # noqa: BLE001 - a listener fault must not stop the router
                    pass

        reader = threading.Thread(target=read, daemon=True)
        reader.start()
        code: int | None = None
        note = ""
        while code is None:
            try:
                proc.wait(timeout=0.1)
                code = proc.returncode
            except subprocess.TimeoutExpired:
                if cancel.is_set():
                    _stop(proc)
                    code, note = -15, "cancelled"
                elif time.monotonic() - start > timeout:
                    _stop(proc)
                    code, note = -9, f"timed out after {timeout:g} s"
        reader.join(timeout=5)
        if note:
            keep(f"pino: {script} {note}")
    text = "\n".join(log)
    return KrtRun(step, argv, time.monotonic() - start, code, summary[-1] if summary else None, text[-LOG_TAIL:])
