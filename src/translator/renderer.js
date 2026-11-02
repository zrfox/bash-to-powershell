/**
 * renderer.js
 *
 * Replays a parse tree into a target shell.
 *
 * Placeholders (the honest part of the tool - a translation that cannot be
 * made is shown, never silently dropped):
 *   <no TARGET equivalent: FLAG-ID>   recognised flag, target shell has none
 *   <no TARGET equivalent: COMMAND-ID> recognised command, target shell has none
 *   <unknown flag: TOKEN>             flag-shaped token the source command
 *                                     does not define
 *
 * Separators are translated, not copied: the parse tree holds their shared id
 * and this module writes the target shell's spelling from the per-shell table
 * (separators.js), so bash `;` becomes CMD `&` and PowerShell `;`. A separator
 * the target shell does not have becomes
 * `<no TARGET equivalent: SEPARATOR-ID>`, like any other missing piece.
 *
 * Spacing follows the way the separators are normally written: `;` hugs the
 * word before it, everything else gets a space on each side, and a newline
 * stays a newline. A separator next to a segment that produced no output is
 * dropped, so `foo -x | ls -a` does not leave a dangling pipe.
 */

import { getCommandWord, getFlagToken, isKnownShell } from "./dictionary.js";
import {
    needsQuoting,
    quoteCharsOf,
    quoteFor,
    separatorRequirement,
    SEPARATOR_BACKGROUND,
    SEPARATOR_NEWLINE,
    SEPARATOR_SEQUENCE,
    getSeparatorToken,
} from "./separators.js";
import {
    ITEM_OPERATOR,
    NODE_ARGUMENT,
    NODE_COMMAND,
    NODE_FLAG,
    NODE_UNKNOWN_FLAG,
} from "./parser.js";

const noEquivalent = (shell, id) => `<no ${shell} equivalent: ${id}>`;
const unknownFlag = raw => `<unknown flag: ${raw}>`;

/**
 * Keeps the user's own text the user's own text. `echo a;b` is one argument in
 * CMD and three tokens in bash, so the argument is quoted on the way into a
 * shell that would read it as syntax, and unquoted again on the way into one
 * that would not - quotes that this tool added do not survive the next hop, so
 * they never pile up (`a;b` -> `"a;b"` -> `a;b`, not `"""a;b"""`).
 */
function renderArgument(node, targetShell, sourceShell) {
    if (node.placeholder) return node.raw;

    const quote = node.quote ?? null;
    const value = node.value ?? node.raw;

    // Whitespace inside an unquoted word is there because the user escaped it
    // (`a\ b`); quoting it would fight the escape, so only a separator that
    // the target shell would act on triggers quoting of an unquoted word.
    if (!quote && /\s/.test(value)) return node.raw;

    if (!needsQuoting(value, targetShell)) {
        // Quotes the source shell only needed for itself are dropped; quotes
        // around ordinary text (`grep "foo bar"`) are the user's and stay.
        return quote && needsQuoting(value, sourceShell) ? value : node.raw;
    }

    // An existing quote only helps if the target shell knows it: CMD has no
    // single quotes, so bash's 'a&b' is re-quoted as "a&b" rather than copied.
    if (quote && quoteCharsOf(targetShell).includes(quote)) return node.raw;
    return quoteFor(value, targetShell);
}

function renderNode(node, targetShell, sourceShell) {
    switch (node.type) {
        case NODE_COMMAND:
            return getCommandWord(node.id, targetShell) ?? noEquivalent(targetShell, node.id);
        case NODE_FLAG:
            return getFlagToken(node.commandId, node.id, targetShell) ?? noEquivalent(targetShell, node.id);
        case NODE_UNKNOWN_FLAG:
            return unknownFlag(node.raw);
        case NODE_ARGUMENT:
            return renderArgument(node, targetShell, sourceShell);
        default:
            return "";
    }
}

function renderSegment(segment, targetShell, sourceShell) {
    return segment.nodes
        .map(node => renderNode(node, targetShell, sourceShell))
        .filter(part => part.length > 0)
        .join(" ");
}

/**
 * Writes the target shell's own spelling of a separator, never the source
 * shell's character: bash `ls; cd x` becomes CMD `dir & cd x` and PowerShell
 * `Get-ChildItem; Set-Location x`. A separator the target shell does not have
 * (CMD has no background `&`) gets the same placeholder treatment as a missing
 * command or flag.
 */
function joinWith(separatorId, targetShell) {
    if (separatorId === SEPARATOR_NEWLINE) return "\n";

    const spelling = getSeparatorToken(separatorId, targetShell);
    if (!spelling) return ` ${noEquivalent(targetShell, separatorId)} `;
    // A sequence separator hugs the word before it where it is written that
    // way (`ls; cd x`); everything else gets a space on each side.
    if (spelling === ";") return "; ";
    return ` ${spelling} `;
}

/**
 * Same as render(), plus the caveats that belong to the line it just wrote.
 * Today that is the PowerShell 7 one: `&&` and `||` are 7-only syntax and the
 * 5.1 that ships with Windows fails on them, so the window says so instead of
 * handing the user a line that does not run on their machine.
 *
 * @returns {{text: string, notes: Array<{shell, id, minVersion, note}>}}
 */
export function renderWithNotes(parsed, targetShell) {
    const text = render(parsed, targetShell);
    const notes = [];
    const seen = new Set();

    for (const item of parsed?.items ?? []) {
        if (item.type !== ITEM_OPERATOR) continue;
        const requirement = separatorRequirement(item.id, targetShell);
        // Only warn about a separator that actually made it into the output.
        if (!requirement || seen.has(item.id)) continue;
        const spelling = getSeparatorToken(item.id, targetShell);
        if (!spelling || !text.includes(spelling)) continue;
        seen.add(item.id);
        notes.push(requirement);
    }

    return { text, notes };
}

/**
 * @param {{shell: string, items: Array}} parsed tree from parse()
 * @param {string} targetShell shell to write the command line in
 * @returns {string}
 */
export function render(parsed, targetShell) {
    if (!parsed || !Array.isArray(parsed.items) || !isKnownShell(targetShell)) return "";

    let output = "";
    let pendingOperator = null;

    for (const item of parsed.items) {
        if (item.type === ITEM_OPERATOR) {
            // Remember the most recent separator; it is only written once the
            // next segment turns out to have something to say.
            if (output.length > 0) pendingOperator = item.id ?? SEPARATOR_SEQUENCE;
            continue;
        }

        const text = renderSegment(item, targetShell, parsed.shell);
        if (text.length === 0) continue;

        if (output.length === 0) {
            output = text;
        } else {
            output += joinWith(pendingOperator ?? SEPARATOR_SEQUENCE, targetShell) + text;
        }
        pendingOperator = null;
    }

    // A trailing `|`, `&&` or `;` is either incomplete (still being typed) or
    // redundant, so it is dropped. A trailing background separator is
    // different: it means "run this detached" and carries meaning, so it is
    // kept - as the target shell's spelling, or as a placeholder in CMD, which
    // has none.
    if (pendingOperator === SEPARATOR_BACKGROUND && output.length > 0) {
        output += ` ${getSeparatorToken(SEPARATOR_BACKGROUND, targetShell) ?? noEquivalent(targetShell, SEPARATOR_BACKGROUND)}`;
    }

    return output;
}
