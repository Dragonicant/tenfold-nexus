#!/usr/bin/env python3
"""
Rebuilds /home/claude/harness.js from the REAL battle-prototype.jsx source.
This is not a reimplementation -- it extracts the actual data tables and the
actual resolveTurn() function body verbatim, so tests run against exactly what
ships. Re-run this after ANY edit to battle-prototype.jsx, before testing.

Usage: python3 build_harness.py
"""
import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
SRC = REPO_ROOT / "game" / "battle-prototype.jsx"
OUT = REPO_ROOT / "game" / "harness.js"


def find_matching_brace_end(lines, start_idx):
    """Given the line where a function/block's opening `{` first appears,
    return the index of the line containing the matching closing `}`."""
    depth = 0
    started = False
    for i in range(start_idx, len(lines)):
        depth += lines[i].count("{") - lines[i].count("}")
        if depth > 0:
            started = True
        if started and depth == 0:
            return i
    raise ValueError(f"No matching closing brace found starting at line {start_idx+1}")


def find_line(lines, pattern):
    for i, l in enumerate(lines):
        if re.search(pattern, l):
            return i
    raise ValueError(f"Pattern not found: {pattern}")


def main():
    with open(SRC, encoding="utf-8") as f:
        lines = f.readlines()

    # 1. Data tables + top-level pure helpers + the AI reasoning engine: from just after the
    #    import block through everywhere right up to the component definition. This covers
    #    manaCostOf/canAfford/computeTurnSpeed/resolveAttack (moved to module level so the AI's
    #    scoring engine can call the real damage formula directly) and the AI functions
    #    themselves (initAiKnowledge, updateBootsBelief, updateAbilityKnowledge, scoreOneMove,
    #    scoreSwitch, scoreForcedSwitchCandidate, scoreAiCandidates) -- all pure, all testable
    #    the same way as everything else.
    import_lines = [i for i, l in enumerate(lines) if l.startswith("import ")]
    data_start = max(import_lines) + 1

    component_start = find_line(lines, r'^export default function BattlePrototype\(')
    data_end = component_start - 1
    while not lines[data_end].strip():
        data_end -= 1

    data_block = "".join(lines[data_start:data_end + 1])

    # 2. resolveSinglePairTurn itself, verbatim -- already a pure function (params in,
    #    {left, right, turnLog, winner, leftFirst, orderWasPriorityDetermined} out) after the
    #    switching refactor, so no mechanical rewriting is needed anymore. Renamed to
    #    resolveTurnHarness in the output so every existing test/tool built against that name
    #    keeps working unchanged.
    resolveturn_start = find_line(lines, r'^\s*function resolveSinglePairTurn\(')
    resolveturn_end = find_matching_brace_end(lines, resolveturn_start)
    body = "".join(lines[resolveturn_start:resolveturn_end + 1])
    body = body.replace("function resolveSinglePairTurn(", "function resolveTurnHarness(", 1)

    full = (
        data_block + "\n" + body +
        "\nmodule.exports = { makeFighter, abilityOptions, resolveTurnHarness, resolveAttack, "
        "computeTurnSpeed, canAfford, manaCostOf, "
        "initAiKnowledge, updateBootsBelief, updateAbilityKnowledge, scoreOneMove, scoreSwitch, "
        "scoreForcedSwitchCandidate, scoreAiCandidates, "
        "computeBalancedCores, bestDefensiveCompletion, PLAYSTYLES, randomTeam, classOfAffinity, "
        "randomSetupSlotForAffWithPlaystyle, weightedChoice, "
        "CLASSES, BASICS, CLASS_ABILITIES, GENERIC_ABILITIES, SIGNATURES, SPECIALS, BOOTS };\n"
    )

    open_b, close_b = full.count("{"), full.count("}")
    if open_b != close_b:
        raise ValueError(f"Brace mismatch after extraction: {{={open_b} }}={close_b} -- extraction boundaries likely wrong, inspect manually")

    with open(OUT, "w", encoding="utf-8") as f:
        f.write(full)

    print(f"Wrote {OUT} ({len(full.splitlines())} lines). Brace balance OK ({open_b}={close_b}).")


if __name__ == "__main__":
    main()
