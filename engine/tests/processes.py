"""What the tests read of a process, on Linux and on macOS, which has no /proc: `ps` for both."""

import subprocess

PS = "/bin/ps"


def _column(pid: int, column: str) -> str:
    """One column of `ps` for one process, never cut to a width; "" for a process that is not there."""
    said = subprocess.run([PS, "-ww", "-o", f"{column}=", "-p", str(pid)], capture_output=True, text=True,
                          errors="replace")
    # A pid that is not there is a quiet exit 1. Anything else `ps` fails at must not read as "gone".
    if said.returncode != 0 and (said.returncode != 1 or said.stderr.strip()):
        raise RuntimeError(f"ps failed for {pid} with {said.returncode}: {said.stderr.strip()}")
    return said.stdout.strip()


def alive(pid: int) -> bool:
    """Whether the process still runs: one that has ended and waits to be reaped does not."""
    state = _column(pid, "state")
    return bool(state) and not state.startswith("Z")


def command_line(pid: int) -> str:
    """A process's arguments joined by spaces, or "" when it is not there."""
    return _column(pid, "command")
