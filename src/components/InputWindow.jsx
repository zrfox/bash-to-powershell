import { useId, useRef, useLayoutEffect } from "react";

import { selectPlaceholderBeforeErase } from "../utils/placeholderSelection.js";

// Hint shown in every window while it is empty.
const PLACEHOLDER_TEXT = "Type a command here and see the equivalent in another window!";

/**
 * One shell's window: a textarea, its caveats, and a close button. It only
 * displays what it is given; which text it shows is decided by the parent
 * (see windowView) and which window counts as the source is the parent's state.
 *
 * @param {object} props
 * @param {string} props.label        shell's display name ("PowerShell 7")
 * @param {string} props.value        text to show
 * @param {Array<{id: string, note: string}>} props.notes
 *        caveats on `value`, listed under the textarea, e.g. "&& needs PowerShell 7"
 * @param {(text: string) => void} props.onTextChange  the user edited this window
 * @param {() => void} props.onRemove                   the user closed this window
 * @param {(el: HTMLTextAreaElement) => () => void} props.registerTextArea
 *        joins the textarea to the size shared by all windows; returns its cleanup
 */
function InputWindow({ label, value, notes, onTextChange, onRemove, registerTextArea }) {
    const inputTextAreaId = useId();
    const notesId = useId();
    const textAreaRef = useRef(null);

    // A layout effect, not a plain one, so the shared size is applied before the
    // browser paints and a window added later never shows up at the wrong size.
    // The returned cleanup stops observing this textarea when the window closes.
    useLayoutEffect(() => registerTextArea(textAreaRef.current), [registerTextArea]);

    return (
        <div className="input-window">
            <div className="close-button-container">
                <button className="close-button" aria-label={`Close ${label} window`} onClick={onRemove}>
                    x
                </button>
            </div>
            <label className="input-window-label" htmlFor={inputTextAreaId}>
                {label}
            </label>
            <textarea
                ref={textAreaRef}
                id={inputTextAreaId}
                placeholder={PLACEHOLDER_TEXT}
                // Shell commands, not prose: no red squiggles under `Get-ChildItem`,
                // and no mobile keyboard turning `ls` into `Ls`, which bash would
                // not recognise.
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                aria-describedby={notes.length > 0 ? notesId : undefined}
                onKeyDown={selectPlaceholderBeforeErase}
                onChange={e => onTextChange(e.currentTarget.value)}
                value={value}
            />
            {notes.length > 0 ? (
                <ul id={notesId} className="shell-notes">
                    {notes.map(({ id, note }) => (
                        <li key={id}>⚠ {note}</li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}

export default InputWindow;
