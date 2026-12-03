"""An engine told to stop leaves no process behind. MOLDA ends an engine, to cancel a build, by closing its input,
signalling its process group 2 s later and killing it 2 s after that. Every step the engine runs leads a group of its
own, which neither reaches: the engine has to end them itself, or a kicad-cli goes on writing into the build's folder."""

import json
import os
import signal
import subprocess
import sys
import time

import pytest

from helpers import SMALL_BOARD_PY
from workspace import request

pytestmark = pytest.mark.skipif(not os.path.isdir("/proc/self"), reason="looks processes up in /proc")

GRACE = 2.0  # what MOLDA gives an engine between the signal and the kill (host/src/main/toolkits/engine.ts)


def alive(pid: int) -> bool:
    """Whether the process still runs: one that has ended and waits to be reaped does not."""
    try:
        with open(f"/proc/{pid}/stat", encoding="utf-8") as f:
            return f.read().rsplit(")", 1)[1].split()[0] != "Z"
    except (FileNotFoundError, ProcessLookupError):
        return False


def wait_for(what, timeout: float = 30.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if found := what():
            return found
        time.sleep(0.02)
    pytest.fail("it did not come in time")


def pid_in(path):
    def read():
        text = path.read_text() if path.exists() else ""
        return int(text) if text else None

    return wait_for(read)


@pytest.fixture
def left_behind():
    """The pids a test learns of, so that a failing one leaves nothing running."""
    pids: list[int] = []
    yield pids
    for pid in pids:
        if alive(pid):
            os.kill(pid, signal.SIGKILL)


@pytest.fixture
def engine():
    """engine() -> `serve` started now, with the environment as the test has set it."""
    started: list[subprocess.Popen] = []

    def start() -> subprocess.Popen:
        proc = subprocess.Popen([sys.executable, "-m", "pino_kernel.cli", "serve"], stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, text=True, start_new_session=True)
        started.append(proc)
        return proc

    yield start
    for proc in started:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
        proc.stdout.close()


def ask(proc, line: dict) -> None:
    proc.stdin.write(json.dumps(line) + "\n")
    proc.stdin.flush()


def stop_as_the_host_does(proc, *, close_first: bool = True) -> None:
    if close_first:
        proc.stdin.close()
        time.sleep(0.2)  # the host waits 2 s here; an engine on an ordered request does not leave in them
    os.killpg(proc.pid, signal.SIGTERM)
    proc.wait(timeout=GRACE)


@pytest.mark.parametrize("close_first", [True, False])
def test_a_build_stopped_during_a_kicad_step_leaves_no_process(
        make_project, fixture_libs, kicad_fake, engine, left_behind, tmp_path, monkeypatch, close_first):
    pidfile = tmp_path / "kicad.pid"
    monkeypatch.setenv("FAKE_KICAD_SLOW", "60")
    monkeypatch.setenv("FAKE_KICAD_PIDFILE", str(pidfile))
    proc = engine()
    line = request(make_project(SMALL_BOARD_PY), "build", 1, options={"kicad": True})
    ask(proc, line)
    pid = pid_in(pidfile)
    left_behind.append(pid)
    stop_as_the_host_does(proc, close_first=close_first)
    wait_for(lambda: not alive(pid), GRACE)
    # Nothing finished the build after the cut: a folder with no result.json is no build.
    assert not os.path.exists(os.path.join(line["out"], "result.json"))


def test_a_board_py_that_never_ends_is_ended_with_the_engine(
        make_project, fixture_libs, engine, left_behind, tmp_path):
    pidfile = tmp_path / "board.pid"
    # It sleeps, so the runner's limit on CPU time never ends it.
    board = f"import os, time\nopen({str(pidfile)!r}, 'w').write(str(os.getpid()))\ntime.sleep(60)\n"
    proc = engine()
    ask(proc, request(make_project(board), "build", 1, options={"kicad": False}))
    pid = pid_in(pidfile)
    left_behind.append(pid)
    stop_as_the_host_does(proc)
    wait_for(lambda: not alive(pid), GRACE)


def pid_running(pidfile, script: str):
    """The pid of the router step that runs `script`, once it is the one the fake last wrote."""
    def read():
        try:
            pid = int(pidfile.read_text())
            with open(f"/proc/{pid}/cmdline", encoding="utf-8") as f:
                return pid if script in f.read() else None
        except (OSError, ValueError):
            return None

    return wait_for(read)


@pytest.mark.parametrize("deaf", [False, True])
def test_a_route_stopped_during_a_router_step_leaves_no_process(
        routed_project, engine, left_behind, tmp_path, monkeypatch, deaf):
    pidfile = tmp_path / "router.pid"
    monkeypatch.setenv("FAKE_KRT_SLOW", "60")
    monkeypatch.setenv("FAKE_KRT_PIDFILE", str(pidfile))
    if deaf:  # a step that does not leave when asked: its job has to kill it before the job is killed itself
        monkeypatch.setenv("FAKE_KRT_DEAF", "1")
    proc = engine()
    ask(proc, request(routed_project, "route", 1))
    pid = pid_running(pidfile, "route.py")
    left_behind.append(pid)
    stop_as_the_host_does(proc, close_first=False)
    wait_for(lambda: not alive(pid), GRACE)


def test_a_cancelled_route_leaves_no_step_that_would_not_leave(
        routed_project, engine, left_behind, tmp_path, monkeypatch):
    pidfile = tmp_path / "router.pid"
    monkeypatch.setenv("FAKE_KRT_SLOW", "60")
    monkeypatch.setenv("FAKE_KRT_PIDFILE", str(pidfile))
    monkeypatch.setenv("FAKE_KRT_DEAF", "1")
    proc = engine()
    ask(proc, request(routed_project, "route", 1))
    pid = pid_running(pidfile, "route.py")
    left_behind.append(pid)
    ask(proc, {"id": 2, "op": "cancel", "job": 1})
    wait_for(lambda: not alive(pid), 10.0)
