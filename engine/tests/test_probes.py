"""`version` and `router status` are what MOLDA's readiness check asks. One that takes too long is ended as any engine
is: its input closed, then SIGTERM to its group, which no step of its own is in, then SIGKILL. It leaves no process and
no temporary folder behind, and its own steps give up before the app does."""

import json
import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from pino_kernel import cli
from test_serve_stop import GRACE, alive, left_behind, pid_in  # noqa: F401 - left_behind is a fixture
from workspace import cache_dir

pytestmark = pytest.mark.skipif(not os.path.isdir("/proc/self"), reason="looks processes up in /proc")

HANG = """import os, time
with open(os.environ["HANG_PIDFILE"], "w") as f:
    f.write(str(os.getpid()))
time.sleep(60)
"""
INDEX_TS = Path(__file__).resolve().parents[2] / "main" / "index.ts"


@pytest.fixture
def hung_kicad(tmp_path, monkeypatch):
    """A kicad-cli that never answers; the file its pid is written to."""
    script = tmp_path / "hung_kicad_cli.py"
    script.write_text(HANG)
    monkeypatch.setenv("PINO_KICAD_CLI", f"{sys.executable} {script}")
    monkeypatch.setenv("HANG_PIDFILE", str(tmp_path / "kicad.pid"))
    return tmp_path / "kicad.pid"


def ended_by_sigterm(argv, pidfile: Path, left: list, tmp_path: Path) -> None:
    """Runs the command, signals its group once its step hangs, and holds it to leaving nothing."""
    temp = tmp_path / "temp"
    temp.mkdir()
    proc = subprocess.Popen([sys.executable, "-m", "pino_kernel.cli", *argv], stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, start_new_session=True,
                            env={**os.environ, "TMPDIR": str(temp)})
    try:
        step = pid_in(pidfile)
        left.append(step)
        os.killpg(proc.pid, signal.SIGTERM)  # the group this test started
        assert proc.wait(timeout=GRACE) == 128 + signal.SIGTERM
        end = time.monotonic() + GRACE
        while alive(step) and time.monotonic() < end:
            time.sleep(0.02)
        assert not alive(step), "the step outlived the command"
        assert list(temp.iterdir()) == [], "a temporary folder was left behind"
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()


def test_version_ended_by_sigterm_leaves_nothing(tmp_path, fixture_libs, hung_kicad, left_behind):
    ended_by_sigterm(["version", "--cache", str(cache_dir())], hung_kicad, left_behind, tmp_path)


def test_router_status_ended_by_sigterm_leaves_nothing(tmp_path, fake_krt, monkeypatch, left_behind):
    (fake_krt.root / "startup_checks.py").write_text(f"def run_all_checks():\n    exec({HANG!r})\n")
    monkeypatch.setenv("HANG_PIDFILE", str(tmp_path / "check.pid"))
    ended_by_sigterm(["router", "status", "--cache", str(cache_dir())], tmp_path / "check.pid", left_behind, tmp_path)


def test_version_keeps_kicads_home_under_the_cache(tmp_path, fixture_libs, kicad_fake, capsys):
    cache = tmp_path / "the-cache"
    assert cli.main(["version", "--cache", str(cache)]) == 0
    assert json.loads(capsys.readouterr().out)["kicad_cli"] == "10.0.6"
    assert (cache / "kicad" / "config").is_dir()


def test_the_probes_steps_give_up_before_the_app_does():
    probe_ms = int(re.search(r"const PROBE_MS = ([\d_]+)", INDEX_TS.read_text(encoding="utf-8")).group(1))
    assert cli.PROBE_TIMEOUT_S * 1000 < probe_ms


def test_version_gives_up_on_a_hung_kicad_cli(tmp_path, fixture_libs, hung_kicad, monkeypatch, capsys):
    monkeypatch.setattr(cli, "PROBE_TIMEOUT_S", 1.0)
    began = time.monotonic()
    assert cli.main(["version", "--cache", str(tmp_path / "c")]) == 0
    assert time.monotonic() - began < 5 and json.loads(capsys.readouterr().out)["kicad_cli"] is None


def test_router_status_gives_all_its_steps_one_time_together(tmp_path, fake_krt, monkeypatch, capsys):
    """Every script's --help and the startup check hang: one time for each would be six times as long."""
    from pino_kernel.routing.krt import SCRIPTS

    for name in SCRIPTS:
        (fake_krt.root / name).write_text("import time\ntime.sleep(60)\n")
    (fake_krt.root / "startup_checks.py").write_text("import time\ndef run_all_checks():\n    time.sleep(60)\n")
    monkeypatch.setattr(cli, "PROBE_TIMEOUT_S", 1.0)
    began = time.monotonic()
    assert cli.main(["router", "status", "--cache", str(tmp_path / "c")]) == 1
    assert time.monotonic() - began < 4
    assert "does not start" in json.loads(capsys.readouterr().out)["problems"][0]["message"]
