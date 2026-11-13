import { useState } from "react";
import { nanoid } from "nanoid";

import InputWindow from "../components/InputWindow";
import languages from "../data/languages.json";

import { parse } from "../translator/index.js";

import { ENABLED_SHELLS } from "../config/shells";

import { useSyncedTextAreaSize } from "../hooks/useSyncedTextAreaSize";

import { windowView } from "../utils/windowView.js";

// Display name of a shell ("PowerShell 7"), falling back to its id.
const shellLabel = shell => languages[shell]?.label ?? shell;

function HomePage() {
    const [inputWindows, setInputWindows] = useState([
        { id: nanoid(), language: "bash" },
        { id: nanoid(), language: "powershell" },
    ]);
    const [dialogOpen, setDialog] = useState(false);
    // Window the text below was typed in. Focusing another window changes
    // nothing; it only becomes the source once the user edits there.
    const [sourceWindowId, setSourceWindowId] = useState();
    // Text exactly as typed in the source window. Empty until the user types,
    // which is when every window shows its placeholder hint.
    const [text, setText] = useState("");
    // Parse tree of that text. It is shell independent, so every other window
    // renders itself from this one tree instead of re-parsing the input.
    const [parsedLine, setParsedLine] = useState(() => parse("", "bash"));
    // maintains uniform window size for all InputWindows
    const [lockWindows, setLockWindows] = useState(true);
    const registerTextArea = useSyncedTextAreaSize(lockWindows); // must come after lockWindows

    function openDialog() {
        setDialog(true);
    }

    function closeDialog() {
        setDialog(false);
    }

    function addInputWindow(languageName) {
        closeDialog();
        setInputWindows(prev => [...prev, { id: nanoid(), language: languageName }]);
    }

    function removeInputWindow(id) {
        setInputWindows(prev => prev.filter(w => w.id !== id));
    }

    // Single entry point for user input: store the raw text and parse it once
    // in the shell it was typed in. The window that was edited becomes the
    // source the other windows are translated from.
    function editInputWindow(inputWindow, inputText) {
        setText(inputText);
        setParsedLine(parse(inputText, inputWindow.language));
        setSourceWindowId(inputWindow.id);
    }

    function setLockWindowsHandler() {
        setLockWindows(prev => !prev);
    }

    return (
        <>
            <div className="outside-input-container-right"></div>
            <p className="page-note">
                PowerShell here means <strong>PowerShell 7</strong>. The <code>&amp;&amp;</code> and
                <code>||</code> separators were added in 7; Windows ships PowerShell 5.1 by
                default, where those two are a syntax error - use <code>;</code> there, or
                install PowerShell 7. A window that uses them says so underneath.
            </p>
            <div className="input-windows-container">
                <div>
                    <button className="lock-button" onClick={setLockWindowsHandler}>
                        {lockWindows ? "\u{1F512}" : "\u{1F513}"} Window
                    </button>
                </div>
                <div className="add-dialog-container">
                    {dialogOpen ? (
                        <div role="dialog" className="dialogue">
                            {Object.entries(languages)
                                .filter(([languageName]) => ENABLED_SHELLS.some(shell => shell.id === languageName))
                                .map(([languageName]) => (
                                    <button key={languageName} onClick={() => addInputWindow(languageName)}>
                                        {languageName}
                                    </button>
                                ))}
                            <button className="close-button" onClick={closeDialog}>
                                x
                            </button>
                        </div>
                    ) : null}
                    <button className="add-button" onClick={openDialog}>
                        Add
                    </button>
                </div>
                {inputWindows.map(inputWindow => {
                    const { value, notes } = windowView({
                        shell: inputWindow.language,
                        text,
                        parsedLine,
                        isSource: inputWindow.id === sourceWindowId,
                    });
                    return (
                        <InputWindow
                            key={inputWindow.id}
                            label={shellLabel(inputWindow.language)}
                            value={value}
                            notes={notes}
                            onTextChange={inputText => editInputWindow(inputWindow, inputText)}
                            onRemove={() => removeInputWindow(inputWindow.id)}
                            registerTextArea={registerTextArea}
                        />
                    );
                })}
            </div>
        </>
    );
}

export default HomePage;
