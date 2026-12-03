"""A worked example to start a board from: a two-pin power header, and an LED that says the 5 V is there.

board.py says the parts, their nets and where things stand. It is built on every save.
"""

from pino import Board

# outline=(width, height) in mm; a shape of its own goes in a file beside this one, outline="outline.json".
b = Board("board", layers=2, outline=(30, 20))

power = b.block("power", "Power in and its light")
j1 = power.path("J1", "Connector_Generic:Conn_01x02", "5V in",
                footprint="Connector_PinHeader_2.54mm:PinHeader_1x02_P2.54mm_Vertical", hand_fit=True)
r1 = power.path("R1", "Device:R", "1k", footprint="Resistor_SMD:R_0402_1005Metric", lcsc="C11702")
d1 = power.shunt("D1", "Device:LED", "red", footprint="LED_SMD:LED_0603_1608Metric", lcsc="C2286")

b.supply("+5V", j1[1], r1[1], external=True)
b.net("LED_A", r1[2], d1["A"])
b.gnd(j1[2], d1["K"], external=True)

b.place(j1, edge="left", center=True)
b.zone("GND", layer="B.Cu")
