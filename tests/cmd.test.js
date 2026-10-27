import assert from "node:assert/strict";
import test from "node:test";

import { parse, render, translate, WRITTEN_PLACEHOLDER } from "../src/translator/index.js";

const check = (from, to, input, expected) => {
    test(`[${from} -> ${to}] ${input}`, () => {
        assert.equal(translate(input, from, to), expected);
    });
};

/* ------------------------------------------------------------ into CMD */

const TO_CMD = [
    ["bash", "ls", "dir"],
    ["bash", "ls -a", "dir /a"],
    ["bash", "ls -R", "dir /s"],
    ["bash", "ls -t", "dir /o-d"],
    ["bash", "ls -la", "dir <no cmd equivalent: long-format> /a"],
    ["bash", "ls -r", "dir <no cmd equivalent: reverse-order>"],
    ["powershell", "Get-ChildItem -Directory", "dir /ad"],
    ["powershell", "Get-ChildItem -File -Recurse", "dir /a-d /s"],
    ["bash", "cd projects", "cd projects"],
    ["powershell", "Set-Location ..", "cd .."],
    ["bash", "cp a b", "copy a b"],
    ["bash", "cp -i -f a b", "copy /-y /y a b"],
    ["bash", "cp -r src dst", "copy <no cmd equivalent: recursive> src dst"],
    ["bash", "cp -v a b", "copy <no cmd equivalent: verbose> a b"],
    ["bash", "mv -i a b", "move /-y a b"],
    ["powershell", "Move-Item -Force a b", "move /y a b"],
    ["bash", "rm notes.txt", "del notes.txt"],
    ["bash", "rm -i notes.txt", "del /p notes.txt"],
    ["bash", "rm -f notes.txt", "del /f notes.txt"],
    ["bash", "rm -r build", "del <no cmd equivalent: recursive> build"],
    ["bash", "cat notes.txt", "type notes.txt"],
    ["bash", "cat -n notes.txt", "type <no cmd equivalent: number-lines> notes.txt"],
    ["bash", "grep -i -n TODO file.txt", "findstr /i /n TODO file.txt"],
    ["bash", "grep -r -v x", "findstr /s /v x"],
    ["bash", "grep -c x", "findstr <no cmd equivalent: count> x"],
    ["bash", "mkdir logs", "mkdir logs"],
    ["bash", "echo hi", "echo hi"],
    ["bash", "clear", "cls"],
    ["powershell", "Clear-Host", "cls"],
    ["bash", "sort -r -u", "sort /r /unique"],
    ["powershell", "Sort-Object -Descending", "sort /r"],
    ["bash", "ps", "tasklist"],
    ["bash", "ps -f", "tasklist /v"],
    ["bash", "man ls", "help ls"],
    ["powershell", "Get-Help dir", "help dir"],
    // No CMD command of their own.
    ["bash", "pwd", "<no cmd equivalent: print-working-directory>"],
    ["bash", "wc -l", "<no cmd equivalent: count-lines> <no cmd equivalent: count-lines-only>"],
    // Separators and arguments behave as they do between the other shells.
    ["bash", "ls -a | grep -i x", "dir /a | findstr /i x"],
    ["bash", "cd logs && ls -z", "cd logs && dir <unknown flag: -z>"],
    ["bash", "foo -x", ""],
];

for (const [from, input, expected] of TO_CMD) check(from, "cmd", input, expected);

/* ----------------------------------------------------------- out of CMD */

const FROM_CMD = [
    ["dir", "ls", "Get-ChildItem"],
    ["dir /a /s", "ls -a -R", "Get-ChildItem -Force -Recurse"],
    ["dir /o-d", "ls -t", "Get-ChildItem <no powershell equivalent: sort-time>"],
    ["dir /o:-d", "ls -t", "Get-ChildItem <no powershell equivalent: sort-time>"],
    ["dir /ad", "ls <no bash equivalent: directories-only>", "Get-ChildItem -Directory"],
    ["dir /a:-d", "ls <no bash equivalent: files-only>", "Get-ChildItem -File"],
    ["cd projects", "cd projects", "Set-Location projects"],
    ["chdir ..", "cd ..", "Set-Location .."],
    ["copy /y a b", "cp -f a b", "Copy-Item -Force a b"],
    ["move /-y a b", "mv -i a b", "Move-Item <no powershell equivalent: interactive> a b"],
    ["del /p /f notes.txt", "rm -i -f notes.txt", "Remove-Item <no powershell equivalent: interactive> -Force notes.txt"],
    ["erase notes.txt", "rm notes.txt", "Remove-Item notes.txt"],
    ["type notes.txt", "cat notes.txt", "Get-Content notes.txt"],
    ["findstr /i /s /n /v x", "grep -i -r -n -v x", null],
    ["md logs", "mkdir logs", "mkdir logs"],
    ["cls", "clear", "Clear-Host"],
    ["sort /r /unique", "sort -r -u", "Sort-Object -Descending -Unique"],
    ["tasklist /v", "ps -f", "Get-Process <no powershell equivalent: full-format>"],
    ["help dir", "man dir", "Get-Help dir"],
    // CMD folds case, for commands and switches alike.
    ["DIR /S", "ls -R", "Get-ChildItem -Recurse"],
    ["Del /P x", "rm -i x", "Remove-Item <no powershell equivalent: interactive> x"],
    // A switch the command does not define, here or in the other shells' spelling.
    ["dir /z", "ls <unknown flag: /z>", "Get-ChildItem <unknown flag: /z>"],
    ["dir -a", "ls <unknown flag: -a>", "Get-ChildItem <unknown flag: -a>"],
    ["del /s build", "rm <unknown flag: /s> build", "Remove-Item <unknown flag: /s> build"],
    // Not CMD commands.
    ["ls -a", "", ""],
    ["pwd", "", ""],
];

for (const [input, bash, powershell] of FROM_CMD) {
    check("cmd", "bash", input, bash);
    if (powershell !== null) check("cmd", "powershell", input, powershell);
}

/* ----------------------------------------------------------- three ways */

test("one parse feeds all three windows", () => {
    const parsed = parse("rm -i -f notes.txt | sort -r", "bash");
    assert.equal(render(parsed, "bash"), "rm -i -f notes.txt | sort -r");
    assert.equal(
        render(parsed, "powershell"),
        "Remove-Item <no powershell equivalent: interactive> -Force notes.txt | Sort-Object -Descending",
    );
    assert.equal(render(parsed, "cmd"), "del /p /f notes.txt | sort /r");
});

test("what CMD cannot say comes back whole from a CMD window", () => {
    for (const [shell, input] of [
        ["bash", "pwd"],
        ["bash", "pwd -P"],
        ["bash", "cat notes.txt | wc -l"],
        ["bash", "rm -r -f build"],
        ["bash", "ls -l -a -t"],
        ["powershell", "Get-Location"],
        ["powershell", "Get-Content -Tail 5 log.txt | Measure-Object -Line"],
    ]) {
        const inCmd = translate(input, shell, "cmd");
        assert.match(inCmd, /<no cmd equivalent: /, input);
        assert.equal(translate(inCmd, "cmd", shell), input);
    }
});

test("a placeholder in a CMD window is translated for each of the other two", () => {
    const parsed = parse("<no cmd equivalent: count-lines> <no cmd equivalent: count-bytes> x", "cmd");
    assert.equal(render(parsed, "bash"), "wc -c x");
    assert.equal(render(parsed, "powershell"), "Measure-Object <no powershell equivalent: count-bytes> x");
    // A flag id where a command is expected is not a command.
    assert.equal(translate("<no cmd equivalent: interactive> x", "cmd", "bash"), "");
});

test("CMD placeholders are written placeholders", () => {
    const output = translate("pwd -P | wc -lz", "bash", "cmd");
    const written = output.match(/<[^<>]*>/g);
    assert.equal(written.length, 4, output);
    for (const placeholder of written) assert.match(placeholder, WRITTEN_PLACEHOLDER);
});

/* ------------------------------------------- a prefix alone is not a flag */

test("a lone hyphen is passed through instead of reported as an unknown flag", () => {
    assert.equal(translate("ls -", "bash", "powershell"), "Get-ChildItem -");
    assert.equal(translate("cd -", "bash", "powershell"), "Set-Location -");
    assert.equal(translate("rm -- notes.txt", "bash", "powershell"), "Remove-Item -- notes.txt");
    assert.equal(translate("Get-ChildItem -", "powershell", "bash"), "ls -");
    assert.equal(translate("cat -", "bash", "cmd"), "type -");
});

test("the same goes for CMD's own prefix", () => {
    assert.equal(translate("dir /", "cmd", "bash"), "ls /");
    assert.equal(translate("dir -", "cmd", "powershell"), "Get-ChildItem -");
});

test("a flag the command does not define is still reported", () => {
    assert.equal(translate("ls -z", "bash", "powershell"), "Get-ChildItem <unknown flag: -z>");
    assert.equal(translate("ls --a", "bash", "powershell"), "Get-ChildItem <unknown flag: --a>");
    assert.equal(translate("Get-ChildItem -x", "powershell", "cmd"), "dir <unknown flag: -x>");
});
