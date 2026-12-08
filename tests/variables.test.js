import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import variables from "../src/data/variables.json" with { type: "json" };
import languages from "../src/data/languages.json" with { type: "json" };
import { parse, render, renderWithNotes, translate } from "../src/translator/index.js";
import { ITEM_SEGMENT } from "../src/translator/parser.js";
import { decodeWord, encodeWord, percentsIn, textPercentsIn } from "../src/translator/words.js";
import {
    getVariableName,
    isAutomaticVariable,
    lookupVariableId,
    variableSyntaxOf,
} from "../src/translator/variables.js";

const check = (from, to, input, expected) => {
    test(`[${from} -> ${to}] ${JSON.stringify(input)}`, () => {
        assert.equal(translate(input, from, to), expected);
    });
};

const args = (input, shell) => parse(input, shell).items.find(item => item.type === ITEM_SEGMENT).nodes.slice(1);

/* ------------------------------------------------------ `$` is text in CMD */

// A `$` means nothing to CMD, so it must not turn into an expansion elsewhere.
check("cmd", "bash", "echo $HOME", "echo '$HOME'");
check("cmd", "powershell", "echo $HOME", "Write-Output '$HOME'");
check("cmd", "cmd", "echo $HOME", "echo $HOME");
check("cmd", "bash", "echo $HOME costs $5", "echo '$HOME' costs '$5'");
check("cmd", "powershell", "echo $env:PATH", "Write-Output '$env:PATH'");
check("cmd", "bash", 'echo "$HOME"', "echo '$HOME'");
check("cmd", "bash", "echo cost$", "echo 'cost$'");
check("cmd", "bash", "cd $HOME", "cd '$HOME'");

// ... and the other way: quoted or escaped `$` is text in bash and PowerShell,
// which CMD needs no quotes for.
check("bash", "cmd", "echo '$HOME'", "echo $HOME");
check("bash", "cmd", "echo \\$HOME", "echo $HOME");
check("bash", "cmd", 'echo "\\$HOME"', "echo $HOME");
check("bash", "powershell", "echo '$HOME'", "Write-Output '$HOME'");
check("bash", "powershell", 'echo "\\$HOME"', "Write-Output '$HOME'");
check("powershell", "cmd", "Write-Output '$HOME'", "echo $HOME");
check("powershell", "bash", "Write-Output '$HOME'", "echo '$HOME'");
check("powershell", "bash", 'Write-Output "`$HOME"', "echo '$HOME'");

/* ------------------------------------- `$` is a variable in bash and PowerShell */

check("bash", "cmd", "echo $PATH", "echo %PATH%");
check("bash", "powershell", "echo $PATH", "Write-Output $env:PATH");
check("powershell", "cmd", "Write-Output $env:PATH", "echo %PATH%");
check("powershell", "bash", "Write-Output $env:PATH", "echo $PATH");
check("bash", "cmd", "echo ${PATH}", "echo %PATH%");
check("bash", "cmd", 'echo "$PATH"', 'echo "%PATH%"');

/* ------------------------------------------- `%` is a variable in CMD only */

check("cmd", "bash", "echo %PATH%", "echo $PATH");
check("cmd", "powershell", "echo %PATH%", "Write-Output $env:PATH");
check("cmd", "bash", "echo %FOO%", "echo $FOO");
check("cmd", "powershell", "echo %FOO%", "Write-Output $env:FOO");
check("cmd", "cmd", "echo %PATH%", "echo %PATH%");
check("cmd", "bash", "echo %FOO%bar", "echo ${FOO}bar");
check("cmd", "bash", 'echo "%USERNAME% at %COMPUTERNAME%"', 'echo "$USER at $HOSTNAME"');
check("cmd", "powershell", 'echo "%USERNAME% at %COMPUTERNAME%"', 'Write-Output "$env:USERNAME at $env:COMPUTERNAME"');

// A `%` on its own is text, in every shell.
check("cmd", "bash", "echo 100% sure", "echo 100% sure");
check("cmd", "powershell", "echo 100% sure", "Write-Output 100% sure");
check("bash", "cmd", "echo 100% sure", "echo 100% sure");

/* ----------------------------- a `%` that is text in bash/PowerShell, in CMD */

// Quotes do not stop CMD expanding `%NAME%`, so text that looks like a
// variable is written with the escape character instead.
check("bash", "cmd", "echo '%PATH%'", "echo ^%PATH^%");
check("powershell", "cmd", "Write-Output '%PATH%'", "echo ^%PATH^%");
check("bash", "powershell", "echo '%PATH%'", "Write-Output '%PATH%'");
check("bash", "cmd", "echo 50% $USER", "echo 50^% %USERNAME%");
// The whole line counts, `&&` and all, because CMD pairs percent signs across it...
check("bash", "cmd", "echo 50% && echo $USER", "echo 50^% && echo %USERNAME%");
// ... but a new line is a new line.
check("bash", "cmd", "echo 50%\necho $USER", "echo 50%\necho %USERNAME%");
// Inside quotes a caret is literal, so the `%` steps out of them.
check("bash", "cmd", 'echo "100% of $PATH"', 'echo "100"^%" of %PATH%"');

/* ------------------------------------------- known names, every direction */

// [id, bash, cmd, powershell]
const KNOWN = [
    ["home", "$HOME", "%USERPROFILE%", "$HOME"],
    ["user", "$USER", "%USERNAME%", "$env:USERNAME"],
    ["hostname", "$HOSTNAME", "%COMPUTERNAME%", "$env:COMPUTERNAME"],
    ["working-directory", "$PWD", "%CD%", "$PWD"],
    ["temp-directory", "$TMPDIR", "%TEMP%", "$env:TEMP"],
    ["path", "$PATH", "%PATH%", "$env:PATH"],
    ["shell", "$SHELL", "%COMSPEC%", "$env:COMSPEC"],
];

for (const [id, bash, cmd, powershell] of KNOWN) {
    const written = { bash: `echo ${bash}`, cmd: `echo ${cmd}`, powershell: `Write-Output ${powershell}` };
    for (const from of ["bash", "cmd", "powershell"]) {
        for (const to of ["bash", "cmd", "powershell"]) {
            check(from, to, written[from], written[to]);
        }
    }
    test(`${id} is in variables.json for all three shells`, () => {
        assert.ok(variables.some(variable => variable.id === id));
    });
}

check("bash", "cmd", "echo $LOGNAME", "echo %USERNAME%");
check("cmd", "bash", "echo %TMP%", "echo $TMPDIR");
check("powershell", "bash", "echo $env:USERPROFILE", "echo $HOME");
check("powershell", "bash", "echo $env:USER", "echo $USER");
check("powershell", "cmd", "echo ${env:HOME}", "echo %USERPROFILE%");
check("powershell", "bash", "echo $HOME", "echo $HOME");
// `cd $HOME` is the spelling the page has always produced.
check("bash", "powershell", "cd $HOME", "Set-Location $HOME");

test("CMD and PowerShell fold case in names, bash does not", () => {
    assert.equal(translate("echo %userprofile%", "cmd", "bash"), "echo $HOME");
    assert.equal(translate("echo %UserName%", "cmd", "bash"), "echo $USER");
    assert.equal(translate("echo $env:username", "powershell", "bash"), "echo $USER");
    assert.equal(translate("echo $home", "bash", "cmd"), "echo %home%");
    assert.equal(translate("echo $Home", "bash", "powershell"), "Write-Output $env:Home");
});

/* -------------------------------------------- names nobody maps, carried over */

check("bash", "cmd", "echo $MY_VAR", "echo %MY_VAR%");
check("bash", "powershell", "echo $MY_VAR", "Write-Output $env:MY_VAR");
check("powershell", "bash", "echo $env:MY_VAR", "echo $MY_VAR");
check("powershell", "bash", "echo $myvar", "echo $myvar");
check("powershell", "cmd", "echo $global:counter", "echo %counter%");
check("bash", "powershell", "echo ${HOME}dir", 'Write-Output "${HOME}dir"');
check("bash", "powershell", "echo $MY_VAR/sub", 'Write-Output "$env:MY_VAR/sub"');
// Names a shell cannot spell as a plain variable.
check("cmd", "bash", "echo %ProgramFiles(x86)%", "echo $(printenv 'ProgramFiles(x86)')");
check("cmd", "powershell", "echo %ProgramFiles(x86)%", "Write-Output ${env:ProgramFiles(x86)}");
check("powershell", "bash", "echo ${env:ProgramFiles(x86)}", "echo $(printenv 'ProgramFiles(x86)')");

/* ----------------------------------------- syntax that is left as written */

// Not a variable we can name elsewhere: copied across untouched, never quoted
// and never half-translated.
check("bash", "powershell", "echo $? $1 $(date) ${X:-d}", "Write-Output $? $1 $(date) ${X:-d}");
check("bash", "cmd", "echo $RANDOM", "echo $RANDOM");
check("cmd", "bash", "echo %ERRORLEVEL% %DATE%", "echo %ERRORLEVEL% %DATE%");
check("powershell", "bash", "echo $true $_ $args", "echo $true $_ $args");
check("powershell", "bash", "echo $x.Length", "echo $x.Length");
check("powershell", "cmd", "echo $(Get-Date)", "echo $(Get-Date)");

test("automatic names are recognised per shell", () => {
    assert.ok(isAutomaticVariable("ERRORLEVEL", "cmd"));
    assert.ok(isAutomaticVariable("errorlevel", "cmd"));
    assert.ok(isAutomaticVariable("true", "powershell"));
    assert.ok(isAutomaticVariable("RANDOM", "bash"));
    assert.ok(!isAutomaticVariable("HOME", "bash"));
});

/* ------------------------------------------- separators and variables together */

// Separators keep working exactly as before ...
check("cmd", "bash", "echo a;b", 'echo "a;b"');
check("bash", "cmd", "echo 'a&b'", 'echo "a&b"');
check("cmd", "bash", "echo %PATH% & echo %USERNAME%", "echo $PATH; echo $USER");
check("bash", "cmd", "echo $HOME; echo $USER", "echo %USERPROFILE% & echo %USERNAME%");
// ... and arguments that hold both a separator and a variable get both right.
check("cmd", "bash", "echo a;%USERNAME%", 'echo "a;$USER"');
check("cmd", "bash", "echo a;$HOME", "echo 'a;$HOME'");
check("cmd", "powershell", "echo a;$HOME", "Write-Output 'a;$HOME'");
check("bash", "cmd", 'echo "a;$HOME"', "echo a;%USERPROFILE%");
check("bash", "cmd", 'echo "a&$HOME"', 'echo "a&%USERPROFILE%"');
check("bash", "cmd", "echo 'a&$HOME'", 'echo "a&$HOME"');
check("bash", "powershell", 'echo "a;$HOME"', 'Write-Output "a;$HOME"');

/* ------------------------------------------------------ quotes do not pile up */

test("quotes come and go with need, they never accumulate", () => {
    // `a;$HOME` needs quoting in bash and PowerShell (a separator, a sigil) but not in CMD.
    const hops = [
        ["cmd", "bash", "echo a;$HOME", "echo 'a;$HOME'"],
        ["bash", "powershell", "echo 'a;$HOME'", "Write-Output 'a;$HOME'"],
        ["powershell", "cmd", "Write-Output 'a;$HOME'", "echo a;$HOME"],
        ["cmd", "bash", "echo a;$HOME", "echo 'a;$HOME'"],
        ["bash", "powershell", "echo 'a;$HOME'", "Write-Output 'a;$HOME'"],
    ];
    for (const [from, to, input, expected] of hops) assert.equal(translate(input, from, to), expected);
});

test("a variable glued to text is a string in PowerShell and a plain word elsewhere", () => {
    const inPowerShell = translate("echo %USERPROFILE%\\docs", "cmd", "powershell");
    assert.equal(inPowerShell, 'Write-Output "$HOME\\docs"');
    // The quotes PowerShell needed are not carried into a shell that does not.
    assert.equal(translate(inPowerShell, "powershell", "cmd"), "echo %USERPROFILE%\\docs");
    assert.equal(translate(inPowerShell, "powershell", "bash"), 'echo "$HOME\\docs"');
    assert.equal(translate(translate(inPowerShell, "powershell", "bash"), "bash", "cmd"), "echo %USERPROFILE%\\docs");
});

test("going round all three shells repeatedly settles and stops changing", () => {
    const cycle = ["cmd", "bash", "powershell"];
    const starts = [
        ["cmd", "echo a;$HOME"],
        ["cmd", "echo %USERPROFILE%\\docs"],
        ["cmd", 'echo "%USERNAME% at %COMPUTERNAME%"'],
        ["cmd", "echo 50% %USERNAME%"],
        ["bash", "echo '%PATH%'"],
        ["bash", 'echo "Hi $USER, \\$5"'],
        ["bash", 'echo "a;$HOME"'],
        ["powershell", "Write-Output 'it''s $HOME'"],
        ["powershell", 'Write-Output "$env:USERNAME\\x"'],
    ];
    for (const [start, input] of starts) {
        let shell = start;
        let text = input;
        const seen = [];
        for (let hop = 0; hop < 9; hop += 1) {
            const next = cycle[(cycle.indexOf(shell) + 1) % cycle.length];
            text = translate(text, shell, next);
            shell = next;
            seen.push(text);
        }
        // one trip round is enough to reach the spelling every later trip repeats
        assert.deepEqual(seen.slice(3, 6), seen.slice(6, 9), `${start}: ${input}`);
        for (const line of seen) assert.ok(line.length <= input.length * 3 + 20, `${input} grew into ${line}`);
    }
});

test("flipping the window the user types in does not change the text further", () => {
    for (const [a, b, input] of [
        ["cmd", "bash", "echo a;$HOME"],
        ["bash", "cmd", "echo '%PATH%'"],
        ["bash", "powershell", "echo \"Hi $USER, \\$5\""],
        ["cmd", "powershell", "echo %TEMP%\\x %FOO%"],
    ]) {
        const there = translate(input, a, b);
        const back = translate(there, b, a);
        assert.equal(translate(back, a, b), there, input);
        assert.equal(translate(translate(back, a, b), b, a), back, input);
    }
});

/* ------------------------------------------------ quotes the user typed stay */

check("bash", "powershell", 'echo "$HOME"', 'Write-Output "$HOME"');
check("bash", "cmd", 'echo "$HOME"', 'echo "%USERPROFILE%"');
check("powershell", "bash", 'Write-Output "$env:USERNAME"', 'echo "$USER"');
check("cmd", "bash", 'echo "%USERNAME% says hi"', 'echo "$USER says hi"');
// CMD has no single quotes, so a single quoted argument is re-quoted, not copied.
check("bash", "cmd", "echo '50% off'", 'echo "50% off"');

/* ------------------------------------------------- commands and flags around */

check("bash", "powershell", "ls -la $HOME", "Get-ChildItem <no powershell equivalent: long-format> -Force $HOME");
check("cmd", "bash", "dir /a %USERPROFILE%", "ls -a $HOME");
check("cmd", "powershell", "cd %USERPROFILE%\\My Projects", 'Set-Location "$HOME\\My" Projects');
check("cmd", "bash", 'cd "%USERPROFILE%\\My Projects"', 'cd "$HOME\\My Projects"');
check("bash", "cmd", 'cd "$HOME/My Projects"', 'cd "%USERPROFILE%/My Projects"');
check("bash", "powershell", "cat $HOME/notes.txt | grep $USER", 'Get-Content "$HOME/notes.txt" | Select-String $env:USERNAME');
check("cmd", "bash", "echo %PATH% | findstr /i $HOME", "echo $PATH | grep -i '$HOME'");
// A flag-shaped token is one token; a variable inside it is not translated.
check("bash", "powershell", "ls --dir=$HOME", "Get-ChildItem <unknown flag: --dir=$HOME>");

/* ------------------------------------------------- one parse, every window */

test("the tree holds meaning, so one parse writes each window its own spelling", () => {
    const fromCmd = parse("echo %USERPROFILE% $HOME", "cmd");
    assert.equal(render(fromCmd, "cmd"), "echo %USERPROFILE% $HOME");
    assert.equal(render(fromCmd, "bash"), "echo $HOME '$HOME'");
    assert.equal(render(fromCmd, "powershell"), "Write-Output $HOME '$HOME'");

    const fromBash = parse("echo $HOME '$HOME'", "bash");
    assert.equal(render(fromBash, "bash"), "echo $HOME '$HOME'");
    assert.equal(render(fromBash, "cmd"), "echo %USERPROFILE% $HOME");
    assert.equal(render(fromBash, "powershell"), "Write-Output $HOME '$HOME'");
});

test("a window of the source shell shows exactly what was typed", () => {
    assert.equal(translate('echo "a;%PATH%" $HOME', "cmd", "cmd"), 'echo "a;%PATH%" $HOME');
    assert.equal(translate("echo '$HOME' $USER", "bash", "bash"), "echo '$HOME' $USER");
});

test("every line of a script is read on its own", () => {
    assert.equal(
        translate("echo $HOME\necho %PATH%\ncd %USERPROFILE%", "cmd", "bash"),
        "echo '$HOME'\necho $PATH\ncd $HOME",
    );
});

/* ------------------------------------------------ the one thing we cannot vouch for */

test("a plain-text % before a variable on the same CMD line is flagged", () => {
    const { text, notes } = renderWithNotes(parse("echo 50% $USER", "bash"), "cmd");
    assert.equal(text, "echo 50^% %USERNAME%");
    assert.deepEqual(notes.map(note => note.id), ["percent-pairing"]);
    assert.match(notes[0].note, /pairs percent signs/);
});

test("no note when nothing can pair, or the variable comes first, or it is another line", () => {
    for (const input of ["echo 100%", "echo $USER 50%", "echo '%PATH%'", "echo 50%\necho $USER"]) {
        assert.deepEqual(renderWithNotes(parse(input, "bash"), "cmd").notes, [], input);
    }
    // only CMD reads `%` this way
    assert.deepEqual(renderWithNotes(parse("echo 50% $USER", "bash"), "powershell").notes, []);
    assert.deepEqual(renderWithNotes(parse("echo 50% %USERNAME%", "cmd"), "cmd").notes, []);
});

test("each window reports only the caveats of the line it shows", () => {
    // `&&` is the PowerShell 7 caveat; the percent pairing is CMD's
    const parsed = parse("echo 50% $USER && ls", "bash");
    assert.deepEqual(renderWithNotes(parsed, "cmd").notes.map(note => note.id), ["percent-pairing"]);
    assert.deepEqual(renderWithNotes(parsed, "powershell").notes.map(note => note.id), ["and-then"]);
    assert.deepEqual(renderWithNotes(parsed, "bash").notes, []);
});

/* --------------------------------------------------- what the parser keeps */

test("words with neither `$` nor `%` are exactly what they were", () => {
    assert.deepEqual(args("cd my-Dir", "bash"), [{ type: "argument", raw: "my-Dir" }]);
    assert.deepEqual(args('grep "foo bar" ./src', "bash").map(node => node.parts), [undefined, undefined]);
});

test("a word with `$` is read in the rules of the shell it was typed in", () => {
    const [inCmd] = args("echo $HOME", "cmd");
    assert.deepEqual(inCmd.parts, [{ kind: "text", value: "$HOME" }]);
    assert.equal(inCmd.raw, "$HOME");

    const [inBash] = args("echo $HOME", "bash");
    assert.deepEqual(inBash.parts, [{ kind: "variable", name: "HOME", id: "home" }]);

    const [quoted] = args("echo '$HOME'", "bash");
    assert.deepEqual(quoted.parts, [{ kind: "text", value: "$HOME" }]);
    assert.equal(quoted.quote, "'");

    const [inPowerShell] = args("echo $env:USERNAME", "powershell");
    assert.deepEqual(inPowerShell.parts, [{ kind: "variable", name: "USERNAME", id: "user" }]);
});

test("a word with `%` is a variable only where `%` wraps a name", () => {
    assert.deepEqual(args("echo %PATH%", "cmd")[0].parts, [{ kind: "variable", name: "PATH", id: "path" }]);
    assert.deepEqual(args("echo %PATH%", "bash")[0].parts, [{ kind: "text", value: "%PATH%" }]);
    assert.deepEqual(args("echo 100%", "cmd")[0].parts, [{ kind: "text", value: "100%" }]);
    assert.deepEqual(args("echo a%b", "cmd")[0].parts, [{ kind: "text", value: "a%b" }]);
});

test("carets in CMD decode to the character they escape", () => {
    assert.deepEqual(decodeWord("^%PATH^%", "cmd").parts, [{ kind: "text", value: "%PATH%" }]);
    assert.deepEqual(decodeWord("50^%", "cmd").parts, [{ kind: "text", value: "50%" }]);
    assert.deepEqual(decodeWord("a^^b%X%", "cmd").parts, [
        { kind: "text", value: "a^b" },
        { kind: "variable", name: "X" },
    ]);
});

test("decodeWord and encodeWord are inverses across shells", () => {
    const word = "$HOME/x";
    const node = { raw: word, ...decodeWord(word, "bash") };
    assert.equal(encodeWord(node, "cmd", "bash"), "%USERPROFILE%/x");
    assert.equal(encodeWord(node, "powershell", "bash"), '"$HOME/x"');
    assert.equal(decodeWord("plain", "bash"), null);
});

/* ---------------------------------------------------------------- the data */

test("variables.json: unique ids, and no spelling claimed twice in one shell", () => {
    const ids = variables.map(variable => variable.id);
    assert.equal(new Set(ids).size, ids.length);

    const seen = new Map();
    for (const variable of variables) {
        assert.equal(typeof variable.description, "string", variable.id);
        for (const [shell, entry] of Object.entries(variable.shells)) {
            assert.ok(languages[shell], `${variable.id} uses unknown shell ${shell}`);
            for (const spelling of [entry.name, ...(entry.aliases ?? [])]) {
                const key = `${shell}:${languages[shell].caseSensitive ? spelling : spelling.toLowerCase()}`;
                assert.equal(seen.get(key), undefined, `${spelling} (${shell}) claimed by ${seen.get(key)} and ${variable.id}`);
                seen.set(key, variable.id);
            }
        }
    }
});

test("every shell says how its variables are written", () => {
    for (const [shell, settings] of Object.entries(languages)) {
        const syntax = variableSyntaxOf(shell);
        assert.ok(["posix", "powershell", "cmd"].includes(syntax.syntax), shell);
        assert.ok(Array.isArray(syntax.textSigils) && syntax.textSigils.length > 0, shell);
        assert.ok(Array.isArray(syntax.automatic), shell);
        // a literal quote has to be one the shell really has
        if (syntax.literalQuote !== null) assert.ok(settings.quoteChars.includes(syntax.literalQuote), shell);
    }
});

test("lookups resolve names per shell and give the spelling back", () => {
    assert.equal(lookupVariableId("HOME", "bash"), "home");
    assert.equal(lookupVariableId("USERPROFILE", "cmd"), "home");
    assert.equal(lookupVariableId("userprofile", "cmd"), "home");
    assert.equal(lookupVariableId("env:USERPROFILE", "powershell"), "home");
    // a name is only known in the shell that uses it
    assert.equal(lookupVariableId("USERPROFILE", "bash"), null);
    assert.equal(lookupVariableId("home", "bash"), null);
    assert.equal(getVariableName("home", "powershell"), "HOME");
    assert.equal(getVariableName("user", "powershell"), "env:USERNAME");
    assert.equal(getVariableName("nope", "bash"), null);
});

/* ------------------------------------- what the shell actually makes of it */

// The point of all of the above: run what we wrote for bash in bash and
// compare with what the shell it came from would have printed.
//
// The tests run bash with a small made-up environment, PATH included. On
// Windows, Node looks the program up in the PATH it is given, so a POSIX
// PATH like "/usr/bin:/bin" finds nothing there. Ask bash for its own full
// path once, using the real PATH, and start that file from then on.
// (cygpath turns Git Bash's /usr/bin/bash into a path Windows can open.)
const BASH = spawnSync("bash", ["-c", 'command -v cygpath >/dev/null && cygpath -w "$BASH" || printf "%s" "$BASH"'], { encoding: "utf8" }).stdout?.trim() || "bash";

const bashAvailable = spawnSync(BASH, ["-c", "echo ok"], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } }).stdout === "ok\n";

// The script goes in on stdin, not as a `-c` argument: Windows passes
// arguments as one command line that Git Bash splits again by its own rules,
// which mangles words like \"...\` before bash ever sees them.
const spawnBash = (script, options) => spawnSync(BASH, ["--norc", "--noprofile", "-s"], { encoding: "utf8", ...options, input: script });

const runBash = (line, env) => spawnBash(line, { env }).stdout;

const ENVIRONMENT = { PATH: "/usr/bin:/bin", HOME: "/home/alice", USER: "alice", HOSTNAME: "box", FOO: "a  b" };

// [shell the line was typed in, the line, what that shell prints with this environment]
const WHAT_IT_PRINTS = [
    ["cmd", "echo $HOME", "$HOME\n"],
    ["cmd", "echo $HOME costs $5", "$HOME costs $5\n"],
    ["cmd", 'echo "$HOME"', "$HOME\n"],
    ["cmd", "echo %USERNAME%", "alice\n"],
    ["cmd", "echo %USERPROFILE%\\docs", "/home/alice\\docs\n"],
    ["cmd", "echo %USERNAME%@%COMPUTERNAME%", "alice@box\n"],
    ["cmd", "echo 100% sure", "100% sure\n"],
    ["cmd", "echo a;$HOME", "a;$HOME\n"],
    ["cmd", "echo a;%USERNAME%", "a;alice\n"],
    ["powershell", "Write-Output '$HOME'", "$HOME\n"],
    ["powershell", "Write-Output 'it''s $HOME'", "it's $HOME\n"],
    ["powershell", 'Write-Output "Hi $env:USERNAME, `$5"', "Hi alice, $5\n"],
    ["powershell", 'Write-Output "$HOME\\docs"', "/home/alice\\docs\n"],
    ["powershell", "Write-Output $env:HOME", "/home/alice\n"],
    ["powershell", 'Write-Output "50% `$HOME"', "50% $HOME\n"],
];

for (const [from, line, printed] of WHAT_IT_PRINTS) {
    test(`bash prints what ${from} would: ${line}`, { skip: !bashAvailable && "bash is not installed" }, () => {
        assert.equal(runBash(translate(line, from, "bash"), ENVIRONMENT), printed);
    });
}

test("bash does not expand anything the source shell treated as text", { skip: !bashAvailable && "bash is not installed" }, () => {
    // HOME is set, so any expansion would show up as /home/alice
    for (const line of ["echo $HOME", "echo $USER $HOME", "echo $HOME;$USER", 'echo "$HOME"']) {
        const out = runBash(translate(line, "cmd", "bash"), ENVIRONMENT);
        assert.ok(!out.includes("/home/alice"), `${line} -> ${out}`);
        assert.ok(!out.includes("alice"), `${line} -> ${out}`);
    }
});

/* ---------------------------- bash is the judge of how bash words are read */

// An empty directory: a wildcard that matches nothing stays as written.
const EMPTY_DIR = bashAvailable ? mkdtempSync(join(tmpdir(), "translator-")) : null;

/** The fields bash makes of one word, NUL separated so nothing can hide in the spacing. */
const bashFields = (word, env) => {
    const result = spawnBash(`printf '%s\\0' ${word}`, { env, cwd: EMPTY_DIR });
    if (result.status !== 0) return null;
    const fields = result.stdout.split("\0");
    fields.pop();
    return fields;
};

const evaluate = (parts, env) =>
    parts.map(part => (part.kind === "text" ? part.value : env[part.name] ?? "")).join("");

test("bash reads back exactly the text and variables we wrote for it", { skip: !bashAvailable && "bash is not installed" }, () => {
    // values stay clear of whitespace: an unquoted expansion may be word-split by bash, which is not what is under test
    const env = { PATH: "/usr/bin:/bin", FOO: "a_b;c$d", HOME: "/home/alice", USER: "alice" };
    const pieces = ["a", "b", "1", " ", "  ", "$", "%", "^", "\\", '"', "'", ";", "&", "|", "-", ".", "/", ":", "=", ",", "@", "+", "$HOME", "${X}", "%PATH%", "$(x)", "\\$", "`"];
    const names = ["FOO", "HOME", "USER", "UNSET_NAME"];

    let seed = 20240607;
    const next = limit => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed % limit;
    };

    for (let round = 0; round < 250; round += 1) {
        const parts = [];
        const count = 1 + next(4);
        for (let index = 0; index < count; index += 1) {
            if (next(10) < 6) {
                let value = "";
                for (let length = 1 + next(5); length > 0; length -= 1) value += pieces[next(pieces.length)];
                parts.push({ kind: "text", value });
            } else {
                const name = names[next(names.length)];
                const id = lookupVariableId(name, "bash");
                parts.push(id ? { kind: "variable", name, id } : { kind: "variable", name });
            }
        }
        // adjacent text parts are one part, as the decoder would have made them
        const merged = parts.reduce((out, part) => {
            const last = out[out.length - 1];
            if (last && last.kind === "text" && part.kind === "text") last.value += part.value;
            else out.push({ ...part });
            return out;
        }, []);

        const word = encodeWord({ raw: "", parts: merged }, "bash", "cmd");
        const fields = bashFields(word, env);
        assert.ok(fields !== null, `bash rejected ${word} for ${JSON.stringify(merged)}`);
        assert.deepEqual(fields, [evaluate(merged, env)], `${word} for ${JSON.stringify(merged)}`);
    }
});

test("the bash decoder agrees with bash about what each word means", { skip: !bashAvailable && "bash is not installed" }, () => {
    const env = { PATH: "/usr/bin:/bin", FOO: "a_b", HOME: "/home/alice", USER: "alice" };
    const words = [
        "$FOO", "${FOO}", '"$FOO"', "'$FOO'", "\\$FOO", '"\\$FOO"', "a$FOO", "$FOO/x", '"x$FOO"y', "x${FOO}y",
        "'a b $FOO'", '"a b $FOO"', '"a;$FOO"', "a\\;b", '"\\\\"', '"a\\b"', "'a\\b'", '"it\'s"', "$UNSET",
        "$", "a$", '"$"', "100%", "%PATH%", "'%PATH%'", '"$HOME/docs"', "$HOME$USER", "${HOME}dir", '"\\"q\\""',
    ];
    for (const word of words) {
        const real = bashFields(word, env);
        assert.ok(real !== null, `test word is not valid bash: ${word}`);
        assert.equal(real.length, 1, word);
        const decoded = decodeWord(word, "bash");
        // a word with neither `$` nor `%` is not decoded; it is passed through as written
        if (decoded === null) continue;
        assert.equal(evaluate(decoded.parts, env), real[0], word);
    }
});

/* -------------------------- CMD and PowerShell: what we write is what we meant */

// No cmd.exe or pwsh is needed for this one: writing a word for a shell and
// reading it back with that shell's own rules has to give the same parts.
test("words written for CMD and PowerShell are read back as the same parts", () => {
    const alphabets = {
        cmd: ["a", "b", "1", " ", "$", "%", "^", "\\", "'", ";", "&", "|", "-", ".", "/", ":", "=", ",", "@", "+", "$HOME", "%PATH%", "${X}", "$(x)", "^%"],
        powershell: ["a", "b", "1", " ", "$", "%", "^", "\\", '"', "'", ";", "&", "|", "-", ".", "/", ":", "=", ",", "@", "+", "$HOME", "%PATH%", "${X}", "`", "\t"],
    };
    const names = { cmd: ["FOO", "USERPROFILE", "USERNAME", "PATH"], powershell: ["FOO", "HOME", "env:USERNAME", "env:PATH"] };
    const merge = parts => parts.reduce((out, part) => {
        const last = out[out.length - 1];
        if (last && last.kind === "text" && part.kind === "text") last.value += part.value;
        else out.push({ ...part });
        return out;
    }, []);
    const same = part => (part.kind === "variable" ? { variable: part.id ?? part.name.toLowerCase() } : part);

    for (const target of ["cmd", "powershell"]) {
        let seed = 77;
        const next = limit => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed % limit;
        };
        let checked = 0;
        for (let round = 0; round < 400; round += 1) {
            const parts = [];
            for (let count = 1 + next(4); count > 0; count -= 1) {
                if (next(10) < 6) {
                    let value = "";
                    for (let length = 1 + next(5); length > 0; length -= 1) value += alphabets[target][next(alphabets[target].length)];
                    parts.push({ kind: "text", value });
                } else {
                    const written = names[target][next(names[target].length)];
                    const id = lookupVariableId(written, target);
                    const name = written.replace(/^env:/, "");
                    parts.push(id ? { kind: "variable", name, id } : { kind: "variable", name });
                }
            }
            const merged = merge(parts);
            const context = { escapePercent: textPercentsIn(merged) > 0 && percentsIn(merged) >= 2 };
            const word = encodeWord({ raw: "", parts: merged }, target, "bash", context);
            // a word with neither character is never decoded (the old pass-through handles it)
            if (!/[$%]/.test(word)) continue;
            checked += 1;
            assert.deepEqual(decodeWord(word, target).parts.map(same), merged.map(same), `${target}: ${word}`);
        }
        assert.ok(checked > 150, `${target}: only ${checked} words reached the decoder`);
    }
});
