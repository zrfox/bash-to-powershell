/**
 * variables.js
 *
 * What each shell calls its variables, and the per-shell switches the word
 * coder (words.js) reads.
 *
 * `$` and `%` are the two characters the shells disagree about most:
 *
 *   text        bash / PowerShell     CMD
 *   ---------------------------------------------------
 *   $HOME       a variable            plain text
 *   %PATH%      plain text            a variable
 *
 * so an argument cannot be copied across. It is read once, in the rules of the
 * shell it was typed in (parser.js -> words.js), and written again in the
 * rules of each target (renderer.js -> words.js).
 *
 * Names. A variable the three shells call differently has one shared **id**
 * and one spelling per shell in `variables.json`, exactly like a command or a
 * separator: HOME in bash is USERPROFILE in CMD and `$HOME` in PowerShell.
 * Any other name is carried over as it is - PowerShell writes it `$env:NAME`,
 * because what the other two shells call a variable is an environment
 * variable there.
 *
 * Syntax per shell (`variables` in languages.json):
 *
 *   syntax        "posix" (`$NAME`, `${NAME}`), "powershell" (`$NAME`,
 *                 `$env:NAME`, `${env:NAME}`) or "cmd" (`%NAME%`)
 *   scope         prefix PowerShell writes before an ordinary variable
 *   textSigils    characters that start a variable here; plain text that
 *                 contains one has to be protected when it is written
 *   literalQuote  the quote inside which nothing expands (`'`); CMD has none,
 *                 a `%` is protected there with the escape character instead
 *   automatic     names the shell computes itself (`$true`, `%ERRORLEVEL%`);
 *                 they have no stand-in elsewhere and travel as written
 */

import variablesData from "../data/variables.json" with { type: "json" };

// languages.json comes through dictionary.js, which already owns that import.
import { foldCase, languages as languagesData } from "./dictionary.js";

/** shell -> Map(folded name -> variable id): primary names *and* aliases. */
const idByName = new Map();

/** variable id -> Map(shell -> canonical name) */
const nameById = new Map();

/** shell -> Set(folded automatic names) */
const automaticByShell = new Map();

function shellMap(index, key) {
    let map = index.get(key);
    if (!map) {
        map = new Map();
        index.set(key, map);
    }
    return map;
}

for (const variable of variablesData) {
    if (!variable || typeof variable.id !== "string") continue;
    const names = shellMap(nameById, variable.id);

    for (const [shell, entry] of Object.entries(variable.shells ?? {})) {
        if (!entry || typeof entry.name !== "string" || entry.name.length === 0) continue;
        names.set(shell, entry.name);

        const ids = shellMap(idByName, shell);
        const aliases = Array.isArray(entry.aliases) ? entry.aliases : [];
        for (const spelling of [entry.name, ...aliases]) {
            const key = foldCase(spelling, shell);
            // First id wins, so a clash in the data cannot change a row that
            // already works.
            if (!ids.has(key)) ids.set(key, variable.id);
        }
    }
}

for (const [shell, settings] of Object.entries(languagesData)) {
    const names = settings.variables?.automatic ?? [];
    automaticByShell.set(shell, new Set(names.map(name => foldCase(name, shell))));
}

/** The `variables` block of a shell in languages.json, or null if it has none. */
export function variableSyntaxOf(shell) {
    return languagesData[shell]?.variables ?? null;
}

/** `"USERPROFILE"` in cmd -> `"home"`; null for a name nobody maps. */
export function lookupVariableId(name, shell) {
    if (typeof name !== "string") return null;
    return idByName.get(shell)?.get(foldCase(name, shell)) ?? null;
}

/** `"home"` in powershell -> `"HOME"`; null when that shell has no spelling. */
export function getVariableName(id, shell) {
    return nameById.get(id)?.get(shell) ?? null;
}

/** True for a name the shell computes itself and that has no stand-in. */
export function isAutomaticVariable(name, shell) {
    return automaticByShell.get(shell)?.has(foldCase(name, shell)) ?? false;
}

/** Every variable id in variables.json. */
export const variableIds = [...nameById.keys()];
