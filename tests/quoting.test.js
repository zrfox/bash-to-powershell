import assert from "node:assert/strict";
import test from "node:test";

import { translate } from "../src/translator/index.js";
import { needsQuoting } from "../src/translator/separators.js";

/* ------------------------------------------------ text that is not syntax */

test("needsQuoting asks the shell, not the character", () => {
    assert.ok(needsQuoting("a;b", "bash"));
    assert.ok(needsQuoting("a;b", "powershell"));
    assert.ok(!needsQuoting("a;b", "cmd"));
    assert.ok(needsQuoting("a&b", "cmd"));
    assert.ok(!needsQuoting("plain.txt", "bash"));
});

test("a separator that is plain text in one shell is quoted in the others", () => {
    assert.equal(translate("echo a;b", "cmd", "bash"), 'echo "a;b"');
    assert.equal(translate("echo a;b", "cmd", "powershell"), 'Write-Output "a;b"');
    assert.equal(translate("echo a;b", "cmd", "cmd"), "echo a;b");
    // The other direction too: `&` is a separator in CMD.
    assert.equal(translate("echo 'a&b'", "bash", "cmd"), 'echo "a&b"');
});

test("the quotes this tool adds do not pile up", () => {
    let text = "echo a;b";
    for (const [from, to, expected] of [
        ["cmd", "bash", 'echo "a;b"'],
        ["bash", "powershell", 'Write-Output "a;b"'],
        ["powershell", "cmd", "echo a;b"],
        ["cmd", "bash", 'echo "a;b"'],
    ]) {
        text = translate(text, from, to);
        assert.equal(text, expected);
    }
});

test("quotes the user typed around ordinary text are left alone", () => {
    assert.equal(translate('grep "foo bar" f', "bash", "powershell"), 'Select-String "foo bar" f');
    // CMD has no single quotes, so the argument is re-quoted, not copied.
    assert.equal(translate("grep 'foo bar' f", "bash", "cmd"), 'findstr "foo bar" f');
    assert.equal(translate('echo "a b"', "bash", "cmd"), 'echo "a b"');
});

test("an argument that already carries quotes is not quoted again", () => {
    assert.equal(translate('echo "a;b"', "bash", "powershell"), 'Write-Output "a;b"');
    // Single quotes are kept as they are; they do the job in both shells.
    assert.equal(translate("echo 'a;b'", "bash", "powershell"), "Write-Output 'a;b'");
});

test("quoting leaves commands, flags and placeholders alone", () => {
    assert.equal(translate("dir /a & cd x", "cmd", "bash"), "ls -a; cd x");
    assert.equal(translate("ls &", "bash", "cmd"), "dir <no cmd equivalent: background>");
});
