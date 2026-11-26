// The PC text the agent sees with each request (design: docs/superpowers/specs/2026-11-11-pc-agent-design.md,
// "background snapshot"). One pure builder, so the real app and the eval's pretend PC send the very same words.
// It names the screens, the front window and its screen, which screen "the other screen" is when there are exactly
// two, and the open windows by app and title. Never file names, screen text or anything inside a window: titles only.
import type { WindowInfo } from "../control/helper";
import type { ScreenInfo } from "../control/screens";
import { screenOf } from "./readTools";

export interface ContextWindow {
  /** The app's name as the caller knows it (process name in the app, display name in the eval). */
  app: string;
  title: string;
  /** 1-based screen number, null when the window's centre is on no screen. */
  screen: number | null;
  front: boolean;
  minimized: boolean;
  /** An admin (elevated) window: listed so the model knows it is there, never controlled. */
  admin?: boolean;
}

/** Windows listed by name; the rest are counted. Keeps the request's size bounded however much is open. */
export const MAX_CONTEXT_WINDOWS = 15;
/** Characters of one title shown. Titles are written by whatever app or web page owns the window. */
export const MAX_CONTEXT_TITLE = 100;

/** One line, cut: a title must not be able to start lines of its own in the context. */
function cleanTitle(title: string): string {
  // eslint-disable-next-line no-control-regex
  const line = title.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
  return line.length > MAX_CONTEXT_TITLE ? `${line.slice(0, MAX_CONTEXT_TITLE - 1)}…` : line;
}

const cleanApp = (app: string): string => cleanTitle(app).slice(0, 40) || "unknown app";

export function pcContext(screens: number, windows: readonly ContextWindow[]): string {
  const lines = [screens === 1 ? "Screens: 1." : `Screens: ${screens} (screen 1 is the main one).`];
  const front = windows.find((w) => w.front && !w.minimized);
  if (front) {
    lines.push(`In front: ${cleanApp(front.app)} "${cleanTitle(front.title)}"${front.screen !== null ? ` on screen ${front.screen}` : ""}.`);
  } else lines.push("In front: nothing (the desktop).");

  if (screens === 2) {
    if (front?.screen === 1 || front?.screen === 2) {
      const other = front.screen === 1 ? 2 : 1;
      lines.push(`"The other screen" is screen ${other} (the front window is on screen ${front.screen}). To move a window to the other screen, use the screen it is not on.`);
    } else lines.push('"The other screen" for a window is the screen it is not on.');
  }

  if (windows.length === 0) {
    lines.push("Open windows: none.");
    return lines.join("\n");
  }
  const ordered = front ? [front, ...windows.filter((w) => w !== front)] : [...windows];
  lines.push("Open windows (front first):");
  for (const w of ordered.slice(0, MAX_CONTEXT_WINDOWS)) {
    const marks = [cleanApp(w.app)];
    if (w.screen !== null) marks.push(`screen ${w.screen}`);
    if (w === front) marks.push("in front");
    if (w.minimized) marks.push("minimized");
    if (w.admin) marks.push("admin window: can't be controlled");
    lines.push(`- "${cleanTitle(w.title)}" (${marks.join(", ")})`);
  }
  const more = ordered.length - MAX_CONTEXT_WINDOWS;
  if (more > 0) lines.push(`- and ${more} more (list_windows shows all)`);
  return lines.join("\n");
}

/** The app's window list (front first or not) and screens, as pcContext takes them. */
export function contextWindows(wins: readonly WindowInfo[], screens: readonly ScreenInfo[]): ContextWindow[] {
  return wins.map((w) => ({ app: w.process, title: w.title, screen: screenOf(w, screens), front: w.foreground, minimized: w.minimized, admin: w.elevated }));
}
