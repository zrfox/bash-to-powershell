/**
 * windowView.js
 *
 * What one window shows. The window the user typed in shows that text exactly
 * as typed; every other window shows the shared parse tree written in its own
 * shell, plus the caveats that go with the line it just wrote (renderWithNotes).
 *
 * Before anyone has typed there is no source window: every window renders the
 * empty tree and stays empty, which is what lets its placeholder hint show.
 */

import { renderWithNotes } from "../translator/index.js";

// Shared so the source window does not allocate a new array on every keystroke.
const NO_NOTES = Object.freeze([]);

/**
 * @param {object} args
 * @param {string} args.shell        shell this window writes in
 * @param {string} args.text         text as typed in the source window
 * @param {object} args.parsedLine   parse tree of `text`, from parse()
 * @param {boolean} args.isSource    true when `text` was typed in this window
 * @returns {{value: string, notes: Array<{id: string, note: string}>}}
 */
export function windowView({ shell, text, parsedLine, isSource }) {
    if (isSource) return { value: text, notes: NO_NOTES };

    const { text: value, notes } = renderWithNotes(parsedLine, shell);
    return { value, notes };
}
