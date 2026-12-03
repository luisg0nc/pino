"""pino-kernel serve: JSON-line requests on stdin, one JSON object per line on stdout.

Ordered ops are answered in request order by one worker: ping, build, route_status, keep, nudge without
routing, unknown ops and bad lines, shutdown. Job ops (route, route_net, nudge with route, parts, release) start a child
`pino-kernel <op> ... --events` from that worker and stream: each progress event comes back as
{"id", "event": {...}}, and the end as {"id", "ok": true, "result": {...}}. cancel (or its older name route_cancel)
is answered at once, out of order. fab_profiles lists the fab's limits. shutdown and the end of input cancel running jobs, wait up to 10 s for them, and stop.
SIGTERM stops it at once: every process it started is ended, its jobs' with it, and it exits 143.
Every line is written whole, under one lock, and flushed.

An op on a board names its four folders, absolute paths (folders.py): project, out, store and cache. parts names the
cache, and out for a refresh; diff names two build folders, from and to.
"""

from __future__ import annotations

import importlib
import json
import os
import queue
import signal
import subprocess
import sys
import threading
import time
from collections import deque
from pathlib import Path
from typing import Callable

from . import __version__, children
from .build import BuildOptions, build
from .fab import PROFILES
from .folders import Folders, folder_argv
from .ops import extra_op
from .result import SCHEMA

SERVE_VERSION = 4
ROUTE_SCHEMA = "pino.route/2"
TRIAL_SCHEMA = "pino.trial/2"
PARTS_SCHEMA = "pino.parts/1"
RELEASE_SCHEMA = "pino.release/2"
CANCEL_OPS = ("route_cancel", "cancel")
STOP_WAIT = 10.0
KILL_AFTER = 5.0
# Of an engine told to go, which has 2 s: what its jobs have to leave by themselves, and then to end their steps.
LEAVE = 0.5
END_STEPS = 0.3
MAX_ERROR = 300


def _options(raw) -> BuildOptions:
    raw = raw or {}
    if not isinstance(raw, dict):
        raise ValueError("options must be an object")
    known = {"timeout", "render", "kicad", "parts_network"}
    extra = sorted(set(raw) - known)
    if extra:
        raise ValueError(f"unknown option {extra[0]!r}")
    return BuildOptions(timeout=float(raw.get("timeout", 30.0)), render=bool(raw.get("render", False)),
                        kicad=bool(raw.get("kicad", True)),
                        parts_network=bool(raw.get("parts_network", True)))


class Output:
    def __init__(self, stream):
        self.stream = stream
        self.lock = threading.Lock()

    def write(self, obj: dict) -> None:
        line = json.dumps(obj, ensure_ascii=False) + "\n"
        with self.lock:
            self.stream.write(line)
            self.stream.flush()


class JobRunner:
    """Child processes for job ops, each in its own process group, their lines relayed under the request id."""

    def __init__(self, out: Output):
        self.out = out
        self.jobs: dict = {}
        self.lock = threading.Lock()
        self.ending = False

    def start(self, id, argv: list[str]) -> None:
        err: deque[str] = deque(maxlen=20)
        with self.lock:
            if self.ending:
                return
            proc = subprocess.Popen([sys.executable, "-m", "pino_kernel.cli", *argv, "--events"],
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL,
                                    text=True, encoding="utf-8", errors="replace", start_new_session=True)
            t = threading.Thread(target=self._relay, args=(id, proc, err), daemon=True)
            self.jobs[id] = (proc, t)
        e = threading.Thread(target=self._stderr, args=(proc, err), daemon=True)
        e.start()
        t.start()

    @staticmethod
    def _stderr(proc, err) -> None:
        for line in proc.stderr:
            if line.strip():
                err.append(line.rstrip("\n"))

    def _relay(self, id, proc, err) -> None:
        done = False
        for line in proc.stdout:
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(ev, dict) and ev.get("event") == "done":
                self.out.write({"id": id, "ok": True, "result": ev.get("result")})
                done = True
            else:
                self.out.write({"id": id, "event": ev})
        proc.wait()
        if not done:
            last = err[-1] if err else f"exit code {proc.returncode}"
            op = proc.args[3] if len(proc.args) > 3 else "pino"
            self.out.write({"id": id, "ok": False, "error": f"{op} job stopped: {last}"[:MAX_ERROR]})
        with self.lock:
            self.jobs.pop(id, None)

    def running(self, id) -> bool:
        with self.lock:
            job = self.jobs.get(id)
        return job is not None and job[0].poll() is None

    def cancel(self, id) -> bool:
        with self.lock:
            job = self.jobs.get(id)
        if job is None or job[0].poll() is not None:
            return False
        proc = job[0]
        try:
            os.killpg(proc.pid, signal.SIGTERM)  # the job's own group only
        except ProcessLookupError:
            return False

        timer = threading.Timer(KILL_AFTER, self._kill, args=(proc,))
        timer.daemon = True
        timer.start()
        return True

    @staticmethod
    def _signal(proc, signum) -> None:
        if proc.poll() is None:
            try:
                os.killpg(proc.pid, signum)  # the job's own group only
            except ProcessLookupError:
                pass

    @staticmethod
    def _gone_within(procs, seconds: float) -> None:
        end = time.monotonic() + seconds
        while time.monotonic() < end and any(p.poll() is None for p in procs):
            time.sleep(0.02)

    def _kill(self, proc) -> None:
        """A job that did not leave: told to end its steps, each in a group a kill of the job's own does not reach,
        and then killed."""
        self._signal(proc, children.END_STEPS_SIGNAL)
        self._gone_within([proc], END_STEPS)
        self._signal(proc, signal.SIGKILL)

    def end_all(self) -> None:
        """For an engine told to go: no job and no job's step is left, within what it has."""
        with self.lock:
            self.ending = True
            procs = [proc for proc, _ in self.jobs.values()]
        for proc in procs:
            self._signal(proc, signal.SIGTERM)
        self._gone_within(procs, LEAVE)
        for proc in procs:
            self._signal(proc, children.END_STEPS_SIGNAL)
        self._gone_within(procs, END_STEPS)
        for proc in procs:
            self._signal(proc, signal.SIGKILL)

    def ids(self) -> list:
        with self.lock:
            return list(self.jobs)

    def wait_all(self, timeout: float) -> None:
        end = time.monotonic() + timeout
        for id in self.ids():
            with self.lock:
                job = self.jobs.get(id)
            if job is None:
                continue
            proc, t = job
            t.join(max(0.0, end - time.monotonic()))
            if proc.poll() is None:
                self._kill(proc)
                t.join(2.0)


def _folder(req: dict, name: str, op: str) -> Path:
    value = req.get(name)
    if not isinstance(value, str) or not value or not Path(value).is_absolute():
        raise ValueError(f"{op} needs {name}, a folder's absolute path")
    return Path(value)


def _folders(req: dict, op: str) -> Folders:
    folders = Folders(*(_folder(req, name, op) for name in ("project", "out", "store", "cache")))
    if not folders.project.is_dir():
        raise ValueError(f"no project folder at {folders.project}")
    return folders


ROUTE_OPTIONS = {"timeout", "step_timeout", "install", "cache"}  # cache: answer a route kept before


def route_argv(folders: Folders, raw) -> list[str]:
    raw = raw or {}
    if not isinstance(raw, dict):
        raise ValueError("options must be an object")
    extra = sorted(set(raw) - ROUTE_OPTIONS)
    if extra:
        raise ValueError(f"unknown option {extra[0]!r}")
    argv = ["route", *folder_argv(folders)]
    if raw.get("timeout") is not None:
        argv += ["--timeout", str(float(raw["timeout"]))]
    if raw.get("step_timeout") is not None:
        argv += ["--step-timeout", str(float(raw["step_timeout"]))]
    if raw.get("install") is False:
        argv.append("--no-install")
    if raw.get("cache") is False:
        argv.append("--no-cache")
    return argv


class Server:
    def __init__(self, out: Output):
        self.out = out
        self.jobs = JobRunner(out)
        # op -> handler(req) returning a reply dict, or None when a job was started
        self.ordered: dict[str, Callable[[dict], dict | None]] = {
            "ping": self.ping, "build": self.build, "route_status": self.route_status, "route": self.route,
            "fab_profiles": self.fab_profiles, "diff": extra_op}
        self.extend()

    def extend(self) -> None:
        """Hook for more ops: the finishing tools, parts and release."""
        for module in ("routing.trials", "parts.ops", "release.ops", "libops"):
            try:
                serve_ops = importlib.import_module(f"{__package__}.{module}").serve_ops
            except ImportError:
                continue
            self.ordered.update(serve_ops(self))

    def fab_profiles(self, req: dict) -> dict:
        return {"id": req.get("id"), "ok": True, "profiles": [p.to_json() for p in PROFILES.values()]}

    def ping(self, req: dict) -> dict:
        return {"id": req.get("id"), "ok": True,
                "pong": {"kernel": __version__, "schema": SCHEMA, "serve": SERVE_VERSION, "route_schema": ROUTE_SCHEMA,
                         "trial_schema": TRIAL_SCHEMA, "parts_schema": PARTS_SCHEMA, "release_schema": RELEASE_SCHEMA}}

    def build(self, req: dict) -> dict:
        rid = req.get("id")
        folders = _folders(req, "build")
        options = _options(req.get("options"))
        number = req.get("number")
        if number is not None and (not isinstance(number, int) or isinstance(number, bool) or number < 1):
            raise ValueError("number must be a build's number, 1 or more")
        try:
            result = build(folders, options, number=number)
        except Exception as e:  # noqa: BLE001 - the loop must survive an engine fault
            print(f"pino-kernel: build failed inside the engine: {e!r}", file=sys.stderr)
            return {"id": rid, "ok": False, "error": f"the engine failed: {type(e).__name__}: {e}"[:MAX_ERROR]}
        return {"id": rid, "ok": True, "result": result.to_dict()}

    def route_status(self, req: dict) -> dict:
        from .folders import finished_build
        from .routing.state import build_routing

        folders = _folders(req, "route_status")
        if finished_build(folders.out) is None:
            return {"id": req.get("id"), "ok": False, "error": "no build yet: save board.py first"}
        return {"id": req.get("id"), "ok": True, "status": build_routing(folders, folders.out)}

    def start_job(self, req: dict, argv: list[str]) -> None:
        rid = req.get("id")
        if self.jobs.running(rid):
            raise ValueError(f"a job with id {rid!r} is already running")
        self.jobs.start(rid, argv)

    def route(self, req: dict) -> None:
        folders = _folders(req, "route")
        self.start_job(req, route_argv(folders, req.get("options")))
        return None

    def answer(self, line: str) -> tuple[dict | None, bool]:
        """(the reply or None, whether to stop)."""
        try:
            req = json.loads(line)
        except json.JSONDecodeError as e:
            return {"id": None, "ok": False, "error": f"that line is not JSON: {e.msg}"}, False
        if not isinstance(req, dict):
            return {"id": None, "ok": False, "error": "a request is a JSON object with an op"}, False
        rid, op = req.get("id"), req.get("op")
        if op == "shutdown":
            return {"id": rid, "ok": True}, True
        handler = self.ordered.get(op)
        if handler is None:
            return {"id": rid, "ok": False, "error": f"unknown op {op!r}"}, False
        try:
            return handler(req), False
        except (TypeError, ValueError) as e:
            return {"id": rid, "ok": False, "error": str(e)[:MAX_ERROR]}, False
        except Exception as e:  # noqa: BLE001 - the loop must survive an engine fault
            print(f"pino-kernel: {op} failed inside the engine: {e!r}", file=sys.stderr)
            return {"id": rid, "ok": False, "error": f"the engine failed: {type(e).__name__}: {e}"[:MAX_ERROR]}, False

    def stop_jobs(self) -> None:
        for id in self.jobs.ids():
            self.jobs.cancel(id)
        self.jobs.wait_all(STOP_WAIT)


def main(stdin=None, stdout=None) -> int:
    from_process = stdin is None
    stdin = stdin or sys.stdin
    out = Output(stdout or sys.stdout)
    server = Server(out)
    # The app ends an engine by closing its input, then SIGTERM, then SIGKILL, and nothing but the engine can end what
    # it started. One run with streams of a caller's own is in that caller's process, whose signals are not its.
    if from_process and threading.current_thread() is threading.main_thread():
        children.end_on(signal.SIGTERM, then=server.jobs.end_all)
    work: queue.Queue = queue.Queue()

    def reader() -> None:
        for line in stdin:
            if not line.strip():
                continue
            try:
                req = json.loads(line)
            except json.JSONDecodeError:
                req = None
            if isinstance(req, dict) and req.get("op") in CANCEL_OPS:
                out.write({"id": req.get("id"), "ok": True, "cancelled": server.jobs.cancel(req.get("job"))})
                continue
            work.put(line)
        work.put(None)

    threading.Thread(target=reader, daemon=True).start()
    while True:
        line = work.get()
        if line is None:  # end of input
            server.stop_jobs()
            return 0
        reply, stop = server.answer(line)
        if stop:
            server.stop_jobs()
        if reply is not None:
            out.write(reply)
        if stop:
            return 0
