"""Where KiCad's symbol, footprint and 3D model libraries live on this machine.

Order per kind: PINO_KICAD_<KIND>_DIR, then KICAD10_<KIND>_DIR, then the usual install
roots (system packages, /usr/local, Flatpak's library extension system-wide and per user, and on macOS KiCad.app).
"""

from __future__ import annotations

import os
import platform
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping, Sequence

FLATPAK_LIB = "flatpak/runtime/org.kicad.KiCad.Library/x86_64/stable/active/files"

# KiCad 10 as Homebrew's cask and KiCad's disk image install it on macOS.
MAC_SHARED_SUPPORT = "/Applications/KiCad/KiCad.app/Contents/SharedSupport"


def default_roots(system: str) -> tuple[str, ...]:
    """The usual install roots on `system`, as platform.system() names it, in the order they are looked in."""
    roots = (
        "/usr/share/kicad",
        "/usr/local/share/kicad",
        f"/var/lib/{FLATPAK_LIB}",
        f"~/.local/share/{FLATPAK_LIB}",
    )
    return roots + (MAC_SHARED_SUPPORT,) if system == "Darwin" else roots


DEFAULT_ROOTS: tuple[str, ...] = default_roots(platform.system())

# kind -> (variable suffix, folder name under a root)
KINDS = {"symbols": ("SYMBOL", "symbols"), "footprints": ("FOOTPRINT", "footprints"), "models": ("3DMODEL", "3dmodels")}


class LibrariesNotFound(Exception):
    def __init__(self, missing: Sequence[str], tried: list[str]):
        self.missing = list(missing)
        self.tried = tried
        super().__init__(
            f"KiCad's {' and '.join(self.missing)} libraries were not found. Tried: {', '.join(tried)}. "
            "Install KiCad 10's libraries or set PINO_KICAD_SYMBOL_DIR and PINO_KICAD_FOOTPRINT_DIR."
        )


@dataclass(frozen=True)
class Libraries:
    symbols: Path
    footprints: Path
    models: Path

    def path_vars(self) -> dict[str, str]:
        return {
            "KICAD10_SYMBOL_DIR": str(self.symbols),
            "KICAD10_FOOTPRINT_DIR": str(self.footprints),
            "KICAD10_3DMODEL_DIR": str(self.models),
        }


def _expand(root: str, env: Mapping[str, str]) -> str:
    if root.startswith("~/"):
        home = env.get("HOME")
        if not home:
            return ""
        return home.rstrip("/") + root[1:]
    return root


def discover(env: Mapping[str, str] = os.environ, roots: Sequence[str] = DEFAULT_ROOTS) -> Libraries:
    found: dict[str, Path] = {}
    tried: list[str] = []
    for kind, (var, folder) in KINDS.items():
        explicit = env.get(f"PINO_KICAD_{var}_DIR")
        if explicit:
            # pino's own variable wins outright: a wrong one is reported, not quietly replaced
            candidates = [explicit]
        else:
            candidates = [env.get(f"KICAD10_{var}_DIR")]
            candidates += [f"{_expand(r, env)}/{folder}" for r in roots if _expand(r, env)]
        for c in candidates:
            if not c:
                continue
            tried.append(c)
            if Path(c).is_dir():
                found[kind] = Path(c)
                break
    missing = [k for k in ("symbols", "footprints") if k not in found]
    if missing:
        raise LibrariesNotFound(missing, tried)
    models = found.get("models")
    if models is None:
        # A missing models folder is allowed: every 3D model then counts as missing.
        models = found["footprints"].parent / "3dmodels"
    return Libraries(found["symbols"], found["footprints"], models)


# --- the library: what the person and the agent search before drawing a footprint or a symbol -----------------

SYMBOLS, FOOTPRINTS = "Symbols", "Footprints"
MAX_LIMIT = 50
LINE = 300
_TOP_SYMBOL = re.compile(r'^(?: {1,2}|\t)\(symbol\s+"((?:[^"\\]|\\.)*)"', re.MULTILINE)
_UNIT = re.compile(r"_\d+_\d+$")
_DESCR = re.compile(r'\(descr\s+"((?:[^"\\]|\\.)*)"')
_PROP = r'\(property\s+"%s"\s+"((?:[^"\\]|\\.)*)"'
_symbol_names: dict[str, tuple[int, list[str]]] = {}


def _one_line(text: str) -> str:
    return " ".join(text.replace('\\"', '"').split())


def _symbol_file_names(path: Path) -> list[str]:
    stamp = path.stat().st_mtime_ns
    cached = _symbol_names.get(str(path))
    if cached and cached[0] == stamp:
        return cached[1]
    text = path.read_text(encoding="utf-8", errors="replace")
    found = [n.replace('\\"', '"') for n in _TOP_SYMBOL.findall(text) if not _UNIT.search(n)]
    _symbol_names[str(path)] = (stamp, found)
    return found


def _symbols(libs: Libraries) -> list[tuple[str, str]]:
    out = []
    for path in sorted(libs.symbols.glob("*.kicad_sym")):
        try:
            out += [(path.stem, name) for name in _symbol_file_names(path)]
        except OSError:
            continue
    return out


def _footprints(libs: Libraries) -> list[tuple[str, str]]:
    out = []
    for folder in sorted(libs.footprints.glob("*.pretty")):
        try:
            out += [(folder.stem, p.stem) for p in sorted(folder.glob("*.kicad_mod"))]
        except OSError:
            continue
    return out


def _entry_line(libs: Libraries, kind: str, lib: str, name: str) -> str:
    """One line of what an entry is, read from its file: its description, else its place."""
    try:
        if kind == "footprint":
            with open(libs.footprints / f"{lib}.pretty" / f"{name}.kicad_mod", encoding="utf-8", errors="replace") as f:
                head = f.read(4096)
            m = _DESCR.search(head)
            said = _one_line(m[1]) if m else ""
        else:
            path = libs.symbols / f"{lib}.kicad_sym"
            text = path.read_text(encoding="utf-8", errors="replace")
            at = text.find(f'(symbol "{name}"')
            m = re.compile(_PROP % "Description").search(text, at) if at >= 0 else None
            said = _one_line(m[1]) if m else ""
    except OSError:
        said = ""
    label = "Footprint" if kind == "footprint" else "Symbol"
    return (f"{label}. {said}" if said else f"{label} in the {lib} library.")[:LINE]


def search(libs: Libraries, query: str, limit: int) -> dict:
    """The entries whose name, or whose group (`Symbols` or `Footprints`), has every word of `query`, best first.

    An entry is `symbol:<Library>:<Name>` or `footprint:<Library>:<Name>`, named as board.py names it. An exact name
    comes first, then a name that starts with the query, then the rest, each in the libraries' own order. Only the
    entries answered are opened, for their one line.
    """
    limit = max(1, min(int(limit), MAX_LIMIT))
    words = query.lower().split()
    everything = [("symbol", SYMBOLS, lib, name) for lib, name in _symbols(libs)]
    everything += [("footprint", FOOTPRINTS, lib, name) for lib, name in _footprints(libs)]
    whole = query.strip().lower()
    ranked = []
    for order, (kind, group, lib, name) in enumerate(everything):
        full = f"{lib}:{name}".lower()
        text = f"{full} {group.lower()}"
        if not all(w in text for w in words):
            continue
        rank = 0 if whole in (full, name.lower()) else 1 if full.startswith(whole) or name.lower().startswith(whole) else 2
        ranked.append((rank, order, kind, group, lib, name))
    ranked.sort(key=lambda r: (r[0], r[1]))
    shown = ranked[:limit]
    entries = [{"id": f"{kind}:{lib}:{name}", "name": f"{lib}:{name}", "line": _entry_line(libs, kind, lib, name), "group": group}
               for _, _, kind, group, lib, name in shown]
    return {"entries": entries, "more": len(ranked) - len(shown)}


def _entry(entry: str) -> tuple[str, str, str]:
    kind, _, rest = str(entry).partition(":")
    lib, sep, name = rest.partition(":")
    if kind not in ("symbol", "footprint") or not sep or not lib or not name or "/" in lib + name or lib.startswith("."):
        raise ValueError(f"{entry!r} is not an entry of the library: it reads symbol:<Library>:<Name> or footprint:<Library>:<Name>")
    return kind, lib, name


def _footprint_node(libs: Libraries, lib: str, name: str):
    path = libs.footprints / f"{lib}.pretty" / f"{name}.kicad_mod"
    if not path.is_file():
        raise ValueError(f"no footprint {lib}:{name} in the footprint libraries")
    from .sexpr import parse

    return parse(path.read_text(encoding="utf-8", errors="replace"))


def _symbol_flat(libs: Libraries, lib: str, name: str):
    from .symbols import SymbolLibrary, SymbolNotFound

    try:
        return SymbolLibrary(libs.symbols)._flat(lib, name, f"{lib}:{name}")
    except SymbolNotFound:
        raise ValueError(f"no symbol {lib}:{name} in the symbol libraries") from None


def describe(libs: Libraries, entry: str) -> dict:
    """`{"words", "use"}` of an entry: what it is, and how board.py names it."""
    from .sexpr import find, find_all

    kind, lib, name = _entry(entry)
    lib_id = f"{lib}:{name}"
    if kind == "footprint":
        node = _footprint_node(libs, lib, name)
        pads = find_all(node, "pad")
        descr, tags, attr = find(node, "descr"), find(node, "tags"), find(node, "attr")
        lines = [f"Footprint {lib_id}.", str(descr[1]) if descr else "", f"Tags: {tags[1]}" if tags and str(tags[1]) else "",
                 "1 pad" if len(pads) == 1 else f"{len(pads)} pads",
                 f"Mounting: {' '.join(str(a) for a in attr[1:])}" if attr else "",
                 "It has a 3D model." if find(node, "model") else ""]
        words = "\n".join(line for line in lines if line)
        use = (f'Name this footprint in board.py as footprint="{lib_id}", beside the symbol of the part. '
               "Check its pad numbers against the part's datasheet and its pins.")
        return {"words": words, "use": use}
    flat = _symbol_flat(libs, lib, name)
    props = {str(p[1]): str(p[2]) for p in find_all(flat, "property") if len(p) > 2}
    pins = []
    for unit in find_all(flat, "symbol"):
        pins += [(str(find(p, "number")[1]), str(find(p, "name")[1]), str(p[1])) for p in find_all(unit, "pin")]
    pins = sorted(set(pins), key=lambda p: [(0, int(t), "") if t.isdigit() else (1, 0, t) for t in re.findall(r"\d+|\D+", p[0])])
    lines = [f"Symbol {lib_id}.", props.get("Description", ""), f"Keywords: {props['ki_keywords']}" if props.get("ki_keywords") else "",
             f"Footprint it names: {props['Footprint']}" if props.get("Footprint") else "",
             f"Datasheet: {props['Datasheet']}" if props.get("Datasheet", "~") not in ("", "~") else "",
             f"Pins ({len(pins)}):"]
    lines += [f"- {number} {pname} ({etype})" for number, pname, etype in pins[:60]]
    if len(pins) > 60:
        lines.append(f"- and {len(pins) - 60} more")
    use = (f'Name this symbol in board.py as symbol="{lib_id}", beside a footprint="Library:Name". '
           "Check its pin numbers and names against the part's datasheet.")
    return {"words": "\n".join(line for line in lines if line), "use": use}


def preview(libs: Libraries, entry: str, out: Path | str) -> str:
    """Writes `preview.svg` of an entry in the folder `out`, and answers its name."""
    from .library_svg import footprint_svg, symbol_svg

    kind, lib, name = _entry(entry)
    svg = footprint_svg(_footprint_node(libs, lib, name)) if kind == "footprint" else symbol_svg(_symbol_flat(libs, lib, name))
    (Path(out) / "preview.svg").write_text(svg, encoding="utf-8")
    return "preview.svg"
