#!/usr/bin/env python3
"""Two local changes to Google's example agent extension, for modelling in 3DCraft.

    patch-agent.py <the extension's checkout>

1. A tool call runs once. Its content script has no guard against being in a
   document twice, and its background script injects it into open tabs on
   install while a tab that is loading gets the manifest's copy too. Each copy
   then answers EXECUTE_TOOL, so every tool call runs twice (seen 2026-12-08 at
   commit e97088f: one file.new, two documents). The newest copy answers; older
   ones stand down. Reported: GoogleChromeLabs/webmcp-extension#110.

2. It asks "Keep going?" after ASK_AFTER rounds of tool calls instead of 10.
   A part takes ten to twenty rounds, so the question came in the middle of
   every one. It still stops at 100.
"""
import pathlib
import sys

ASK_AFTER = 40

root = pathlib.Path(sys.argv[1])


def patch(path, mark, edits, what):
    source = path.read_text()
    if mark in source:
        return
    for old, new in edits:
        if source.count(old) != 1:
            sys.exit(f"patch-agent: {path.name} changed upstream; check whether this is still needed: {what}")
        source = source.replace(old, new)
    path.write_text(source)
    print(f"patch-agent: {what}")


listener = "chrome.runtime.onMessage.addListener((message: ContentMessage, _sender, reply) => {\n"
patch(
    root / "extension/content.ts",
    "webmcpContentCopy",
    [
        (
            "export {};\n",
            "export {};\n"
            "\n// 3dcraft-webmcp: one answering copy per document (scripts/patch-agent.py).\n"
            "const copies = globalThis as { webmcpContentCopy?: number };\n"
            "const thisCopy = (copies.webmcpContentCopy = (copies.webmcpContentCopy ?? 0) + 1);\n",
        ),
        (listener, listener + "  if (copies.webmcpContentCopy !== thisCopy) return;\n"),
    ],
    "a tool call runs once per document",
)
patch(
    root / "extension/sidepanel/services/toolRoundLimits.ts",
    "3dcraft-webmcp",
    [
        (
            "Object.freeze({ askAfter: 10, max: 100 });",
            f"Object.freeze({{ askAfter: {ASK_AFTER}, max: 100 }}); // 3dcraft-webmcp: 10 upstream (scripts/patch-agent.py)",
        )
    ],
    f"asks to keep going after {ASK_AFTER} rounds",
)
