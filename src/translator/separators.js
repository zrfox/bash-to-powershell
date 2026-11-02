/**
 * separators.js
 *
 * The per-shell separator table.
 *
 * Until CMD arrived, bash and PowerShell spelled every statement separator the
 * same way (`|`, `&&`, `||`, `;`, `&`), so the tokenizer could hard code one
 * list and the renderer could copy the source spelling straight through. CMD
 * breaks that: it has no `;` (a semicolon is an ordinary argument delimiter
 * there) and its "and then run this too" separator is `&`, which in the other
 * two shells means "run in the background". Copying the character across would
 * turn `ls; cd x` into a CMD line that does something else entirely.
 *
 * So separators are translated like everything else: a shared **id** per
 * meaning, and one spelling per shell read from `languages.json`:
 *
 *   id           bash   powershell   cmd
 *   ----------------------------------------
 *   pipe         |      |            |
 *   and-then     &&     &&           &&
 *   or-else      ||     ||           ||
 *   sequence     ;      ;            &
 *   background   &      &            (none)
 *   newline      \n     \n           \n
 *
 * A shell that has no spelling for an id (CMD and `background`) gets the usual
 * `<no cmd equivalent: background>` placeholder rather than a wrong character,
 * and that placeholder is read back as the separator it names.
 *
 * Versions. An entry may be written as an object instead of a bare string when
 * the spelling only exists from some version of the shell on:
 *
 *   "and-then": { "token": "&&", "minVersion": "7", "note": "..." }
 *
 * That is the `&&` / `||` case: they are PowerShell 7 syntax and a plain error
 * in the 5.1 that ships with Windows, so the translator keeps the requirement
 * next to the spelling and reports it (see `separatorRequirement`) instead of
 * printing a line that silently fails on most Windows machines. When the
 * `powershell-5.1` shell is added it simply omits those two ids, and the
 * existing no-equivalent placeholder does the rest - no code change.
 *
 * Quoting. The shells also disagree about which characters are *not*
 * separators: `;` is ordinary text in CMD and a statement separator in bash
 * and PowerShell, so `echo a;b` has to cross as `echo "a;b"`. `needsQuoting`
 * answers that question per shell; the renderer does the quoting, once.
 */

import languagesData from "../data/languages.json" with { type: "json" };

export const SEPARATOR_NEWLINE = "newline";
export const SEPARATOR_SEQUENCE = "sequence";
export const SEPARATOR_BACKGROUND = "background";

const DEFAULT_SEPARATORS = {
    pipe: "|",
    "and-then": "&&",
    "or-else": "||",
    sequence: ";",
    background: "&",
    newline: "\n",
};

const DEFAULT_QUOTE_CHARS = ['"', "'"];

/** shell -> Map(id -> {minVersion, note}) for the entries that carry one. */
const requirementsByShell = new Map();

/** shell -> Map(id -> spelling) */
const byShell = new Map();

/** shell -> Map(spelling -> id) */
const idBySpelling = new Map();

/** shell -> spellings that can appear in text, longest first (no newline). */
const spellingsByShell = new Map();

/** every id used by any shell, so a placeholder can be recognised as one. */
const allIds = new Set();

for (const [shell, settings] of Object.entries(languagesData)) {
    const table = settings.separators ?? DEFAULT_SEPARATORS;
    const ids = new Map();
    const spellings = new Map();
    const requirements = new Map();

    for (const [id, entry] of Object.entries(table)) {
        // Either "&&" or { token: "&&", minVersion: "7", note: "..." }.
        const spelling = typeof entry === "string" ? entry : entry?.token;
        if (typeof spelling !== "string" || spelling.length === 0) continue;
        if (entry && typeof entry === "object" && (entry.minVersion || entry.note)) {
            requirements.set(id, {
                shell,
                id,
                minVersion: entry.minVersion ?? null,
                note: entry.note ?? null,
            });
        }
        ids.set(id, spelling);
        allIds.add(id);
        // First id wins when two ids share a spelling, which never happens in
        // the shipped table but keeps the lookup deterministic if it ever does.
        if (!spellings.has(spelling)) spellings.set(spelling, id);
    }

    byShell.set(shell, ids);
    requirementsByShell.set(shell, requirements);
    idBySpelling.set(shell, spellings);
    spellingsByShell.set(
        shell,
        [...spellings.keys()]
            .filter(spelling => spelling !== "\n")
            // Longest first so `&&` wins over `&`.
            .sort((a, b) => b.length - a.length),
    );
}

// Fallback for a shell that is not in languages.json: the common spellings.
const DEFAULT_SPELLINGS = Object.values(DEFAULT_SEPARATORS)
    .filter(spelling => spelling !== "\n")
    .sort((a, b) => b.length - a.length);

/** Separator spellings of a shell, longest first; newline is handled apart. */
export function separatorSpellingsOf(shell) {
    return spellingsByShell.get(shell) ?? DEFAULT_SPELLINGS;
}

/** `"&&"` in bash -> `"and-then"`; null when the shell does not use it. */
export function lookupSeparatorId(spelling, shell) {
    if (spelling === "\n") return SEPARATOR_NEWLINE;
    return idBySpelling.get(shell)?.get(spelling) ?? null;
}

/** `"sequence"` in cmd -> `"&"`; null when that shell has no equivalent. */
export function getSeparatorToken(id, shell) {
    return byShell.get(shell)?.get(id) ?? null;
}

/**
 * The version requirement attached to a separator in a shell, or null when it
 * works everywhere: `separatorRequirement("and-then", "powershell")` ->
 * `{ shell, id, minVersion: "7", note: "&& needs PowerShell 7..." }`.
 */
export function separatorRequirement(id, shell) {
    return requirementsByShell.get(shell)?.get(id) ?? null;
}

/** Declared version of a shell ("7" for PowerShell), or null. */
export function shellVersion(shell) {
    return languagesData[shell]?.version ?? null;
}

/**
 * True when `text` would be read as more than plain text in `shell`, i.e. it
 * contains one of that shell's separator spellings (CMD's `;` is text, bash's
 * `;` is not). Quoting is what keeps such an argument plain across the trip.
 */
export function needsQuoting(text, shell) {
    if (typeof text !== "string" || text.length === 0) return false;
    // Whitespace splits words everywhere, so it needs quotes everywhere.
    if (/\s/.test(text)) return true;
    return separatorSpellingsOf(shell).some(spelling => text.includes(spelling));
}

/**
 * Quote characters the shell understands, the preferred one first. CMD only
 * has `"`, so a single quoted bash argument has to be re-quoted on the way in
 * rather than copied.
 */
export function quoteCharsOf(shell) {
    const chars = languagesData[shell]?.quoteChars;
    return Array.isArray(chars) && chars.length > 0 ? chars : DEFAULT_QUOTE_CHARS;
}

/** Wraps `text` in the first quote character of `shell` that it does not use. */
export function quoteFor(text, shell) {
    const chars = quoteCharsOf(shell);
    const quote = chars.find(candidate => !text.includes(candidate)) ?? chars[0];
    return `${quote}${text}${quote}`;
}

/** True for an id that names a separator, e.g. inside a placeholder. */
export function isSeparatorId(id) {
    return typeof id === "string" && allIds.has(id);
}
