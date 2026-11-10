/**
 * parser.js
 *
 * Turns the token stream into a small, shell independent tree that the
 * renderer can replay into any other shell.
 *
 *   parse("ls -la | grep -n foo", "bash")
 *     -> { shell: "bash", source: "...", items: [
 *            { type: "segment", commandId: "list-directory", nodes: [...] },
 *            { type: "operator", value: "|" },
 *            { type: "segment", commandId: "search-text",   nodes: [...] } ] }
 *
 * Rules implemented here (these are the product rules, kept in one place):
 *   1. A segment is the run of words between two separators.
 *   2. The command is the first token in the segment that the *source* shell
 *      knows, by primary name or alias. Tokens before it produce no output,
 *      and a segment with no known command produces no output at all.
 *   3. A token that does not start with a flag prefix is an argument and is
 *      passed through unchanged (quotes included).
 *   4. A token that does start with a flag prefix is resolved against the
 *      current command's own flags. Bundled short flags (`-la`) are expanded
 *      only for shells that allow bundling, and only when every letter is a
 *      flag of that command; otherwise the whole token is unknown.
 *   5. Anything flag-shaped that cannot be resolved becomes an unknown-flag
 *      node, which the renderer prints as `<unknown flag: TOKEN>`.
 *   6. Separators are kept by shared id (`pipe`, `and-then`, `or-else`,
 *      `sequence`, `background`, `newline`) rather than by the character the
 *      source shell used, because the shells disagree: `;` in bash and
 *      PowerShell is `&` in CMD, and CMD has no background separator.
 *   7. A `<no SHELL equivalent: ID>` placeholder this tool printed is read
 *      back as the command or flag it names, so every window gets its own
 *      spelling of it again instead of a copy of another window's placeholder.
 *   8. An argument that contains `$` or `%` is read in the rules of the shell
 *      it was typed in: `$HOME` is a variable in bash and PowerShell but plain
 *      text in CMD, `%PATH%` the other way round. The node keeps its `raw` text
 *      and gains `parts` (text / variable / raw, see words.js), which is what
 *      each target shell writes its own spelling from. Words without either
 *      character are untouched.
 */

import {
    expandBundledFlags,
    getCommand,
    isKnownShell,
    looksLikeFlag,
    lookupCommandId,
    lookupFlagId,
} from "./dictionary.js";
import { isSeparatorId, lookupSeparatorId } from "./separators.js";
import { TOKEN_OPERATOR, tokenize } from "./tokenizer.js";
import { decodeWord } from "./words.js";

export const NODE_COMMAND = "command";
export const NODE_FLAG = "flag";
export const NODE_UNKNOWN_FLAG = "unknownFlag";
export const NODE_ARGUMENT = "argument";

export const ITEM_SEGMENT = "segment";
export const ITEM_OPERATOR = "operator";

function emptySegment() {
    return { type: ITEM_SEGMENT, commandId: null, nodes: [] };
}

/**
 * @param {string} input raw text of the window being typed in
 * @param {string} shell id of that window's shell ("bash", "powershell", ...)
 * @returns {{shell: string, source: string, items: Array}}
 */
export function parse(input, shell) {
    const source = typeof input === "string" ? input : "";
    const items = [];

    if (!isKnownShell(shell)) return { shell, source, items };

    let segment = emptySegment();

    for (const token of tokenize(source, shell)) {
        if (token.type === TOKEN_OPERATOR) {
            items.push(segment, separatorItem(token.separatorId, token.value));
            segment = emptySegment();
            continue;
        }

        // Rule 7: `<no cmd equivalent: background>` read back in a CMD window
        // is the separator it names, not an argument.
        if (isSeparatorId(token.placeholderId)) {
            items.push(segment, separatorItem(token.placeholderId, token.value));
            segment = emptySegment();
            continue;
        }

        addWord(segment, token, shell);
    }

    items.push(segment);
    return { shell, source, items };
}

/**
 * Separators are stored by id (`sequence`), not by the character the source
 * shell happened to use, so the renderer can write each target shell's own
 * spelling: bash `;` -> CMD `&` -> PowerShell `;`.
 */
function separatorItem(separatorId, raw) {
    return { type: ITEM_OPERATOR, id: separatorId ?? lookupSeparatorId(raw, "bash"), value: raw };
}

const QUOTES = ["'", '"'];

/**
 * An argument is the user's own text, but whether that text *stays* text
 * depends on the shell: `a;b` is one word in CMD and two statements in bash.
 * So a wholly quoted argument is remembered as its quote plus its contents,
 * and the renderer decides whether the target shell needs those quotes. That
 * is also what stops quotes from piling up on every hop.
 */
function argumentNode(raw, placeholder = false, shell = null) {
    // `<unknown flag: -lz>` and the user's own `< in.txt >` are one token and
    // are never quoted; they are not text the target shell would misread.
    if (placeholder) return { type: NODE_ARGUMENT, raw, placeholder: true };

    // Rule 8: `$` and `%` mean different things in each shell, so the word is
    // read once here and never copied across as text.
    const decoded = shell ? decodeWord(raw, shell) : null;
    if (decoded) {
        return decoded.quote
            ? { type: NODE_ARGUMENT, raw, parts: decoded.parts, quote: decoded.quote, value: raw.slice(1, -1) }
            : { type: NODE_ARGUMENT, raw, parts: decoded.parts };
    }

    const quote = raw.length >= 2 && QUOTES.includes(raw[0]) && raw[raw.length - 1] === raw[0]
        ? raw[0]
        : null;
    const value = quote ? raw.slice(1, -1) : raw;
    // `"a"b"` is quoted in the middle as well; leave that one alone.
    if (quote && value.includes(quote)) return { type: NODE_ARGUMENT, raw };
    return quote ? { type: NODE_ARGUMENT, raw, quote, value } : { type: NODE_ARGUMENT, raw };
}

function addWord(segment, token, shell) {
    const raw = token.value;

    // Rule 2: still hunting for the command that gives the rest of the segment
    // its meaning. Unknown leading words (sudo, time, a typo...) are dropped.
    // Rule 6: a no-equivalent placeholder is the command it names.
    if (segment.commandId === null) {
        const commandId = lookupCommandId(raw, shell) ?? getCommand(token.placeholderId)?.id;
        if (commandId) {
            segment.commandId = commandId;
            segment.nodes.push({ type: NODE_COMMAND, id: commandId, raw });
        }
        return;
    }

    // Rule 6: a no-equivalent placeholder is the flag it names, not text.
    if (token.placeholderId) {
        segment.nodes.push({ type: NODE_FLAG, id: token.placeholderId, commandId: segment.commandId, raw });
        return;
    }

    // Rule 3: quoted text is never a flag, even when it starts with a dash, and
    // an `<unknown flag: ...>` placeholder travels back unchanged.
    if (token.quoted || token.placeholder || !looksLikeFlag(raw, shell)) {
        segment.nodes.push(argumentNode(raw, token.placeholder === true, shell));
        return;
    }

    // Rule 4: resolve the flag inside this command only.
    const flagId = lookupFlagId(segment.commandId, raw, shell);
    if (flagId) {
        segment.nodes.push({ type: NODE_FLAG, id: flagId, commandId: segment.commandId, raw });
        return;
    }

    const bundled = expandBundledFlags(segment.commandId, raw, shell);
    if (bundled) {
        for (const id of bundled) {
            segment.nodes.push({ type: NODE_FLAG, id, commandId: segment.commandId, raw, bundledIn: raw });
        }
        return;
    }

    // Rule 5.
    segment.nodes.push({ type: NODE_UNKNOWN_FLAG, raw });
}
