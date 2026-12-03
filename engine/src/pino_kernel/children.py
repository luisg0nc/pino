"""The processes this one has started and not yet seen end: kicad-cli, board.py's runner and the router's steps.

Each leads a process group of its own, so that it can be stopped alone. A signal to the engine's group therefore does
not reach it: an engine told to go has to end them itself, or one goes on writing into a build's folder or the project's
storage after the engine has gone. `end_on` does that, for the signal an engine is told to go by.
"""

from __future__ import annotations

import os
import signal
import subprocess
import threading
from contextlib import contextmanager
from typing import Callable, Iterator

END_STEPS_SIGNAL = signal.SIGUSR1  # a job's process that did not leave is told by this to end its children and go

_lock = threading.Lock()
_running: set[subprocess.Popen] = set()
_ending = threading.Event()
_never = threading.Event()


@contextmanager
def started(argv, **kwargs) -> Iterator[subprocess.Popen]:
    """`subprocess.Popen` in a group of its own, counted until the block ends, which is after it was waited for.

    Once this process is ending, no child is started, and no caller gets past a child's end: what comes after one that
    was cut off would take its half-made files for what it made."""
    with _lock:
        proc = None if _ending.is_set() else subprocess.Popen(argv, start_new_session=True, **kwargs)
        if proc is not None:
            _running.add(proc)
    if proc is None:
        _never.wait()
    try:
        yield proc
    finally:
        if _ending.is_set():
            _never.wait()
        with _lock:
            _running.discard(proc)


def run(argv, *, timeout: float, **kwargs) -> subprocess.CompletedProcess:
    """`subprocess.run` with its output captured as text, for a child that `end_all` ends too."""
    with started(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                 **kwargs) as proc:
        try:
            out, err = proc.communicate(timeout=timeout)
        except BaseException:
            try:
                os.killpg(proc.pid, signal.SIGKILL)  # only the group this call started
            except ProcessLookupError:
                pass
            proc.wait()
            raise
    return subprocess.CompletedProcess(argv, proc.returncode, out, err)


def end_all() -> None:
    """Kill the group of every child there is."""
    with _lock:
        _ending.set()
        for proc in _running:
            if proc.returncode is None:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)  # only a group `started` made
                except (ProcessLookupError, PermissionError):
                    pass


def end_on(signum: int, then: Callable[[], None] = lambda: None) -> None:
    """On `signum`, end every child, run `then` and exit. Only the main thread may call this.

    The handler does nothing but wake a thread made now: it runs between two lines of the main thread, which may hold
    any lock."""
    told = threading.Event()

    def end() -> None:
        told.wait()
        try:
            end_all()
            then()
        finally:
            os._exit(128 + signum)

    threading.Thread(target=end, daemon=True).start()
    signal.signal(signum, lambda s, f: told.set())
