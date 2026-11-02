import assert from "node:assert/strict";
import test from "node:test";

import { parse, render, translate } from "../src/translator/index.js";
import {
    getSeparatorToken,
    isSeparatorId,
    lookupSeparatorId,
    separatorSpellingsOf,
} from "../src/translator/separators.js";

/* ------------------------------------------------------------- the table */

test("each shell has its own spelling of a separator", () => {
    assert.equal(getSeparatorToken("sequence", "bash"), ";");
    assert.equal(getSeparatorToken("sequence", "powershell"), ";");
    assert.equal(getSeparatorToken("sequence", "cmd"), "&");
    assert.equal(getSeparatorToken("pipe", "cmd"), "|");
    // CMD has no background separator, and no spelling is invented for it.
    assert.equal(getSeparatorToken("background", "cmd"), null);
    assert.equal(getSeparatorToken("background", "bash"), "&");
});

test("a spelling resolves to an id inside its own shell only", () => {
    assert.equal(lookupSeparatorId(";", "bash"), "sequence");
    assert.equal(lookupSeparatorId("&", "bash"), "background");
    assert.equal(lookupSeparatorId("&", "cmd"), "sequence");
    // `;` is not a separator in CMD at all.
    assert.equal(lookupSeparatorId(";", "cmd"), null);
    assert.equal(lookupSeparatorId("\n", "cmd"), "newline");
    assert.ok(isSeparatorId("pipe"));
    assert.ok(!isSeparatorId("recursive"));
});

test("the tokenizer only splits on the source shell's separators", () => {
    assert.ok(separatorSpellingsOf("bash").includes(";"));
    assert.ok(!separatorSpellingsOf("cmd").includes(";"));
    // Longest first, so `&&` is never read as two `&`.
    assert.ok(separatorSpellingsOf("cmd").indexOf("&&") < separatorSpellingsOf("cmd").indexOf("&"));
});

/* --------------------------------------------------------- translation */

const check = (from, to, input, expected) => {
    test(`[${from} -> ${to}] ${JSON.stringify(input)}`, () => {
        assert.equal(translate(input, from, to), expected);
    });
};

check("bash", "cmd", "ls; cd x", "dir & cd x");
check("bash", "powershell", "ls; cd x", "Get-ChildItem; Set-Location x");
check("cmd", "bash", "dir & cd x", "ls; cd x");
check("cmd", "powershell", "dir & cd x", "Get-ChildItem; Set-Location x");
check("powershell", "cmd", "Get-ChildItem; Set-Location x", "dir & cd x");
// A CMD `;` is an ordinary argument, not a separator - and stays one.
check("cmd", "bash", "echo a;b", 'echo "a;b"');
// The separators the three shells share are written the same way everywhere.
check("bash", "cmd", "ls -a | grep -i x && cd y || pwd",
    "dir /a | findstr /i x && cd y || <no cmd equivalent: print-working-directory>");
check("bash", "cmd", "ls\ncd x", "dir\ncd x");

/* ------------------------------------------------- background in CMD */

check("bash", "powershell", "ls &", "Get-ChildItem &");
check("bash", "cmd", "ls &", "dir <no cmd equivalent: background>");
check("bash", "cmd", "ls & cd x", "dir <no cmd equivalent: background> cd x");
check("cmd", "bash", "dir <no cmd equivalent: background>", "ls &");

test("one parse writes each window its own separator", () => {
    const parsed = parse("rm -f a; ls -a", "bash");
    assert.equal(render(parsed, "bash"), "rm -f a; ls -a");
    assert.equal(render(parsed, "powershell"), "Remove-Item -Force a; Get-ChildItem -Force");
    assert.equal(render(parsed, "cmd"), "del /f a & dir /a");
});

test("a separator next to a segment with nothing to say is still dropped", () => {
    assert.equal(translate("foo -x; ls -a", "bash", "cmd"), "dir /a");
    assert.equal(translate("ls -a; foo -x", "bash", "cmd"), "dir /a");
});
