"""The route job: the board of a build's folder through the router chain into `store/routes/<board>/<key>/`.

    router    the router found (or installed)
    plan      the route plan and its key
    chain     planes, fanout, pairs, signals, plane repair
    refill    the router's copper merged into pino's board, hashed UUIDs, zones refilled, DRC counts the nets
    hints     board.py's route hints on the chain's output, refilled again (only when there are hints)
    cleanup   stubs, duplicates and dead ends off the router's copper
    drc       the cleaned board refilled with DRC and schematic parity, with pino's own project files
    checks    DRC the routing added, nets left, copper checks, failed steps
    glb       the 3D model of the routed, filled board, exported as a build exports its own

When the newest kept route's board differs from this build's only by its reference labels, no router is looked
for or run:

    copper    that route's copper (tracks, arcs, vias) put on this build's board
    drc       the board refilled with DRC and schematic parity, as above
    checks    as above, with that route's steps
    glb       as above

The result says whose copper it kept (`reused`).

A route runs in `<key>.tmp-<pid>-<thread>/` and is renamed into place when it is done, so a half-written folder is
never read. One route runs per board (`job.lock` in its routes folder). The build's folder is only read, and all
that is wanted of it is read before anything else is done: the host keeps only its newest build folders, so this one
may be deleted while its route runs.
"""

from __future__ import annotations

import datetime
import fcntl
import json
import os
import shutil
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Mapping

from .. import __version__
from ..findings import Finding
from ..folders import Folders, finished_build
from ..kicad_cli import KicadCli, NoKicadHome
from ..libraries import LibrariesNotFound, discover
from ..normalize import normalize
from ..pcb.cleanup import cleanup
from ..pcb.copper import Copper, copper_json, copper_nodes, merge_copper, read_copper, rewrite_uuids
from ..result import Timing, sort_and_cap
from .chain import Events, StepRun, chain_steps, hint_steps, run_steps
from .checks import Share, complete_nets, copper_findings, router_drc, unrouted_findings, unrouted_nets
from .history import RouteHistory
from .key import RouteKey, labels_only, route_key
from .krt import KRT_COMMIT, KRT_VERSION, Krt, RouterMissing, ensure, krt_env
from .plan import RoutePlan, board_box, net_class_widths, plan_for_build
from .result import SCHEMA, RouteResult, empty_counts, route_headline
from .state import take_route_lock

KEEP_ROUTES = 10
LOG_PER_STEP = 200_000  # characters of each step's output kept in log.txt
PROJECT_FILES = ("board.kicad_pro", "board.kicad_dru", "board.kicad_sch", "sym-lib-table", "fp-lib-table")
ROUTER = {"name": "KiCadRoutingTools", "version": KRT_VERSION, "commit": KRT_COMMIT}
# A caller tells this warning apart by these words.
GLB_FAILED = "kicad-cli glb failed"


@dataclass
class RouteOptions:
    timeout: float = 900.0
    step_timeout: float = 300.0
    install: bool = True
    cache: bool = True
    keep_steps: bool = False


@dataclass
class RouteOutcome:
    board_text: str
    copper: Copper
    drc: dict
    share: Share
    steps: list[StepRun]
    findings: list[Finding]
    timings: list[Timing]
    stopped: str | None  # None | cancelled | timed_out | failed
    filled_text: str = ""
    problem: str | None = None
    unrouted: int = 0
    plan: RoutePlan | None = None


class _Clock:
    def __init__(self):
        self.times: list[Timing] = []

    def run(self, step, fn, *args, **kw):
        t = time.perf_counter()
        try:
            return fn(*args, **kw)
        finally:
            self.times.append(Timing(step, time.perf_counter() - t))


def _footprint_refs(pcb_text: str) -> dict[str, str]:
    from ..build import _footprint_refs as refs

    return refs(pcb_text)


def _drc_into(kicad: KicadCli, folder: Path, board_text: str, project_files: Mapping[str, Path], out: Path,
              *, parity: bool, cancel: threading.Event | None = None) -> tuple[dict | None, str, str | None]:
    """(report, the saved board text, problem): the board refilled and checked in `folder` with pino's files."""
    folder.mkdir(parents=True, exist_ok=True)
    for name, src in project_files.items():
        if Path(src).is_file():
            shutil.copy(src, folder / name)
    pcb = folder / "board.kicad_pcb"
    pcb.write_text(board_text, encoding="utf-8")
    run = kicad.drc(pcb, out, refill=True, save=True, parity=parity, cancel=cancel)
    for extra in folder.glob("*.kicad_prl"):
        extra.unlink()
    if run.returncode == -15:
        return None, board_text, "cancelled"
    if not run.ok or not out.is_file():
        return None, board_text, f"kicad-cli DRC failed: {run.last_line() or f'exit code {run.returncode}'}"
    try:
        report = json.loads(out.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return None, board_text, "kicad-cli DRC wrote a report pino cannot read"
    return report, pcb.read_text(encoding="utf-8"), None


def _checks(report: dict, baseline: dict | None, board_text: str, copper: Copper, pro_text: str, plan: RoutePlan,
            steps: list[StepRun]) -> list[Finding]:
    """DRC the routing added, the nets left, the copper checks and the router steps that failed."""
    out = router_drc(report, baseline or {}, _footprint_refs(board_text))
    out += unrouted_findings(report, copper)
    widths = net_class_widths(pro_text, sorted({p.net for p in copper.pads if p.net}))
    out += copper_findings(copper, plan, widths)
    for s in steps:
        if s.note.startswith(("failed", "no output")):
            out.append(Finding("router", "router_step_failed", "warning",
                               f"router step {s.step} ({s.script}) {s.note}"))
    return out


def reuse_copper(work: Path, board_text: str, pro_text: str, plan: RoutePlan, routed_text: str, *, kicad: KicadCli,
                 project_files: Mapping[str, Path], baseline: dict | None, steps: list[StepRun], share: Share,
                 events: Events, cancel: threading.Event) -> RouteOutcome:
    """A kept route's copper (from its board, `routed_text`) on a board that differs from its own only by the labels:
    no router, the zones refilled and DRC run with parity, then the route's own checks. `steps` and `share` are the
    kept route's, since its copper is what they made."""
    work = Path(work)
    work.mkdir(parents=True, exist_ok=True)
    clock = _Clock()
    findings: list[Finding] = list(plan.warnings)

    def outcome(stopped, problem=None, text=board_text, copper=None, drc=None, filled=""):
        # a fast route that stops made nothing, so it claims none of the kept route's steps
        return RouteOutcome(text, copper or read_copper(text), drc or {}, share, [] if stopped else list(steps),
                            findings, clock.times, stopped, filled, problem, 0, plan)

    events({"event": "step", "step": "copper", "index": 0, "of": 0})
    final = clock.run("copper", lambda: merge_copper(board_text, rewrite_uuids(copper_nodes(routed_text))))
    events({"event": "step", "step": "drc", "index": 0, "of": 0})
    report, filled, problem = clock.run("drc", _drc_into, kicad, work / "filled", final, project_files,
                                        work / "drc.json", parity=True, cancel=cancel)
    if cancel.is_set():
        return outcome("cancelled")
    if problem:
        findings.append(Finding("kicad", "kicad_cli_failed", "error", problem))
        return outcome("failed", problem, text=final)
    copper = read_copper(filled)
    findings.extend(clock.run("checks", _checks, report, baseline, final, copper, pro_text, plan, steps))
    o = outcome(None, text=final, copper=copper, drc=report, filled=filled)
    o.unrouted = sum(unrouted_nets(report, copper).values())
    return o


def _read_json(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _done(folder: Path) -> bool:
    """A kept route of this key that finished, which the cache answers."""
    try:
        return RouteResult.from_json((folder / "route.json").read_text(encoding="utf-8")).state == "done"
    except (OSError, ValueError, KeyError, TypeError):
        return False


@dataclass
class _Kept:
    """The newest kept route, when this build's board differs from its own only by the labels."""
    number: int
    key: str
    folder: Path
    result: RouteResult


def _labels_only_base(routes: Path, history: RouteHistory, key: RouteKey) -> _Kept | None:
    latest = history.latest_done()
    if latest is None or latest["key"] == key.key:
        return None
    folder = routes / latest["key"]
    try:
        old = RouteKey.from_json((folder / "key.json").read_text(encoding="utf-8"))
        stored = RouteResult.from_json((folder / "route.json").read_text(encoding="utf-8"))
    except (OSError, ValueError, KeyError, TypeError):
        return None
    if stored.state != "done" or stored.share is None or not (folder / "board.kicad_pcb").is_file():
        return None
    return _Kept(latest["number"], latest["key"], folder, stored) if labels_only(old, key) else None


def route_board(work: Path, board_text: str, pro_text: str, dru_text: str | None, plan: RoutePlan, *,
                kicad: KicadCli, krt: Krt, project_files: Mapping[str, Path], baseline: dict | None,
                options: RouteOptions, events: Events, cancel: threading.Event) -> RouteOutcome:
    work = Path(work)
    work.mkdir(parents=True, exist_ok=True)
    clock = _Clock()
    findings: list[Finding] = []
    start = time.monotonic()
    deadline = start + options.timeout
    base_copper = read_copper(board_text)
    nets, before = complete_nets(baseline or {"unconnected_items": []}, base_copper) if baseline is not None \
        else (complete_nets({"unconnected_items": []}, base_copper)[0], 0)

    def outcome(stopped, steps, problem=None, text=board_text, copper=base_copper, drc=None, share=None, filled=""):
        share = share or Share(nets, before, before, before, 0.0, 0.0)
        return RouteOutcome(text, copper, drc or {}, share, steps, findings, clock.times, stopped, filled, problem,
                            0, plan)

    clock.run("plan", lambda: findings.extend(plan.warnings))
    env = krt_env(kicad)
    chain = chain_steps(plan, krt)
    hints = hint_steps(plan, krt, board_box(board_text))
    total = len(chain) + len(hints)
    result = clock.run("chain", run_steps, krt, chain, board_text, pro_text, work / "steps", plan=plan, env=env,
                       step_timeout=options.step_timeout, deadline=deadline, cancel=cancel, events=events,
                       index0=0, total=total)
    steps = list(result.steps)
    if result.stopped:
        return outcome(result.stopped, steps)

    def refill(text: str, name: str):
        merged = merge_copper(board_text, rewrite_uuids(copper_nodes(text)))
        return _drc_into(kicad, work / name, merged, project_files, work / name / "drc.json", parity=False,
                         cancel=cancel)

    report, refilled, problem = clock.run("refill", refill, result.board_text, "refill")
    if cancel.is_set():
        return outcome("cancelled", steps)
    if problem:
        findings.append(Finding("kicad", "kicad_cli_failed", "error", problem))
        return outcome("failed", steps, problem)
    after_router = complete_nets(report, read_copper(refilled))[1]
    after_finish = after_router
    finish_seconds = 0.0
    if hints:
        t0 = time.monotonic()

        def run_hints():
            r = run_steps(krt, hints, result.board_text, pro_text, work / "steps", plan=plan, env=env,
                          step_timeout=options.step_timeout, deadline=deadline, cancel=cancel, events=events,
                          index0=len(chain), total=total)
            steps.extend(r.steps)
            if r.stopped:
                return r, None, None, None
            rep, text, prob = refill(r.board_text, "refill-hints")
            return r, rep, text, prob

        hr, hreport, htext, problem = clock.run("hints", run_hints)
        finish_seconds = time.monotonic() - t0
        if hr.stopped:
            return outcome(hr.stopped, steps)
        if cancel.is_set():
            return outcome("cancelled", steps)
        if problem:
            findings.append(Finding("kicad", "kicad_cli_failed", "error", problem))
            return outcome("failed", steps, problem)
        report, refilled = hreport, htext

    def clean():
        text, rep = cleanup(refilled, read_copper(refilled))
        return merge_copper(board_text, rewrite_uuids(copper_nodes(text)))

    final = clock.run("cleanup", clean)
    report, filled, problem = clock.run("drc", _drc_into, kicad, work / "filled", final, project_files,
                                        work / "drc.json", parity=True, cancel=cancel)
    if cancel.is_set():
        return outcome("cancelled", steps)
    if problem:
        findings.append(Finding("kicad", "kicad_cli_failed", "error", problem))
        return outcome("failed", steps, problem, text=final)
    copper = read_copper(filled)
    findings.extend(clock.run("checks", _checks, report, baseline, final, copper, pro_text, plan, steps))
    after_finish = complete_nets(report, copper)[1]
    share = Share(nets, before, after_router, after_finish, result.seconds, finish_seconds)
    o = outcome(None, steps, text=final, copper=copper, drc=report, share=share, filled=filled)
    o.unrouted = sum(unrouted_nets(report, copper).values())
    return o


# --- the project job -----------------------------------------------------------------------------------------


def _counts(outcome: RouteOutcome, drc_found: list[Finding], copper_found: list[Finding]) -> dict[str, int]:
    c = outcome.copper
    mm = sum(((t.a[0] - t.b[0]) ** 2 + (t.a[1] - t.b[1]) ** 2) ** 0.5 for t in c.tracks)
    return {"nets": outcome.share.nets, "unrouted": outcome.unrouted, "tracks": len(c.tracks) + len(c.arcs),
            "vias": len(c.vias), "track_mm": int(round(mm)),
            "drc_errors": sum(f.severity == "error" for f in drc_found),
            "drc_warnings": sum(f.severity == "warning" for f in drc_found),
            "copper_errors": sum(f.severity == "error" for f in copper_found),
            "copper_warnings": sum(f.severity == "warning" for f in copper_found)}


def _export_model(kicad: KicadCli, filled: Path, out: Path,
                  cancel: threading.Event) -> tuple[Finding | None, float]:
    """The routed, zone-filled board's 3D model at `out`, exported and normalized as a build's. (warning, seconds):
    with a warning, or when cancelled, nothing is left at `out`."""
    t0 = time.perf_counter()
    run = kicad.glb(filled, out, cancel=cancel)
    for extra in filled.parent.glob("*.kicad_prl"):
        extra.unlink()
    warning = None
    if cancel.is_set():
        out.unlink(missing_ok=True)
    elif run.ok and out.is_file():
        normalize(out)
    else:
        out.unlink(missing_ok=True)
        # The copper is good without it: a warning, so that the route's verdict stays about the board.
        why = run.last_line() or f"exit code {run.returncode}"
        warning = Finding("kernel", "kicad_cli_failed", "warning", f"{GLB_FAILED}: {why}"[:300])
    return warning, time.perf_counter() - t0


def _model_for_kept(folders: Folders, final: Path, stored: RouteResult, cancel: threading.Event) -> Timing | None:
    """Gives a kept route that has no model (made before routes had one, or its export failed) its model, from the
    board it kept, and writes what came of it into its route.json, which the app reads. Without kicad-cli the route
    is left as it is."""
    try:
        libs = discover()
    except LibrariesNotFound:
        return None
    argv = KicadCli.find()
    if not argv:
        return None
    kicad = KicadCli(libs, folders.kicad_home, argv)
    # Under another name until it is whole: a board.glb that is there is taken to be good.
    part = final / "board.part.glb"
    warning, seconds = _export_model(kicad, final / "filled" / "board.kicad_pcb", part, cancel)
    if cancel.is_set():
        return None
    findings = [f for f in stored.findings
                if not (f.code == "kicad_cli_failed" and f.message.startswith(GLB_FAILED))]
    if warning:
        findings.append(warning)
    else:
        part.replace(final / "board.glb")
        stored.artifacts["glb"] = folders.in_store(final / "board.glb")
    stored.findings, over = sort_and_cap(findings)
    stored.truncated += over
    new = final / "route.json.new"
    new.write_text(stored.to_json(), encoding="utf-8")
    new.replace(final / "route.json")
    return Timing("glb", seconds)


def _write_log(folder: Path, steps: list[StepRun], work: Path, kept: Path | None = None) -> None:
    """The router steps' output, or the kept route's own log when its copper was reused."""
    if kept is not None:
        log = kept / "log.txt"
        (folder / "log.txt").write_bytes(log.read_bytes() if log.is_file() else b"")
        return
    parts = []
    for s in steps:
        log = work / "steps" / s.folder / "log.txt"
        text = log.read_text(encoding="utf-8", errors="replace") if log.is_file() else ""
        parts.append(f"== {s.step} ({s.script}), exit {s.returncode}, {s.seconds:.1f} s\n{text[-LOG_PER_STEP:]}")
    (folder / "log.txt").write_text("\n".join(parts), encoding="utf-8")


def _prune(history: RouteHistory, keep: int) -> None:
    routes = history.folder
    latest = history.latest_done()
    keep_set = set(history.recent_keys(keep)) | ({latest["key"]} if latest else set())
    for d in sorted(routes.iterdir()):
        if d.is_dir() and ".tmp-" not in d.name and d.name not in keep_set:
            shutil.rmtree(d, ignore_errors=True)


def route_project(folders: Folders, *, options: RouteOptions = RouteOptions(),
                  events: Events = lambda e: None, cancel: threading.Event | None = None) -> RouteResult:
    """Routes the board of the build in `folders.out`."""
    cancel = cancel or threading.Event()
    routes = folders.routes
    routes.mkdir(parents=True, exist_ok=True)
    lock = open(routes / "job.lock", "a+")
    if not take_route_lock(routes, lock):
        lock.close()
        return RouteResult(SCHEMA, __version__, dict(ROUTER), None, None, 0, "busy", "failed",
                           "Route: a route is already running for this board", False, empty_counts(), None, [], 0,
                           [], [], {}, False)
    try:
        return _route_locked(folders, lock, options, events, cancel)
    finally:
        try:
            lock.seek(0)
            lock.truncate()
        except OSError:
            pass
        fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
        lock.close()


def _route_locked(folders: Folders, lock, options: RouteOptions, events: Events,
                  cancel: threading.Event) -> RouteResult:
    routes = folders.routes
    history = RouteHistory(routes)
    # we hold the job lock: a temp folder or a running entry left now is from a route that was killed
    for stale in routes.glob("*.tmp-*"):
        shutil.rmtree(stale, ignore_errors=True)
    number = history.next_number()
    history.fail_running(except_number=number)
    started = time.monotonic()
    clock = _Clock()

    def note_lock(key: str | None) -> None:
        lock.seek(0)
        lock.truncate()
        lock.write(json.dumps({"key": key, "pid": os.getpid(), "started": datetime.datetime.now(
            datetime.timezone.utc).replace(microsecond=0).isoformat()}))
        lock.flush()

    note_lock(None)

    def failed(state: str, problem: str, found: list[Finding], key=None, build_number=None, steps=(), share=None):
        kept, truncated = sort_and_cap(found)
        history.record(number, key, build_number, state, None)
        return RouteResult(SCHEMA, __version__, dict(ROUTER), key, build_number, number, state, "failed",
                           route_headline(number, build_number, state, {}, share, problem),
                           False, empty_counts(), share, kept, truncated, list(steps), clock.times, {}, False)

    try:
        built = finished_build(folders.out)
        if built is None:
            return failed("failed", "no build yet: save board.py first", [
                Finding("route", "no_build", "error", "there is no finished build of board.py to route; save board.py "
                                                      "first")])
        build_number = built.get("number")
        t0 = time.perf_counter()
        build_dir = folders.out
        plan = plan_for_build(build_dir)
        board_text = (build_dir / "board.kicad_pcb").read_text(encoding="utf-8")
        pro_text = (build_dir / "board.kicad_pro").read_text(encoding="utf-8")
        dru_path = build_dir / "board.kicad_dru"
        dru_text = dru_path.read_text(encoding="utf-8") if dru_path.is_file() else None
        key = route_key(board_text, pro_text, dru_text, plan)
        plan_seconds = time.perf_counter() - t0
        # the rest of what the route reads, taken now: installing the router may take minutes
        kept_files = {name: (build_dir / name).read_bytes() for name in PROJECT_FILES if (build_dir / name).is_file()}
        built_drc = _read_json(build_dir / "drc.json")
        filled_src = build_dir / "filled" / "board.kicad_pcb"
        built_filled = filled_src.read_text(encoding="utf-8") if filled_src.is_file() else board_text
        note_lock(key.key)
        final = routes / key.key
        # A board whose labels alone moved since the newest route takes that route's copper: no router wanted, so
        # none is looked for or installed. A route of this very key, kept, is answered from the cache below.
        base = None
        if options.cache and not _done(final):
            base = _labels_only_base(routes, history, key)
        krt = None
        if base is None:
            try:
                krt = clock.run("router", ensure, folders.cache, allow_install=options.install, cancel=cancel,
                                on_line=lambda s: events({"event": "log", "step": "router install", "line": s[:300]}))
            except RouterMissing as e:
                if cancel.is_set():
                    return failed("cancelled", f"cancelled after {time.monotonic() - started:.0f} s", [e.finding],
                                  key.key, build_number)
                return failed("failed", "KiCadRoutingTools missing: press Install the router in the Toolkits room",
                              [e.finding], key.key, build_number)

        if options.cache and (final / "route.json").is_file():
            try:
                stored = RouteResult.from_json((final / "route.json").read_text(encoding="utf-8"))
            except (ValueError, KeyError, json.JSONDecodeError):
                stored = None
            if stored is not None and stored.state == "done":
                exported = None
                if not (final / "board.glb").is_file():
                    exported = _model_for_kept(folders, final, stored, cancel)
                    if cancel.is_set():
                        return failed("cancelled", f"cancelled after {time.monotonic() - started:.0f} s", [],
                                      key.key, build_number)
                stored.number, stored.build, stored.cached = number, build_number, True
                stored.headline = route_headline(number, build_number, "done", stored.counts, stored.share, None,
                                                 stored.reused)
                stored.timings = clock.times + [Timing("plan", plan_seconds)] + \
                    [Timing(t.step, t.seconds, True) for t in stored.timings
                     if t.step not in ("router", "plan") and not (exported and t.step == "glb")] + \
                    ([exported] if exported else [])
                history.record(number, key.key, build_number, "done", stored.complete)
                return stored

        try:
            libs = discover()
        except LibrariesNotFound as e:
            return failed("failed", "KiCad's libraries were not found", [
                Finding("kernel", "libraries_not_found", "error", str(e))], key.key, build_number)
        argv = KicadCli.find()
        if not argv:
            return failed("failed", "kicad-cli not found: install KiCad 10 to route", [
                Finding("kernel", "kicad_cli_missing", "error", "routing refills zones and runs DRC with kicad-cli, "
                                                                "which was not found; install KiCad 10 or set "
                                                                "PINO_KICAD_CLI")], key.key, build_number)
        kicad = KicadCli(libs, folders.kicad_home, argv)
        try:
            kicad.ascii_home()
        except NoKicadHome as e:
            return failed("failed", "kicad-cli has no config home to run with", [
                Finding("kernel", "kicad_cli_failed", "error", str(e))], key.key, build_number)
        tmp = routes / f"{key.key}.tmp-{os.getpid()}-{threading.get_ident()}"
        shutil.rmtree(tmp, ignore_errors=True)
        tmp.mkdir(parents=True)
        try:
            (tmp / "build").mkdir()
            for name, data in kept_files.items():
                (tmp / "build" / name).write_bytes(data)
            project_files = {name: tmp / "build" / name for name in PROJECT_FILES}
            baseline = built_drc
            if baseline is None:
                baseline, _, _ = _drc_into(kicad, tmp / "baseline", built_filled, project_files,
                                           tmp / "baseline" / "drc.json", parity=False, cancel=cancel)
            reused = {"number": base.number, "key": base.key} if base else None
            if base is not None:
                outcome = reuse_copper(tmp / "work", board_text, pro_text, plan,
                                       (base.folder / "board.kicad_pcb").read_text(encoding="utf-8"), kicad=kicad,
                                       project_files=project_files, baseline=baseline, steps=base.result.steps,
                                       share=Share.from_json(base.result.share), events=events, cancel=cancel)
            else:
                outcome = route_board(tmp / "work", board_text, pro_text, dru_text, plan, kicad=kicad, krt=krt,
                                      project_files=project_files, baseline=baseline, options=options, events=events,
                                      cancel=cancel)
            timings = clock.times + [Timing("plan", plan_seconds + sum(t.seconds for t in outcome.timings
                                                                       if t.step == "plan"))] + \
                [t for t in outcome.timings if t.step != "plan"]
            clock.times = timings
            if outcome.stopped:
                seconds = time.monotonic() - started
                problem = {"cancelled": f"cancelled after {seconds:.0f} s",
                           "timed_out": f"timed out after {seconds:.0f} s"}.get(outcome.stopped, outcome.problem)
                return failed(outcome.stopped, problem or "the route failed", outcome.findings, key.key, build_number,
                              outcome.steps)
            shutil.copytree(tmp / "work" / "filled", tmp / "filled")
            no_model, seconds = _export_model(kicad, tmp / "filled" / "board.kicad_pcb", tmp / "board.glb", cancel)
            clock.times.append(Timing("glb", seconds))
            if cancel.is_set():
                return failed("cancelled", f"cancelled after {time.monotonic() - started:.0f} s", outcome.findings,
                              key.key, build_number, [] if base else outcome.steps)
            if no_model:
                outcome.findings.append(no_model)
            drc_found = [f for f in outcome.findings if f.source == "drc"]
            copper_found = [f for f in outcome.findings if f.source == "copper"]
            counts = _counts(outcome, drc_found, copper_found)
            kept, truncated = sort_and_cap(outcome.findings)
            complete = counts["unrouted"] == 0
            verdict = "errors" if counts["unrouted"] or any(f.severity == "error" for f in outcome.findings) else "ok"
            share = outcome.share.to_json()
            rel = lambda name: folders.in_store(final / name)
            artifacts = {"folder": folders.in_store(final), "board": rel("board.kicad_pcb"),
                         "filled": rel("filled/board.kicad_pcb"), "copper": rel("copper.json"), "drc": rel("drc.json"),
                         "plan": rel("plan.json"), "key": rel("key.json"), "log": rel("log.txt")}
            if (tmp / "board.glb").is_file():
                artifacts["glb"] = rel("board.glb")
            headline = route_headline(number, build_number, "done", counts, share, None, reused)
            result = RouteResult(SCHEMA, __version__, dict(ROUTER), key.key, build_number, number, "done", verdict, headline,
                                 complete, counts, share, kept, truncated, outcome.steps, timings, artifacts, False,
                                 reused)
            (tmp / "key.json").write_text(key.to_json(), encoding="utf-8")
            (tmp / "plan.json").write_text(plan.to_json(), encoding="utf-8")
            (tmp / "board.kicad_pcb").write_text(outcome.board_text, encoding="utf-8")
            (tmp / "copper.json").write_text(copper_json(outcome.copper), encoding="utf-8")
            shutil.copy(tmp / "work" / "drc.json", tmp / "drc.json")
            normalize(tmp / "drc.json")
            _write_log(tmp, outcome.steps, tmp / "work", base.folder if base else None)
            (tmp / "route.json").write_text(result.to_json(), encoding="utf-8")
            if options.keep_steps:
                (tmp / "work").rename(tmp / "steps")
            else:
                shutil.rmtree(tmp / "work", ignore_errors=True)
            shutil.rmtree(tmp / "baseline", ignore_errors=True)
            shutil.rmtree(tmp / "build", ignore_errors=True)
            if final.exists():
                shutil.rmtree(final, ignore_errors=True)
            tmp.rename(final)
            history.record(number, key.key, build_number, "done", complete)
            _prune(history, KEEP_ROUTES)
            return result
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    except Exception as e:  # noqa: BLE001 - any engine fault is a failed route, never a traceback
        import sys as _sys
        import traceback

        traceback.print_exc(file=_sys.stderr)
        return failed("failed", "the route failed inside the engine", [
            Finding("kernel", "internal_error", "error", f"{type(e).__name__}: {e}"[:300])])
