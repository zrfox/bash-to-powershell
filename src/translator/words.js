/**
 * words.js
 *
 * Reads an argument that contains `$` or `%` in the rules of the shell it was
 * typed in, and writes it again in the rules of another one.
 *
 * An argument is a list of **parts**, not a string:
 *
 *   { kind: "text",     value }            plain text in the source shell
 *   { kind: "variable", name, id? }        a variable (`id` when well known)
 *   { kind: "raw",      value }            live syntax we do not model: `$(date)`,
 *                                          `$1`, `${X:-d}`, `$true`, `%ERRORLEVEL%`
 *
 * What each part *is* depends on the shell that read it and on the quotes it
 * sat inside, which is the whole point:
 *
 *   echo $HOME        cmd    -> [text "$HOME"]
 *   echo $HOME        bash   -> [variable HOME]
 *   echo '$HOME'      bash   -> [text "$HOME"]
 *   echo %PATH%       cmd    -> [variable PATH]
 *   echo %PATH%       bash   -> [text "%PATH%"]
 *
 * A `raw` part is copied across as it was written. It is neither translated nor
 * quoted - the same pass-through every other piece of out-of-scope syntax gets.
 *
 * Quotes are never copied from one shell to the next. They are *derived* from
 * the parts: an argument is quoted when the target shell would misread it
 * unquoted (whitespace, a separator, a `$` that would expand, a variable glued
 * to text in PowerShell ...), with the quote that protects it. A quote the
 * user typed around text that needed no protection in the shell it came from
 * stays, as before; a quote the source shell needed for itself is dropped when
 * the target does not need it. So `a;b` -> `"a;b"` -> `a;b` and
 * `$HOME` -> `'$HOME'` -> `$HOME`: quotes come and go with the need, they do
 * not pile up.
 */

import { quoteCharsOf, separatorSpellingsOf } from "./separators.js";
import { getVariableName, isAutomaticVariable, lookupVariableId, variableSyntaxOf } from "./variables.js";

export const PART_TEXT = "text";
export const PART_VARIABLE = "variable";
export const PART_RAW = "raw";

const SIGIL = /[$%]/;
const POSIX_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PS_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CMD_NAME = /^%([A-Za-z_][A-Za-z0-9_()]*)%/;

/** True when the text has a character that is a variable in *some* shell. */
export function hasSigil(raw) {
    return typeof raw === "string" && SIGIL.test(raw);
}

/* ------------------------------------------------------------------ parts */

class PartBuilder {
    constructor() {
        this.parts = [];
        this.buffer = "";
    }

    text(value) {
        this.buffer += value;
    }

    push(part) {
        this.flush();
        this.parts.push(part);
    }

    flush() {
        if (this.buffer.length > 0) this.parts.push({ kind: PART_TEXT, value: this.buffer });
        this.buffer = "";
    }

    done() {
        this.flush();
        return this.parts;
    }
}

function variablePart(name, shell) {
    const id = lookupVariableId(name, shell);
    return id ? { kind: PART_VARIABLE, name, id } : { kind: PART_VARIABLE, name };
}

const rawPart = value => ({ kind: PART_RAW, value });

/** Index of the `)` that closes the `(` at `open`; the end of the text if none. */
function matchParen(text, open) {
    let depth = 0;
    for (let index = open; index < text.length; index += 1) {
        if (text[index] === "(") depth += 1;
        else if (text[index] === ")" && (depth -= 1) === 0) return index;
    }
    return text.length - 1;
}

/** Which quote, if any, wraps the whole word: `"a $b"` yes, `a"b"` no. */
function wholeQuote(regions, raw) {
    if (regions.length !== 1) return null;
    const [start, end, char] = regions[0];
    return start === 0 && end === raw.length - 1 ? char : null;
}

/* ----------------------------------------------------------------- decode */

/**
 * @param {string} raw    the word exactly as typed, quotes included
 * @param {string} shell  shell it was typed in
 * @returns {{parts: Array, quote: string|null} | null} null when the word has
 *          no `$` or `%` and is therefore passed through as before
 */
export function decodeWord(raw, shell) {
    if (!hasSigil(raw)) return null;
    const syntax = variableSyntaxOf(shell)?.syntax;
    if (syntax === "posix") return decodePosix(raw, shell);
    if (syntax === "powershell") return decodePowerShell(raw, shell);
    if (syntax === "cmd") return decodeCmd(raw, shell);
    return null;
}

function decodePosix(raw, shell) {
    const builder = new PartBuilder();
    const regions = [];
    let quote = null;
    let opened = 0;
    let index = 0;

    while (index < raw.length) {
        const char = raw[index];

        if (quote === "'") {
            if (char === "'") {
                regions.push([opened, index, "'"]);
                quote = null;
            } else {
                builder.text(char);
            }
            index += 1;
            continue;
        }

        if (char === "\\") {
            const next = raw[index + 1];
            if (next === undefined) {
                builder.text("\\");
                index += 1;
            } else if (next === "\n") {
                index += 2; // a line continuation
            } else if (quote === '"' && !"$`\"\\".includes(next)) {
                // inside double quotes a backslash is only an escape before these four
                builder.text("\\");
                index += 1;
            } else {
                builder.text(next);
                index += 2;
            }
            continue;
        }

        if (quote === null && (char === "'" || char === '"')) {
            quote = char;
            opened = index;
            index += 1;
            continue;
        }
        if (quote === '"' && char === '"') {
            regions.push([opened, index, '"']);
            quote = null;
            index += 1;
            continue;
        }

        if (char === "$") {
            index = readPosixDollar(raw, index, builder, shell);
            continue;
        }

        if (char === "`") {
            // old style command substitution: live syntax, not modelled
            const close = raw.indexOf("`", index + 1);
            if (close > index) {
                builder.push(rawPart(raw.slice(index, close + 1)));
                index = close + 1;
                continue;
            }
        }

        builder.text(char);
        index += 1;
    }

    return { parts: builder.done(), quote: wholeQuote(regions, raw) };
}

function readPosixDollar(raw, index, builder, shell) {
    const next = raw[index + 1];

    if (next === "{") {
        const close = raw.indexOf("}", index + 2);
        if (close < 0) {
            builder.text("$");
            return index + 1;
        }
        const inner = raw.slice(index + 2, close);
        // `${HOME}` is the variable; `${X:-d}` and friends are real syntax.
        builder.push(
            POSIX_NAME.test(inner) && !isAutomaticVariable(inner, shell)
                ? variablePart(inner, shell)
                : rawPart(raw.slice(index, close + 1)),
        );
        return close + 1;
    }

    if (next === "(") {
        const close = matchParen(raw, index + 1);
        builder.push(rawPart(raw.slice(index, close + 1)));
        return close + 1;
    }

    if (next !== undefined && /[A-Za-z_]/.test(next)) {
        let end = index + 1;
        while (end < raw.length && /[A-Za-z0-9_]/.test(raw[end])) end += 1;
        const name = raw.slice(index + 1, end);
        builder.push(isAutomaticVariable(name, shell) ? rawPart(`$${name}`) : variablePart(name, shell));
        return end;
    }

    if (next !== undefined && /[0-9@*#?$!-]/.test(next)) {
        builder.push(rawPart(`$${next}`)); // $1, $@, $?, $$ ... positional and special parameters
        return index + 2;
    }

    builder.text("$");
    return index + 1;
}

function decodePowerShell(raw, shell) {
    const builder = new PartBuilder();
    const regions = [];
    let quote = null;
    let opened = 0;
    let index = 0;

    while (index < raw.length) {
        const char = raw[index];

        if (quote === "'") {
            if (char === "'" && raw[index + 1] === "'") {
                builder.text("'"); // '' is a single quote inside single quotes
                index += 2;
            } else if (char === "'") {
                regions.push([opened, index, "'"]);
                quote = null;
                index += 1;
            } else {
                builder.text(char);
                index += 1;
            }
            continue;
        }

        if (char === "`") {
            const next = raw[index + 1];
            if (next === undefined) {
                builder.text("`");
                index += 1;
            } else if ("$`\"'".includes(next)) {
                builder.text(next);
                index += 2;
            } else {
                builder.push(rawPart(`\`${next}`)); // `n, `t ... are escapes we do not decode
                index += 2;
            }
            continue;
        }

        if (quote === null && (char === "'" || char === '"')) {
            quote = char;
            opened = index;
            index += 1;
            continue;
        }
        if (quote === '"' && char === '"') {
            if (raw[index + 1] === '"') {
                builder.text('"');
                index += 2;
            } else {
                regions.push([opened, index, '"']);
                quote = null;
                index += 1;
            }
            continue;
        }

        if (char === "$") {
            index = readPowerShellDollar(raw, index, builder, quote, shell);
            continue;
        }

        builder.text(char);
        index += 1;
    }

    return { parts: builder.done(), quote: wholeQuote(regions, raw) };
}

/** `env:NAME`, `global:x`, `HOME` -> a variable part, or a raw one for what has no stand-in. */
function powerShellVariable(name, written, shell) {
    const scoped = /^([A-Za-z_]\w*):(.+)$/.exec(name);
    if (scoped) {
        const scope = scoped[1].toLowerCase();
        if (scope === "env") {
            const id = lookupVariableId(name, shell);
            return id ? { kind: PART_VARIABLE, name: scoped[2], id } : { kind: PART_VARIABLE, name: scoped[2] };
        }
        // $global:x / $script:x are ordinary variables; $function:x, $alias:x are not
        if (["global", "script", "local", "private"].includes(scope)) return variablePart(scoped[2], shell);
        return rawPart(written);
    }
    if (isAutomaticVariable(name, shell)) return rawPart(written);
    return variablePart(name, shell);
}

function readPowerShellDollar(raw, index, builder, quote, shell) {
    const next = raw[index + 1];

    if (next === "{") {
        const close = raw.indexOf("}", index + 2);
        if (close < 0) {
            builder.text("$");
            return index + 1;
        }
        const inner = raw.slice(index + 2, close).replace(/`(.)/g, "$1");
        builder.push(inner.length > 0 ? powerShellVariable(inner, raw.slice(index, close + 1), shell) : rawPart(raw.slice(index, close + 1)));
        return close + 1;
    }

    if (next === "(") {
        const close = matchParen(raw, index + 1);
        builder.push(rawPart(raw.slice(index, close + 1))); // a sub-expression
        return close + 1;
    }

    if (next !== undefined && /[A-Za-z_]/.test(next)) {
        const match = /^[A-Za-z_]\w*(?::[A-Za-z_]\w*)?/.exec(raw.slice(index + 1));
        const name = match[0];
        const end = index + 1 + name.length;
        // Unquoted, `$x.Length` and `$x[0]` are member access and indexing.
        if (quote === null && (/^\.[A-Za-z_]/.test(raw.slice(end)) || raw[end] === "[")) {
            builder.push(rawPart(raw.slice(index)));
            return raw.length;
        }
        builder.push(powerShellVariable(name, raw.slice(index, end), shell));
        return end;
    }

    if (next === "?" || next === "$" || next === "^") {
        builder.push(rawPart(`$${next}`));
        return index + 2;
    }

    if (next !== undefined && /[0-9]/.test(next)) {
        const digits = /^[0-9]+/.exec(raw.slice(index + 1))[0];
        builder.push(rawPart(`$${digits}`)); // $1 is a variable, just not one we can name elsewhere
        return index + 1 + digits.length;
    }

    builder.text("$");
    return index + 1;
}

function decodeCmd(raw, shell) {
    const builder = new PartBuilder();
    const regions = [];
    let quoted = false;
    let opened = 0;
    let index = 0;

    while (index < raw.length) {
        const char = raw[index];

        if (char === '"') {
            if (quoted) regions.push([opened, index, '"']);
            else opened = index;
            quoted = !quoted;
            index += 1;
            continue;
        }

        // Outside quotes `^` makes the next character plain text (`^%`, `^&`, `^^`).
        if (!quoted && char === "^") {
            if (index + 1 < raw.length) builder.text(raw[index + 1]);
            index += 2;
            continue;
        }

        if (char === "%") {
            const match = CMD_NAME.exec(raw.slice(index));
            if (match) {
                const name = match[1];
                builder.push(isAutomaticVariable(name, shell) ? rawPart(match[0]) : variablePart(name, shell));
                index += match[0].length;
                continue;
            }
        }

        builder.text(char); // `$` is just a character in CMD
        index += 1;
    }

    return { parts: builder.done(), quote: wholeQuote(regions, raw) };
}

/* ----------------------------------------------------------------- encode */

const textOf = parts => parts.filter(part => part.kind === PART_TEXT).map(part => part.value).join("");
const isLive = part => part.kind !== PART_TEXT;

/**
 * Why an argument cannot be written bare in `shell`. Quoting is what answers
 * every one of these, except a CMD `%`, which a quote cannot protect.
 */
function needsProtection(parts, shell) {
    const syntax = variableSyntaxOf(shell);
    const text = textOf(parts);
    const live = parts.some(isLive);
    const reasons = {
        // text that would start a variable here
        sigil: syntax.syntax !== "cmd" && syntax.textSigils.some(sigil => text.includes(sigil)),
        whitespace: /\s/.test(text),
        separator: separatorSpellingsOf(shell).some(spelling => text.includes(spelling)),
        // A quote that is only text would open a string, and a backtick is an escape in
        // PowerShell and a command substitution in bash (CMD has no way to write either).
        // Only words that hold a `$` or `%` get here, so a bare backtick elsewhere is left as typed.
        quote: syntax.syntax !== "cmd" && [...quoteCharsOf(shell), "`"].some(char => text.includes(char)),
        // bash drops a bare backslash in front of an ordinary character
        backslash: syntax.syntax === "posix" && text.includes("\\"),
        // PowerShell only expands a variable glued to other text inside a string
        compound: syntax.syntax === "powershell" && live && parts.length > 1,
    };
    return { ...reasons, any: Object.values(reasons).some(Boolean) };
}

function chooseQuote(node, target, source, context) {
    const { parts } = node;
    const syntax = variableSyntaxOf(target);
    const text = textOf(parts);
    const live = parts.some(isLive);
    const needs = needsProtection(parts, target);
    const sourceNeeded = needsProtection(parts, source).any;
    const typed = node.quote ?? null;
    const literal = syntax.literalQuote ?? null;

    // Nothing expands inside the literal quote, and bash cannot hold a `'` in one.
    const literalFits = literal !== null && !live && (syntax.syntax === "powershell" || !text.includes("'"));

    // Plain text that holds a `$` (or a backslash bash would eat) reads best in
    // the quote that keeps it plain.
    if ((needs.sigil || needs.backslash) && literalFits) return literal;

    // In CMD a caret is a literal inside quotes, so quotes that only wrap an
    // escaped `%` would make it worse: `100^%`, not `"100"^%`.
    if (syntax.syntax === "cmd" && context.escapePercent && text.includes("%") && !needs.any) return null;

    // A quote the user typed stays unless only the source shell needed it.
    if (typed && quoteCharsOf(target).includes(typed) && (typed !== literal || literalFits) && (needs.any || !sourceNeeded)) {
        return typed;
    }

    if (!needs.any) return null;
    if (syntax.syntax === "cmd" || live) return '"';

    // The first quote the target knows that the text does not already contain.
    const chars = quoteCharsOf(target);
    return chars.find(candidate => !text.includes(candidate)) ?? chars[0];
}

const isPosixIdentifier = name => POSIX_NAME.test(name);

function escapePosixDouble(value) {
    let out = "";
    for (let index = 0; index < value.length; index += 1) {
        const char = value[index];
        if (char === "$" || char === "`" || char === '"') out += `\\${char}`;
        else if (char === "\\") {
            const next = value[index + 1];
            // a backslash that ends the text would escape what follows it
            out += next === undefined || "$`\"\\".includes(next) ? "\\\\" : "\\";
        } else out += char;
    }
    return out;
}

const escapePowerShellDouble = value => value.replace(/[`"$]/g, match => `\`${match}`);

function posixVariable(part, next) {
    const name = (part.id && getVariableName(part.id, "bash")) || part.name;
    if (!isPosixIdentifier(name)) return `$(printenv '${name.replace(/'/g, "'\\''")}')`;
    const glued = next && next.kind === PART_TEXT && /^[A-Za-z0-9_]/.test(next.value);
    return glued ? `\${${name}}` : `$${name}`;
}

function encodePowerShellVariable(part, next, syntax) {
    const known = part.id && getVariableName(part.id, "powershell");
    const name = known || `${syntax.scope ?? ""}${part.name}`;
    const bare = name.replace(/^[A-Za-z_]\w*:/, "");
    const glued = next && next.kind === PART_TEXT && /^[\p{L}\p{N}_:?]/u.test(next.value);
    return glued || !PS_NAME.test(bare) ? `\${${name}}` : `$${name}`;
}

function encodePosix(parts, quote) {
    return parts
        .map((part, index) => {
            if (part.kind === PART_RAW) return part.value;
            if (part.kind === PART_VARIABLE) return posixVariable(part, parts[index + 1]);
            if (quote === '"') return escapePosixDouble(part.value);
            if (quote === "'") return part.value.replace(/'/g, "'\\''");
            return part.value;
        })
        .join("");
}

function encodePowerShell(parts, quote, syntax) {
    return parts
        .map((part, index) => {
            if (part.kind === PART_RAW) return part.value;
            if (part.kind === PART_VARIABLE) return encodePowerShellVariable(part, parts[index + 1], syntax);
            if (quote === '"') return escapePowerShellDouble(part.value);
            if (quote === "'") return part.value.replace(/'/g, "''");
            return part.value;
        })
        .join("");
}

/**
 * CMD. A `%` in plain text is written `^%`, which keeps it from pairing with
 * another `%` into a variable. A caret is a literal inside quotes, so a quoted
 * word steps out of its quotes around the `%`: `"50"^%" off"`.
 */
function encodeCmd(parts, quote, escapePercent) {
    const pieces = []; // { quoted: boolean, text: string }
    const add = (text, quoted) => {
        const last = pieces[pieces.length - 1];
        if (last && last.quoted === quoted) last.text += text;
        else pieces.push({ quoted, text });
    };

    for (const part of parts) {
        if (part.kind === PART_RAW) {
            add(part.value, true);
        } else if (part.kind === PART_VARIABLE) {
            const name = (part.id && getVariableName(part.id, "cmd")) || part.name;
            add(`%${name}%`, true);
        } else {
            for (const char of part.value) {
                if (char === "%" && escapePercent) add("^%", false);
                else if (char === "^" && !quote) add("^^", false);
                else add(char, true);
            }
        }
    }

    if (!quote) return pieces.map(piece => piece.text).join("");
    // quoted runs only; an escaped `%` stays outside them
    return pieces.map(piece => (piece.quoted ? `${quote}${piece.text}${quote}` : piece.text)).join("");
}

/**
 * Number of `%` this word contributes to a CMD line: plain-text ones count
 * once, a variable counts twice (`%NAME%`). The renderer needs the total for
 * the whole line to know whether a plain-text `%` could pair with another.
 */
export function percentsIn(parts) {
    let count = 0;
    for (const part of parts) {
        if (part.kind === PART_VARIABLE) count += 2;
        else count += (part.value.match(/%/g) ?? []).length;
    }
    return count;
}

export function textPercentsIn(parts) {
    return parts.filter(part => part.kind === PART_TEXT).reduce((sum, part) => sum + (part.value.match(/%/g) ?? []).length, 0);
}

/**
 * @param {{parts: Array, quote?: string}} node  argument node from the parser
 * @param {string} target  shell to write it in
 * @param {string} source  shell it was read in
 * @param {{escapePercent?: boolean}} context  what the line it sits on needs
 * @returns {string}
 */
export function encodeWord(node, target, source, context = {}) {
    const syntax = variableSyntaxOf(target);
    if (!syntax || !Array.isArray(node.parts)) return node.raw;

    const quote = chooseQuote(node, target, source, context);

    if (syntax.syntax === "cmd") return encodeCmd(node.parts, quote, context.escapePercent === true);

    const body = syntax.syntax === "powershell"
        ? encodePowerShell(node.parts, quote, syntax)
        : encodePosix(node.parts, quote);
    return quote ? `${quote}${body}${quote}` : body;
}
