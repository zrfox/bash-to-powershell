# translator

Tokenizer → parser → renderer for the shell windows. No network, no model, no
buffering: one keystroke in, one string out for every other window.

```
text  ──tokenize(text, shell)──►  tokens
      ──parse(text, shell)─────►  tree  (shell independent: ids + raw text)
      ──render(tree, target)───►  text for one window
```

| file            | job |
| --------------- | --- |
| `separators.js` | the per-shell separator table: one id per meaning, one spelling per shell |
| `variables.js`  | the per-shell variable table (`HOME` = `USERPROFILE` = `$HOME`) and variable syntax |
| `words.js`      | reads an argument holding `$` or `%` into text / variable parts, and writes it for a target |
| `tokenizer.js`  | text → words and separators of the source shell; quotes, escapes, newlines |
| `parser.js`     | tokens → segments; finds the command, then resolves its flags |
| `dictionary.js` | the only place `commands.json` / `languages.json` are indexed |
| `renderer.js`   | tree → text in a target shell, including the `<...>` placeholders |
| `index.js`      | `parse`, `render`, `translate(text, from, to)` |

`parse` runs once per keystroke in the window the user is typing in; each other
window calls `render(tree, itsShell)`. Adding a fourth window costs one
`render`, not another parse.

## Rules

1. **Segments.** A line is split on the separators of the shell it was typed
   in, taken from the per-shell `separators` table in `languages.json`, and on
   newlines. Each separator has a shared id (`pipe`, `and-then`, `or-else`,
   `sequence`, `background`, `newline`) and one spelling per shell, so bash's
   `;` is CMD's `&` and PowerShell's `;`, and CMD - which has no `;` and no
   background separator - gets `<no cmd equivalent: background>` for `ls &`.
   A separator inside quotes is text, and an argument that is plain text in
   one shell but syntax in another is quoted on the way in (`echo a;b` in CMD
   → `echo "a;b"` in bash) and unquoted again on the way back, so quotes never
   accumulate.

   **PowerShell means PowerShell 7 here.** `&&` and `||` were added in 7;
   Windows ships PowerShell 5.1 by default, where they are a syntax error.
   Those two spellings carry a `minVersion` and a `note` in `languages.json`,
   `renderWithNotes` hands the note to the window, and the page says so above
   the windows. A `powershell-5.1` shell only has to leave the two ids out of
   its separator table.
2. **Command first.** The first token a segment's *source* shell recognises, by
   primary name **or alias**, becomes the command. Tokens before it produce no
   output (`sudo ls -a` → `Get-ChildItem -Force`), and a segment with no known
   command produces nothing at all (`foo -x` → ``). A separator whose
   neighbouring segment produced nothing is dropped with it, so no dangling
   `|` is ever printed. A trailing `&` is kept, because it means "background"
   rather than "I am still typing".
3. **Arguments pass through.** Anything that does not start with a flag prefix
   is the user's own text (paths, patterns, directory names) and is copied
   verbatim, quotes included. So is a prefix with no name after it (`-`, `--`,
   `/`): `cd -` → `Set-Location -`, never `<unknown flag: ->`.
4. **Flags are resolved inside their command, never in a global map.** `-n` is
   `number-lines` for `cat`, `line-numbers` for `grep`, `no-clobber` for `mv`
   and `numeric-sort` for `sort`. The same flag id may have different spellings
   per command (`ls -R` but `cp -r`) and the renderer uses the spelling that
   belongs to that command in the target shell.
5. **Bundles.** `ls -la` expands only in shells with `bundledShortFlags`
   (bash). Every letter must be a flag of that command; one bad letter makes
   the whole token unknown (`ls -lz` → `<unknown flag: -lz>`), never a partial
   translation.
6. **Case follows `languages.json`.** `caseSensitive: true` (bash) compares
   exactly, so `LS` is not `ls` and `-R` is not `-r`. `caseSensitive: false`
   (PowerShell) folds case for commands, aliases and parameters.
7. **Placeholders instead of silence.**
   - `<no TARGET equivalent: FLAG-ID>` – recognised flag, target shell has none
   - `<no TARGET equivalent: COMMAND-ID>` – recognised command, no counterpart
   - `<unknown flag: TOKEN>` – flag-shaped token the command does not define
8. **Placeholders are read back, not copied.** A window that shows a
   translation can be edited, and then its text is the input. A
   `<no SHELL equivalent: ID>` is then the command it names (where a command
   is expected) or the flag it names (after a command), so every other window
   gets its own spelling of it or its own placeholder, never this window's:
   `Remove-Item <no powershell equivalent: interactive>` → `rm -i`, and
   `<no cmd equivalent: print-working-directory>` → `pwd`.
   `<unknown flag: TOKEN>` travels back unchanged.

9. **`$` and `%` are read in the source shell's rules.** `$HOME` is a
   variable in bash and PowerShell and plain text in CMD; `%PATH%` is a
   variable in CMD and plain text in the other two. An argument that holds
   either character is read once, in the shell it was typed in, into parts
   (text / variable / raw - `words.js`) and written again from those parts, so
   `echo $HOME` typed in CMD is `echo '$HOME'` in bash and
   `Write-Output '$HOME'` in PowerShell, still text, while `echo %PATH%` is
   `echo $PATH` and `Write-Output $env:PATH`.

   Names the shells spell differently share an id in `variables.json`
   (`HOME` = `USERPROFILE` = PowerShell's `$HOME`, `USER` = `USERNAME`, ...);
   any other name is carried over as it is, and PowerShell writes it
   `$env:NAME`. Quotes are worked out from what the target shell needs and are
   never copied, so this rule and the separator rule above make one decision
   and quotes neither pile up nor get lost: `echo a;$HOME` in CMD is
   `echo 'a;$HOME'` in bash and comes back as `echo a;$HOME`.

   Live syntax that is not a plain variable (`$1`, `$(date)`, `${X:-d}`,
   `$true`, `%ERRORLEVEL%`, `%X:~0,5%`) is passed through as written. CMD reads
   `%` across the whole line, so a `%` that is only text is written `^%` as
   soon as the line holds another `%` (`echo 100%` stays as it is). Whether a
   `^%` followed by a real `%NAME%` on the same line is paired with it has not
   been confirmed against cmd.exe, so the window says so (`renderWithNotes`).

## Data shape

`commands.json` is the whole dictionary; adding a command or a flag needs no
code change.

```jsonc
{
  "id": "list-directory",                 // stable id, used in placeholders
  "description": "List directory contents",
  "shells": {
    "bash":       { "command": "ls", "aliases": ["dir", "vdir"] },
    "powershell": { "command": "Get-ChildItem", "aliases": ["ls", "dir", "gci"] }
  },
  "flags": [
    { "id": "recursive",                  // shared id = the translation pair
      "description": "Recurse into subdirectories",
      "shells": {
        "bash": ["-R", "--recursive"],    // first spelling is what we print
        "powershell": ["-Recurse"]        // a missing shell = no equivalent
      } }
  ]
}
```

`languages.json` carries the per-shell switches the translator reads:
`caseSensitive`, `escapeChar`, `flagPrefixes`, `bundledShortFlags`, and a
`variables` block (`syntax`, `scope`, `textSigils`, `literalQuote`, `automatic`)
that says how the shell writes a variable and which characters start one.

`variables.json` maps the variable names the shells spell differently, one id
per meaning, like `commands.json` does for commands; adding one needs no code
change.

```jsonc
{
  "id": "home",
  "shells": {
    "bash":       { "name": "HOME" },
    "cmd":        { "name": "USERPROFILE" },
    "powershell": { "name": "HOME", "aliases": ["env:HOME", "env:USERPROFILE"] }
  }
}
```

## Out of scope (on purpose)

Variable expansion beyond a plain name (`$1`, `$(...)`, `${X:-d}`, `%X:~0,5%`,
`%~dp0`, `%1` in batch files and CMD's `%%`), globs, redirections (`>`, `2>&1`),
subshells/grouping,
flags that take values (`-TotalCount 5` – the flag is recognised, the value is
just passed along as an argument), PowerShell parameter abbreviation (`-Rec`),
command substitution, line continuations. Those tokens are passed through
unchanged rather than guessed at; they are the cases the future AI toggle is
meant to handle.
