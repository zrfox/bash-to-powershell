import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "../src/translator/index.js";
import { windowView } from "../src/utils/windowView.js";

const view = (text, typedIn, shell, isSource) =>
    windowView({ shell, text, parsedLine: parse(text, typedIn), isSource });

test("the window the text was typed in shows it exactly as typed, with no notes", () => {
    // Not a command the dictionary knows: a translation would be empty.
    assert.deepEqual(view("foo -x", "bash", "bash", true), { value: "foo -x", notes: [] });
    // `&&` is flagged for PowerShell, but this is the user's own text.
    assert.deepEqual(view("cd a && ls", "powershell", "powershell", true), { value: "cd a && ls", notes: [] });
});

test("every other window shows the tree written in its own shell", () => {
    assert.equal(view("ls -R", "bash", "powershell", false).value, "Get-ChildItem -Recurse");
    assert.equal(view("Get-ChildItem -Recurse", "powershell", "bash", false).value, "ls -R");
    assert.equal(view("foo -x", "bash", "powershell", false).value, "");
});

test("the caveats of a translated line come with it", () => {
    const { value, notes } = view("cd a && ls", "bash", "powershell", false);
    assert.equal(value, "Set-Location a && Get-ChildItem");
    assert.deepEqual(notes.map(note => note.id), ["and-then"]);
    assert.equal(view("cd a && ls", "bash", "cmd", false).notes.length, 0);
});

test("before anyone has typed no window is the source and every window is empty", () => {
    for (const shell of ["bash", "powershell", "cmd"]) {
        assert.deepEqual(view("", "bash", shell, false), { value: "", notes: [] });
    }
});
