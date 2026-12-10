# -*- coding: utf-8 -*-
"""校验 markdown 代码围栏是否配对（按行首 ``` 计，避免被 shell 转义影响）。"""
import sys

FENCE = chr(96) * 3

for p in sys.argv[1:]:
    lines = open(p, encoding="utf-8").read().split("\n")
    opens = [i + 1 for i, ln in enumerate(lines) if ln.lstrip().startswith(FENCE)]
    print("%s: 围栏行 %d 个 -> %s" % (p, len(opens), "配对 OK" if len(opens) % 2 == 0 else "不配对!"))
    for i in opens:
        print("   line %d: %s" % (i, lines[i - 1][:40]))
