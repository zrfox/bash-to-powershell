import assert from "node:assert/strict";
import test from "node:test";

import { parse, render, renderWithNotes } from "../src/translator/index.js";
import { separatorRequirement } from "../src/translator/separators.js";

/* ------------------------------------------------- PowerShell 7 caveats */

test("&& and || are marked as PowerShell 7 only", () => {
    for (const id of ["and-then", "or-else"]) {
        const requirement = separatorRequirement(id, "powershell");
        assert.equal(requirement.minVersion, "7");
        assert.match(requirement.note, /PowerShell 7/);
    }
    // Everything else runs on 5.1 as well, and the other shells have no such
    // requirement at all.
    assert.equal(separatorRequirement("sequence", "powershell"), null);
    assert.equal(separatorRequirement("and-then", "bash"), null);
    assert.equal(separatorRequirement("and-then", "cmd"), null);
});

test("a window that writes && says so, and only then", () => {
    const withAnd = renderWithNotes(parse("ls && pwd", "bash"), "powershell");
    assert.equal(withAnd.text, "Get-ChildItem && Get-Location");
    assert.equal(withAnd.notes.length, 1);
    assert.equal(withAnd.notes[0].id, "and-then");

    assert.deepEqual(renderWithNotes(parse("ls; pwd", "bash"), "powershell").notes, []);
    assert.deepEqual(renderWithNotes(parse("ls && pwd", "bash"), "cmd").notes, []);
    assert.deepEqual(renderWithNotes(parse("ls && pwd", "bash"), "bash").notes, []);
    // The separator was dropped with the segment that said nothing, so there
    // is nothing to warn about.
    assert.deepEqual(renderWithNotes(parse("foo -x && pwd", "bash"), "powershell").notes, []);
});

test("each requirement is reported once per window", () => {
    const { notes } = renderWithNotes(parse("ls && pwd && cd x || ls", "bash"), "powershell");
    assert.deepEqual(notes.map(note => note.id), ["and-then", "or-else"]);
});

test("renderWithNotes writes the same text as render", () => {
    for (const [input, from] of [["ls && pwd", "bash"], ["dir & cd x", "cmd"], ["", "bash"]]) {
        const parsed = parse(input, from);
        for (const target of ["bash", "powershell", "cmd"]) {
            assert.equal(renderWithNotes(parsed, target).text, render(parsed, target));
        }
    }
});

