"""What the tests that stop an engine read of a process, on Linux and on macOS alike: wrong either way, they would
pass with a process left behind."""

import os
import subprocess
import sys
import time

import pytest

import processes
from processes import alive, command_line

SLEEP = "import time; time.sleep(60)"


@pytest.fixture
def sleeper():
    proc = subprocess.Popen([sys.executable, "-c", SLEEP, "a mark of its own"])
    yield proc
    proc.kill()
    proc.wait()


def test_a_running_process_is_alive_and_says_its_command_line(sleeper):
    assert alive(sleeper.pid)
    assert "a mark of its own" in command_line(sleeper.pid)


def test_a_command_line_is_not_cut_to_a_width(tmp_path):
    long = "x" * 400 + "-the-end"
    proc = subprocess.Popen([sys.executable, "-c", SLEEP, long])
    try:
        assert command_line(proc.pid).endswith("-the-end")
    finally:
        proc.kill()
        proc.wait()


def test_one_that_ended_and_waits_to_be_reaped_is_not_alive(sleeper):
    sleeper.kill()  # and not reaped until the fixture does
    end = time.monotonic() + 10
    while alive(sleeper.pid):
        assert time.monotonic() < end, "it was never seen to end"
        time.sleep(0.02)
    os.kill(sleeper.pid, 0)  # it is still there to be signalled: a zombie, not one that is gone


def test_one_that_is_gone_is_not_alive_and_has_no_command_line():
    proc = subprocess.Popen([sys.executable, "-c", "pass"])
    proc.wait()
    assert not alive(proc.pid)
    assert command_line(proc.pid) == ""


def test_a_ps_that_fails_is_never_read_as_a_process_that_is_gone(tmp_path, monkeypatch, sleeper):
    ps = tmp_path / "ps"
    ps.write_text("#!/bin/sh\necho 'ps: no such option' >&2\nexit 1\n")
    ps.chmod(0o755)
    monkeypatch.setattr(processes, "PS", str(ps))
    with pytest.raises(RuntimeError, match="no such option"):
        alive(sleeper.pid)
