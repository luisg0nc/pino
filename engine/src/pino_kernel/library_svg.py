"""A picture of a footprint or a symbol as one small SVG: shapes only, no script, no link, no font, nothing fetched.

A footprint is drawn in millimetres as KiCad has it (y down): its pads, with a drill's hole, over its silk, fab and
courtyard lines. A symbol is drawn in the library's millimetres (y up, so flipped): its body and its pins. The picture
has a background of its own, so that it reads on a light window and a dark one alike.
"""

from __future__ import annotations

import math
from html import escape

from .sexpr import find, find_all

BOX = (240.0, 160.0)  # the picture's size in pixels, the toolkit's pick
MARGIN = 0.12  # of the longer side, around what is drawn
MIN_STROKE = 0.06

BACKGROUND = "#20262b"
COLOURS = {
    "pad": "#d0654a",
    "hole": "#20262b",
    "silk": "#e6e6e6",
    "fab": "#7aa2c8",
    "court": "#9a6bd6",
    "edge": "#d9c44a",
    "body": "#d9c44a",
    "pin": "#6fc08a",
}


def _n(x) -> float:
    return float(str(x))


def _f(v: float) -> str:
    s = f"{v:.3f}".rstrip("0").rstrip(".")
    return "0" if s in ("-0", "") else s


class Drawing:
    def __init__(self):
        self.parts: list[str] = []
        self.xs: list[float] = []
        self.ys: list[float] = []

    def reach(self, x: float, y: float, r: float = 0.0) -> None:
        self.xs += [x - r, x + r]
        self.ys += [y - r, y + r]

    def add(self, svg: str) -> None:
        self.parts.append(svg)

    def svg(self) -> str:
        if not self.xs:
            x0 = y0 = -1.0
            x1 = y1 = 1.0
        else:
            x0, x1, y0, y1 = min(self.xs), max(self.xs), min(self.ys), max(self.ys)
        w, h = max(x1 - x0, 0.5), max(y1 - y0, 0.5)
        pad = max(w, h) * MARGIN
        x0, y0, w, h = x0 - pad, y0 - pad, w + 2 * pad, h + 2 * pad
        scale = min(BOX[0] / w, BOX[1] / h)
        width, height = round(w * scale, 1), round(h * scale, 1)
        head = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{_f(width)}" height="{_f(height)}" '
                f'viewBox="{_f(x0)} {_f(y0)} {_f(w)} {_f(h)}">')
        bg = f'<rect x="{_f(x0)}" y="{_f(y0)}" width="{_f(w)}" height="{_f(h)}" fill="{BACKGROUND}"/>'
        return head + bg + "".join(self.parts) + "</svg>\n"


def _stroke(node, default: float = 0.12) -> float:
    s = find(node, "stroke")
    width = find(s, "width") if s else None
    return max(_n(width[1]) if width else default, MIN_STROKE)


def _arc(x1, y1, x2, y2, x3, y3) -> str:
    """The SVG path of the arc through three points, or a straight line where they are in one."""
    d = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2))
    if abs(d) < 1e-9:
        return f"M{_f(x1)} {_f(y1)}L{_f(x3)} {_f(y3)}"
    ux = ((x1 * x1 + y1 * y1) * (y2 - y3) + (x2 * x2 + y2 * y2) * (y3 - y1) + (x3 * x3 + y3 * y3) * (y1 - y2)) / d
    uy = ((x1 * x1 + y1 * y1) * (x3 - x2) + (x2 * x2 + y2 * y2) * (x1 - x3) + (x3 * x3 + y3 * y3) * (x2 - x1)) / d
    r = math.hypot(x1 - ux, y1 - uy)
    cross = (x2 - x1) * (y3 - y2) - (y2 - y1) * (x3 - x2)
    sweep = 1 if cross > 0 else 0
    # large when the middle point is on the far side of the chord from the centre
    chord = (x3 - x1) * (uy - y1) - (y3 - y1) * (ux - x1)
    mid = (x3 - x1) * (y2 - y1) - (y3 - y1) * (x2 - x1)
    large = 1 if chord * mid > 0 else 0
    return f"M{_f(x1)} {_f(y1)}A{_f(r)} {_f(r)} 0 {large} {sweep} {_f(x3)} {_f(y3)}"


def _xy(node, key: str) -> tuple[float, float]:
    at = find(node, key)
    return _n(at[1]), _n(at[2])


def _points(node) -> list[tuple[float, float]]:
    pts = find(node, "pts")
    return [(_n(p[1]), _n(p[2])) for p in find_all(pts, "xy")] if pts else []


def _line(d: Drawing, kind: str, w: float, path: str, fill: str = "none") -> None:
    d.add(f'<path d="{path}" fill="{fill}" stroke="{COLOURS[kind]}" stroke-width="{_f(w)}" '
          f'stroke-linecap="round" stroke-linejoin="round"/>')


# --- footprints -----------------------------------------------------------------------------------------------

_LAYERS = {"F.SilkS": "silk", "B.SilkS": "silk", "F.Fab": "fab", "B.Fab": "fab", "F.CrtYd": "court", "B.CrtYd": "court",
           "Edge.Cuts": "edge"}
_ORDER = ("court", "fab", "edge", "silk")


def _graphic(d: Drawing, node) -> tuple[str, str] | None:
    """(kind of line, svg path) of one footprint graphic, or None for what is not drawn."""
    key = node[0]
    layer = find(node, "layer")
    kind = _LAYERS.get(str(layer[1])) if layer else None
    if kind is None:
        return None
    w = _stroke(node)
    pad = w / 2
    if key == "fp_line":
        (x1, y1), (x2, y2) = _xy(node, "start"), _xy(node, "end")
        d.reach(x1, y1, pad), d.reach(x2, y2, pad)
        return kind, f"M{_f(x1)} {_f(y1)}L{_f(x2)} {_f(y2)}"
    if key == "fp_rect":
        (x1, y1), (x2, y2) = _xy(node, "start"), _xy(node, "end")
        d.reach(x1, y1, pad), d.reach(x2, y2, pad)
        return kind, f"M{_f(x1)} {_f(y1)}H{_f(x2)}V{_f(y2)}H{_f(x1)}Z"
    if key == "fp_circle":
        (cx, cy), (ex, ey) = _xy(node, "center"), _xy(node, "end")
        r = math.hypot(ex - cx, ey - cy)
        d.reach(cx, cy, r + pad)
        return kind, f"M{_f(cx - r)} {_f(cy)}a{_f(r)} {_f(r)} 0 1 0 {_f(2 * r)} 0a{_f(r)} {_f(r)} 0 1 0 {_f(-2 * r)} 0"
    if key == "fp_arc":
        (x1, y1), (x2, y2), (x3, y3) = _xy(node, "start"), _xy(node, "mid"), _xy(node, "end")
        for x, y in ((x1, y1), (x2, y2), (x3, y3)):
            d.reach(x, y, pad)
        return kind, _arc(x1, y1, x2, y2, x3, y3)
    if key == "fp_poly":
        pts = _points(node)
        if len(pts) < 2:
            return None
        for x, y in pts:
            d.reach(x, y, pad)
        return kind, "M" + "L".join(f"{_f(x)} {_f(y)}" for x, y in pts) + "Z"
    return None


def _pad(d: Drawing, node) -> None:
    number = str(node[1]) if len(node) > 1 else ""
    shape = str(node[3]) if len(node) > 3 else "rect"
    at = find(node, "at")
    x, y = _n(at[1]), _n(at[2])
    rot = _n(at[3]) if len(at) > 3 else 0.0
    size = find(node, "size")
    w, h = _n(size[1]), _n(size[2] if len(size) > 2 else size[1])
    r = max(w, h) / 2
    d.reach(x, y, r)
    colour = COLOURS["pad"]
    if shape == "circle":
        body = f'<circle r="{_f(w / 2)}" fill="{colour}"/>'
    elif shape == "oval":
        rx = min(w, h) / 2
        body = f'<rect x="{_f(-w / 2)}" y="{_f(-h / 2)}" width="{_f(w)}" height="{_f(h)}" rx="{_f(rx)}" fill="{colour}"/>'
    elif shape == "roundrect":
        ratio = find(node, "roundrect_rratio")
        rx = min(w, h) * (_n(ratio[1]) if ratio else 0.25)
        body = f'<rect x="{_f(-w / 2)}" y="{_f(-h / 2)}" width="{_f(w)}" height="{_f(h)}" rx="{_f(rx)}" fill="{colour}"/>'
    else:  # rect, trapezoid and a custom pad: its box
        body = f'<rect x="{_f(-w / 2)}" y="{_f(-h / 2)}" width="{_f(w)}" height="{_f(h)}" fill="{colour}"/>'
    drill = find(node, "drill")
    if drill and len(drill) > 1:
        sizes = [_n(v) for v in drill[1:] if str(v) not in ("oval",)]
        if sizes:
            dw = sizes[0]
            dh = sizes[1] if len(sizes) > 1 else dw
            body += (f'<rect x="{_f(-dw / 2)}" y="{_f(-dh / 2)}" width="{_f(dw)}" height="{_f(dh)}" '
                     f'rx="{_f(min(dw, dh) / 2)}" fill="{COLOURS["hole"]}"/>')
    turn = f" rotate({_f(rot)})" if rot else ""
    d.add(f'<g data-pad="{escape(number, quote=True)}" transform="translate({_f(x)} {_f(y)}){turn}">{body}</g>')


def footprint_svg(node) -> str:
    d = Drawing()
    lines: dict[str, list[str]] = {k: [] for k in _ORDER}
    for child in node:
        if not (isinstance(child, list) and child):
            continue
        if child[0] == "pad" and find(child, "at") and find(child, "size"):
            continue
        made = _graphic(d, child)
        if made:
            kind, path = made
            lines[kind].append((_stroke(child), path))
    for kind in _ORDER:
        for w, path in lines[kind]:
            _line(d, kind, w, path)
    for child in find_all(node, "pad"):
        if find(child, "at") and find(child, "size"):
            _pad(d, child)
    return d.svg()


# --- symbols --------------------------------------------------------------------------------------------------


def symbol_svg(node) -> str:
    """The first body style of the symbol's first unit that has one, as the pins and the body of a flattened node."""
    d = Drawing()
    units = [u for u in find_all(node, "symbol")] or [node]
    for unit in units:
        tail = str(unit[1]).rsplit("_", 2)
        if len(tail) == 3 and tail[2].isdigit() and tail[1].isdigit():
            if int(tail[1]) not in (0, 1) or int(tail[2]) > 1:
                continue  # one unit and one style: the common graphics (0) and the first unit
        for item in unit:
            if not (isinstance(item, list) and item):
                continue
            key = item[0]
            w = _stroke(item, 0.254)
            if key == "rectangle":
                (x1, y1), (x2, y2) = _xy(item, "start"), _xy(item, "end")
                y1, y2 = -y1, -y2
                d.reach(x1, y1, w / 2), d.reach(x2, y2, w / 2)
                _line(d, "body", w, f"M{_f(x1)} {_f(y1)}H{_f(x2)}V{_f(y2)}H{_f(x1)}Z")
            elif key == "polyline":
                pts = [(x, -y) for x, y in _points(item)]
                if len(pts) < 2:
                    continue
                for x, y in pts:
                    d.reach(x, y, w / 2)
                _line(d, "body", w, "M" + "L".join(f"{_f(x)} {_f(y)}" for x, y in pts))
            elif key == "circle":
                (cx, cy), r = _xy(item, "center"), _n(find(item, "radius")[1])
                cy = -cy
                d.reach(cx, cy, r + w / 2)
                _line(d, "body", w, f"M{_f(cx - r)} {_f(cy)}a{_f(r)} {_f(r)} 0 1 0 {_f(2 * r)} 0a{_f(r)} {_f(r)} 0 1 0 {_f(-2 * r)} 0")
            elif key == "arc":
                (x1, y1), (x2, y2), (x3, y3) = _xy(item, "start"), _xy(item, "mid"), _xy(item, "end")
                pts = [(x1, -y1), (x2, -y2), (x3, -y3)]
                for x, y in pts:
                    d.reach(x, y, w / 2)
                _line(d, "body", w, _arc(*pts[0], *pts[1], *pts[2]))
            elif key == "pin":
                at, length = find(item, "at"), find(item, "length")
                x, y, angle = _n(at[1]), _n(at[2]), _n(at[3]) if len(at) > 3 else 0.0
                n = _n(length[1]) if length else 0.0
                ex, ey = x + n * math.cos(math.radians(angle)), y + n * math.sin(math.radians(angle))
                y, ey = -y, -ey
                d.reach(x, y, 0.15), d.reach(ex, ey, 0.15)
                _line(d, "pin", 0.15, f"M{_f(x)} {_f(y)}L{_f(ex)} {_f(ey)}")
                d.add(f'<circle cx="{_f(x)}" cy="{_f(y)}" r="0.22" fill="{COLOURS["pin"]}"/>')
    return d.svg()
