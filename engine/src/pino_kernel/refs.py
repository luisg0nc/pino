"""How a net is named inside MOLDA's refs: `<item>/net:<name>`, the item being the board's folder.

A ref's rest holds no white space, and in pino no `/`, so those and `%`, which writes them, are percent-encoded. Nothing
else is changed or replaced, so two nets never share a ref and each ref leads back to its own net. The toolkit's
TypeScript says it again (main/refs.ts), and both are held to test/fixtures/net-refs.json.
"""

from __future__ import annotations

import re

from .circuit import Circuit
from .findings import At, Finding

# The most characters of a whole ref: the app's rule.
MAX_REF = 200
# What the app takes for white space in a ref (JavaScript's \s), which is not what str.isspace takes, and `/` and `%`.
_ENCODED = re.compile("[%/\t\n\u000b\u000c\r    -     　﻿]")


def net_rest(name: str) -> str:
    """The rest of the ref of the net of this name: `net:<name>`, encoded."""
    return "net:" + _ENCODED.sub(lambda m: "".join(f"%{byte:02X}" for byte in m.group().encode("utf-8")), name)


def long_net_findings(board: str, circuit: Circuit) -> list[Finding]:
    """A warning for each net whose ref is too long. Its ref is never cut: it has none."""
    out = []
    for net in circuit.nets:
        length = len(f"{board}/{net_rest(net.name)}")
        if length > MAX_REF:
            out.append(Finding("kernel", "net_ref_too_long", "warning",
                               f"net {net.name} has no ref, so it cannot be picked or named: its ref would be {length} "
                               f"characters, and a ref holds {MAX_REF} at most. Give the net a shorter name.",
                               At("source", file="board.py", line=net.line), nets=(net.name,)))
    return out
