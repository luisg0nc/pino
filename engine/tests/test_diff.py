from pino_kernel.diff import changes, circuit, details, layout
from pino_kernel.sexpr import Sym as S
from pino_kernel.sexpr import dump, num


def fp(ref, value, x, y, rot=0, back=False, nets=None, lib="Resistor_SMD:R_0603_1608Metric"):
    nets = nets or {}
    pads = [[S("pad"), n, S("smd"), S("roundrect"), [S("at"), num(px), num(0)], [S("size"), num(0.8), num(0.95)],
             [S("layers"), "B.Cu" if back else "F.Cu"], *([[S("net"), nets[n]]] if n in nets else [])]
            for n, px in (("1", -0.8), ("2", 0.8))]
    at = [S("at"), num(x), num(y)] + ([num(rot)] if rot else [])
    return [S("footprint"), lib, [S("layer"), "B.Cu" if back else "F.Cu"], at,
            [S("property"), "Reference", ref], [S("property"), "Value", value], [S("attr"), S("smd")], *pads]


def board_text(r3="10k", r1=(100, 100), r2_rot=0, r3_back=False, vin=None, extra=(), rename=None):
    vin = vin or {"U2": "1"}
    name = rename or "VIN"
    parts = [fp("R1", "1k", *r1, nets={"1": name, "2": "GND"}),
             fp("R2", "1k", 104, 100, r2_rot, nets={"1": name, "2": "OUT"}),
             fp("R3", r3, 108, 100, back=r3_back, nets={"1": "OUT", "2": "GND"}),
             fp("U2", "LDO", 112, 100, nets={**{p: name for p in vin.values()}}, lib="Package_TO_SOT_SMD:SOT-23-5")]
    parts += list(extra)
    return dump([S("kicad_pcb"), [S("version"), S("20260206")], *parts]) + "\n"


base = board_text()
with_r5 = board_text(extra=[fp("R5", "100k", 120, 100, nets={"1": "OUT"})])
vin_plus_u2_5 = board_text(vin={"a": "1", "b": "2"})
renamed_vin = board_text(rename="VIN_RENAMED")
moved_r1_turned_r2_flipped_r3 = board_text(r1=(101, 100), r2_rot=90, r3_back=True)


def test_value_change():
    assert "R3 value 10k -> 4.7k" in changes(board_text(r3="10k"), board_text(r3="4.7k"))["circuit"]


def test_added_part():
    assert any(line.startswith("adds R5") for line in changes(base, with_r5)["circuit"])


def test_net_gains_a_pin():
    assert "net VIN gains U2.2" in changes(base, vin_plus_u2_5)["circuit"]


def test_renamed_net_is_no_change():
    assert changes(base, renamed_vin)["circuit"] == []


def test_moved_turned_flipped():
    lines = changes(base, moved_r1_turned_r2_flipped_r3)["layout"]
    assert {"moves 1 part: R1", "turns R2 0 -> 90", "puts R3 on the back"} <= set(lines)


def test_first_build():
    assert changes(None, base) == {"circuit": ["first build"], "layout": []}


def test_details_of_moved_turned_and_flipped_parts_are_in_the_board_frame():
    # KiCad's page has y down and the outline centre at (100, 100): board.py's frame is mm from that centre, y up.
    found = details(base, board_text(r1=(101, 98), r2_rot=90, r3_back=True))
    assert found["moved"] == [
        {"ref": "R1", "from": {"x": 0, "y": 0, "rot": 0, "back": False}, "to": {"x": 1, "y": 2, "rot": 0, "back": False}},
        {"ref": "R2", "from": {"x": 4, "y": 0, "rot": 0, "back": False}, "to": {"x": 4, "y": 0, "rot": 90, "back": False}},
        {"ref": "R3", "from": {"x": 8, "y": 0, "rot": 0, "back": False}, "to": {"x": 8, "y": 0, "rot": 0, "back": True}},
    ]
    assert found["nets"] == [] and found["truncated"] is False


def test_details_leave_out_added_parts_and_board_only_footprints():
    logo = fp("G1", "logo", 90, 90) + [[S("board_only"), S("yes")]]
    moved_logo = fp("G1", "logo", 91, 90) + [[S("board_only"), S("yes")]]
    assert details(board_text(extra=[logo]), board_text(extra=[moved_logo, fp("R5", "1k", 120, 100)]))["moved"] == []


def test_details_of_nets_gained_added_and_removed():
    assert details(base, vin_plus_u2_5)["nets"] == [{"name": "VIN", "change": "changed", "gains": [["U2", "2"]], "loses": []}]
    new_net = board_text(extra=[fp("R5", "1k", 120, 100, nets={"1": "FB", "2": "FB"})])
    added = {"name": "FB", "change": "added", "gains": [["R5", "1"], ["R5", "2"]], "loses": []}
    assert details(base, new_net)["nets"] == [added]
    gone = {"name": "FB", "change": "removed", "gains": [], "loses": [["R5", "1"], ["R5", "2"]]}
    assert details(new_net, base)["nets"] == [gone]


def test_details_say_a_renamed_net_only_when_its_pins_changed():
    assert details(base, renamed_vin)["nets"] == []
    renamed_and_grown = board_text(rename="VBUS", vin={"a": "1", "b": "2"})
    assert details(base, renamed_and_grown)["nets"] == [
        {"name": "VBUS", "was": "VIN", "change": "changed", "gains": [["U2", "2"]], "loses": []}]


def test_details_agree_with_the_circuit_lines():
    lines = changes(base, with_r5)["circuit"]
    assert [n["name"] for n in details(base, with_r5)["nets"]] == ["OUT"] and "net OUT gains R5.1" in lines


def test_details_are_cut(monkeypatch):
    monkeypatch.setattr("pino_kernel.diff.MOST_DETAILS", 1)
    monkeypatch.setattr("pino_kernel.diff.MOST_DETAIL_PINS", 1)
    found = details(base, board_text(r1=(101, 100), r2_rot=90, extra=[fp("R5", "1k", 120, 100, nets={"1": "FB", "2": "FB"})]))
    assert len(found["moved"]) == 1 and found["nets"][0]["gains"] == [["R5", "1"]] and found["truncated"] is True


def test_same_board_no_changes():
    assert changes(base, base) == {"circuit": [], "layout": []}
    assert circuit(base)["nets"]["GND"] == [["R1", "2"], ["R3", "2"]] and layout(base)["parts"]["R2"][2] == 0
