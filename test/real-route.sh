#!/usr/bin/env bash
# A check against the real router and the real KiCad 10, which `ci.yml` does not run: the router is installed the way
# MOLDA's "Install the router" installs it, its prebuilt core is loaded as downloaded in the router's own Python, and
# the engine's tests that route a real board with it are run. It needs KiCad 10, uv, git and the network.
#
# From the repository root, with the engine's environment made (`uv sync --frozen` in engine/):
#
#   bash test/real-route.sh <an empty cache folder outside the checkout>
#
# UV_PROJECT_ENVIRONMENT and TMPDIR are honoured; a folder with a space in its name is a good one to give.

set -euo pipefail

cache="${1:?give a cache folder for the router}"
mkdir -p "$cache"
cache="$(cd "$cache" && pwd)"
engine="$(cd "$(dirname "$0")/../engine" && pwd)"

# As MOLDA runs the engine: from its source through PYTHONPATH, with uv told to fetch nothing for it.
pino() { PYTHONPATH="$engine/src" UV_OFFLINE=1 uv run --no-sync --project "$engine" python "$@"; }

echo "== Install the router, into $cache"
pino -m pino_kernel.cli router install --cache "$cache" --events

echo "== The core loads as downloaded, in the router's Python"
router="$(pino -c 'import sys; from pino_kernel.routing import krt; print(krt.install_dir(sys.argv[1]))' "$cache")"
if [ "$(uname -s)" = Darwin ]; then
  codesign -dv "$router/src/rust_router/grid_router.so" 2>&1 || true
fi
PYTHONPATH="$engine/src" PYTHONDONTWRITEBYTECODE=1 "$router/venv/bin/python" - "$router/src/rust_router" <<'PY'
import hashlib, platform, sys
from pathlib import Path

from pino_kernel.routing.krt import KRT_CORE

sys.path.insert(0, sys.argv[1])
import grid_router

core = Path(grid_router.__file__)
asset, pinned = KRT_CORE[(platform.system(), platform.machine())]
digest = hashlib.sha256(core.read_bytes()).hexdigest()
assert core.parent == Path(sys.argv[1]), f"another grid_router was imported: {core}"
assert digest == pinned, f"{core} is not {asset} as pinned: {digest}"
print(f"loaded {asset} {getattr(grid_router, '__version__', 'unknown')}, sha256 {digest}, under {sys.version.split()[0]}")
PY

echo "== kicad-cli and KiCad's libraries with nothing but the system's folders on PATH, as an app started from a desktop"
said="$(cd "$engine" && env PATH=/usr/bin:/bin PYTHONPATH="$engine/src" \
  "$(pino -c 'import sys; print(sys.executable)')" -m pino_kernel.cli version --cache "$cache")"
echo "$said"
pino -c 'import json, sys; v = json.loads(sys.argv[1]); assert v["kicad_cli"] and v["libraries"], v' "$said"

echo "== The tests that route a real board"
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
(
  cd "$engine"
  unset UV_PROJECT_ENVIRONMENT
  PINO_TEST_KRT_CACHE="$cache" uv run --no-sync pytest -s -v -rs -m "krt and not network" 2>&1
) | tee "$log"
# A test that finds no router or no KiCad skips itself, which here would be a green run that routed nothing.
if grep -qE "SKIPPED|[0-9]+ skipped" "$log"; then
  echo "a test that routes was skipped" >&2
  exit 1
fi
