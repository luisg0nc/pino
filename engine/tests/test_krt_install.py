"""What the router install fetches is checked before it is used, says what it does, and can be stopped. A small git
repository made here stands in for KiCadRoutingTools, and shell scripts for git and uv where a test has to see or
hold their calls. Nothing is fetched from the network."""

import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from pino_kernel.routing import krt as K

GIT = shutil.which("git")


def git(repo: Path, *argv: str) -> str:
    env = {"PATH": os.environ["PATH"], "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@localhost", "GIT_COMMITTER_NAME": "t",
           "GIT_COMMITTER_EMAIL": "t@localhost"}
    return subprocess.run([GIT, "-C", str(repo), *argv], check=True, capture_output=True, text=True, env=env).stdout


@pytest.fixture
def router_repo(tmp_path, monkeypatch):
    """A repository with a VERSION and one script, and its commit as the pinned one."""
    repo = tmp_path / "router-repo"
    repo.mkdir()
    (repo / "VERSION").write_text("0.17.7\n")
    (repo / "rust_router").mkdir()
    (repo / "rust_router" / "keep.txt").write_text("core goes here\n")
    (repo / "route.py").write_text("print('router')\n")
    git(repo, "init", "-q")
    git(repo, "config", "uploadpack.allowAnySHA1InWant", "true")
    git(repo, "add", "-A")
    git(repo, "commit", "-q", "-m", "router")
    commit = git(repo, "rev-parse", "HEAD").strip()
    monkeypatch.setattr(K, "KRT_COMMIT", commit)
    return repo


def fake_tool(folder: Path, name: str, body: str) -> None:
    folder.mkdir(exist_ok=True)
    path = folder / name
    path.write_text(f"#!/bin/sh\n{body}\n")
    path.chmod(0o755)


def env_with(bin_dir: Path, repo: Path, tmp_path: Path) -> dict[str, str]:
    return {"PATH": os.pathsep.join([str(bin_dir), os.environ["PATH"]]), "PINO_KRT_REPO": str(repo),
            "HOME": str(tmp_path)}


def test_the_tree_digest_is_of_each_files_path_and_bytes_and_not_of_git(tmp_path):
    (tmp_path / "a").mkdir()
    (tmp_path / "a" / "b.py").write_bytes(b"two\n")
    (tmp_path / "VERSION").write_bytes(b"one\n")
    (tmp_path / ".git").mkdir()
    (tmp_path / ".git" / "HEAD").write_bytes(b"ref\n")
    listing = (f"{hashlib.sha256(b'one' + bytes([10])).hexdigest()}  VERSION\n"
               f"{hashlib.sha256(b'two' + bytes([10])).hexdigest()}  a/b.py\n")
    assert K.tree_sha256(tmp_path) == hashlib.sha256(listing.encode()).hexdigest()


def test_a_link_in_the_tree_changes_its_digest(tmp_path):
    (tmp_path / "VERSION").write_bytes(b"one\n")
    before = K.tree_sha256(tmp_path)
    (tmp_path / "extra").symlink_to("VERSION")
    assert K.tree_sha256(tmp_path) != before


def test_the_pins_are_kept():
    assert K.KRT_VERSION == "0.17.7" and K.KRT_TAG == "v0.17.7"
    assert K.KRT_COMMIT == "bc48cce8ac603d5300b24eebddd993098a20d0e4"
    assert K.KRT_SOURCE_SHA256 == "7a9335169609de358a5ae390d283e73c717a41e7b8b0a16d6994e66527d79316"
    assert K.KRT_CORE[("Linux", "x86_64")][1].startswith("345201e34cb2d3df")


def test_every_package_is_pinned_with_a_sha256():
    text = K.KRT_REQUIREMENTS.read_text(encoding="utf-8").replace("\\\n", " ")
    lines = [line.split() for line in text.splitlines() if line.strip() and not line.startswith("#")]
    assert tuple(words[0] for words in lines) == K.KRT_DEPS
    for words in lines:
        assert words[1:] and all(re.fullmatch(r"--hash=sha256:[0-9a-f]{64}", w) for w in words[1:]), words[0]


def test_a_source_that_is_not_the_pinned_tree_is_refused_before_anything_else_runs(router_repo, tmp_path):
    bin_dir = tmp_path / "bin"
    fake_tool(bin_dir, "uv", f'echo "$@" >> "{tmp_path}/uv.log"')
    with pytest.raises(K.RouterMissing) as e:
        K.install(tmp_path / "cache", env_with(bin_dir, router_repo, tmp_path))
    assert "does not match its pinned sha256" in e.value.finding.message
    assert "Install the router" in e.value.finding.message
    assert not (tmp_path / "uv.log").exists()
    assert not list((tmp_path / "cache" / "krt").glob("*.tmp-*"))


def test_the_packages_are_installed_only_as_wheels_that_match_their_hashes(router_repo, tmp_path, monkeypatch):
    checkout = tmp_path / "checkout"
    shutil.copytree(router_repo, checkout, ignore=shutil.ignore_patterns(".git"))
    monkeypatch.setattr(K, "KRT_SOURCE_SHA256", K.tree_sha256(checkout))
    bin_dir = tmp_path / "bin"
    fake_tool(bin_dir, "uv", f'echo "$@" >> "{tmp_path}/uv.log"\n[ "$1" = pip ] && echo "hash mismatch" && exit 1\nexit 0')
    said: list[str] = []
    with pytest.raises(K.RouterMissing) as e:
        K.install(tmp_path / "cache", env_with(bin_dir, router_repo, tmp_path), on_line=said.append)
    assert "hash mismatch" in e.value.finding.message
    pip = (tmp_path / "uv.log").read_text().splitlines()[-1]
    assert "--require-hashes" in pip and "--only-binary :all:" in pip and f"-r {K.KRT_REQUIREMENTS}" in pip
    steps = "\n".join(said)
    assert "fetching KiCadRoutingTools" in steps and "Python 3.12" in steps and "numpy==2.5.5" in steps


def cli(*argv: str, env: dict[str, str]) -> subprocess.Popen:
    return subprocess.Popen([sys.executable, "-m", "pino_kernel.cli", *argv], stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, text=True, env={**os.environ, **env}, start_new_session=True)


def test_router_install_with_events_says_its_lines_on_stdout_and_ends_with_the_status(tmp_path):
    p = cli("router", "install", "--cache", str(tmp_path / "cache"), "--events",
            env={"PINO_KRT_REPO": str(tmp_path / "no-such-repo")})
    out, _ = p.communicate(timeout=60)
    lines = [json.loads(line) for line in out.splitlines()]
    assert p.returncode == 1
    assert lines[:-1] and all(line["event"] == "log" and line["line"] for line in lines[:-1])
    assert lines[-1]["installed"] is False and "could not fetch" in lines[-1]["problems"][0]["message"]


def gone(pid: int) -> bool:
    try:
        with open(f"/proc/{pid}/stat") as fh:
            return fh.read().rsplit(")", 1)[1].split()[0] == "Z"
    except FileNotFoundError:
        return True


def test_sigterm_stops_the_step_the_install_is_in(tmp_path):
    """Each step leads a process group of its own, so the engine must end it: its caller's signal does not reach it."""
    bin_dir = tmp_path / "bin"
    pid_file = tmp_path / "step.pid"
    fake_tool(bin_dir, "git", f'echo $$ > "{pid_file}.new"; mv "{pid_file}.new" "{pid_file}"; exec sleep 60')
    p = cli("router", "install", "--cache", str(tmp_path / "cache"), "--events",
            env={"PATH": os.pathsep.join([str(bin_dir), os.environ["PATH"]])})
    end = time.monotonic() + 30
    while not pid_file.exists():
        assert time.monotonic() < end and p.poll() is None
        time.sleep(0.02)
    step = int(pid_file.read_text())
    try:
        p.send_signal(signal.SIGTERM)
        out, _ = p.communicate(timeout=20)
        assert "cancelled" in json.loads(out.splitlines()[-1])["problems"][0]["message"]
        assert gone(step)
        assert not list((tmp_path / "cache" / "krt").glob("*.tmp-*"))
    finally:
        if not gone(step):
            os.killpg(step, signal.SIGKILL)  # only the group of the step this test started


def test_installing_again_replaces_a_router_that_does_not_start(router_repo, tmp_path, monkeypatch):
    """Its stamp is right and it does not start: "press Install the router again" has to do something."""
    cache = tmp_path / "cache"
    there = K.install_dir(cache)
    (there / "src").mkdir(parents=True)
    (there / "src" / "VERSION").write_text("0.17.7\n")
    (there / "stamp.json").write_text(json.dumps({"commit": K.KRT_COMMIT, "version": K.KRT_VERSION}))
    said: list[str] = []
    with pytest.raises(K.RouterMissing) as e:  # it fetches again, and this stand-in is not the pinned tree
        K.install(cache, env_with(tmp_path / "no-bin", router_repo, tmp_path), on_line=said.append)
    assert "does not match its pinned sha256" in e.value.finding.message
    assert any("fetching KiCadRoutingTools" in line for line in said)
