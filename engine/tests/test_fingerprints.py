"""What a release's manifest says of its circuit and files, for stage 7 to number releases by."""

import copy
import json

from helpers import small_board
from pino_kernel.release.fingerprints import circuit_fingerprint, circuit_summary, fab_fingerprint


def circuit():
    c = small_board().to_circuit()
    c.part("R1").lcsc = "C900001"
    return c


def renamed_net(c):
    c = copy.deepcopy(c)
    next(n for n in c.nets if n.name == "STATUS").name = "LED_CTRL"
    return c


def test_net_rename_is_not_a_circuit_change(fixture_libs):
    c = circuit()
    assert circuit_fingerprint(circuit_summary(renamed_net(c))) == circuit_fingerprint(circuit_summary(c))


def test_summary_holds_what_the_fab_builds(fixture_libs):
    s = circuit_summary(circuit())
    assert s["parts"]["R1"] == ["10k", "pino_test:R_0603", "C900001", False, False]
    assert ["R1.1", "U2.2"] in s["nets"] or any("R1.1" in n for n in s["nets"])
    assert s["nets"] == sorted(s["nets"]) and json.loads(json.dumps(s)) == s





def test_a_value_changes_the_circuit_and_a_file_the_fab_fingerprint(fixture_libs):
    c = circuit()
    other = copy.deepcopy(c)
    other.part("R1").value = "4.7k"
    assert circuit_fingerprint(circuit_summary(other)) != circuit_fingerprint(circuit_summary(c))
    assert fab_fingerprint({"a": b"1", "b": b"2"}) == fab_fingerprint({"b": b"2", "a": b"1"})
    assert fab_fingerprint({"a": b"1"}) != fab_fingerprint({"a": b"2"}) != fab_fingerprint({"b": b"2"})
