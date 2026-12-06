"use client";
// Desktop app only: the Claude API key for Jev's cloud brain. The key goes from this field straight to the app's main
// process (preload IPC), never to OpenNotch's server, and is stored encrypted by Windows. The page only ever hears
// back whether a key is saved; the field is cleared after every save.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import type { ClaudeKeyState, DesktopApi } from "./desktopCapture";

const RESULT_TEXT: Record<string, string> = {
  saved: "Saved.",
  invalid: "That doesn't look like a Claude API key (it starts with sk-ant-).",
  unavailable: "Windows can't store it securely right now.",
  failed: "Couldn't save it. Try again.",
  removed: "Removed.",
};

/**
 * What goes to Anthropic once a key is saved, checked against the engine (context.ts: the request and up to
 * MAX_CONTEXT_WINDOWS window titles; tools.ts: read_file, read_screen, look_at_screen) and the landing page.
 */
export const CLAUDE_KEY_SENDS =
  "With a key saved, what you ask, the titles of up to 15 open windows (all of them when it checks what is open), and what OpenNotch reads to answer you (the text of a file or a window, the clipboard, the names of files and folders, a picture of your screen) are sent to Anthropic.";

export function ClaudeKeyRow({ api }: { api: Required<Pick<DesktopApi, "claudeKey">> }) {
  const [state, setState] = useState<ClaudeKeyState | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api.claudeKey("status").then((s) => live && setState(s), () => live && setState({ jev: false, saved: false, result: "failed" }));
    return () => {
      live = false;
    };
  }, [api]);

  const run = async (action: "save" | "remove") => {
    setBusy(true);
    try {
      setState(await api.claudeKey(action, action === "save" ? typed : undefined));
    } catch {
      setState((s) => ({ jev: s?.jev ?? false, saved: s?.saved ?? false, result: "failed" }));
    } finally {
      setTyped("");
      setBusy(false);
    }
  };

  if (!state || !state.jev) return null;
  const note = state.result ? RESULT_TEXT[state.result] : null;
  return (
    <li data-on={state.saved}>
      <span className="desk-dot" aria-hidden="true" />
      {state.saved ? (
        <span>Jev&apos;s Claude brain: key saved{note && state.result !== "saved" ? ` · ${note}` : ""}</span>
      ) : (
        <form
          className="desk-key"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim()) void run("save");
          }}
        >
          <label htmlFor="claude-key">Jev&apos;s Claude brain: paste your Claude API key once</label>
          <input id="claude-key" type="password" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} disabled={busy} />
          <Button type="submit" variant="secondary" disabled={busy || !typed.trim()}>
            Save
          </Button>
          {note ? <span role="status">{note}</span> : null}
          <small className="desk-key__note">{CLAUDE_KEY_SENDS}</small>
        </form>
      )}
      {state.saved ? (
        <Button variant="secondary" onClick={() => void run("remove")} disabled={busy}>
          Remove key
        </Button>
      ) : null}
    </li>
  );
}
