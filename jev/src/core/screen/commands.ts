// What a cursor-mode voice command asks for. Browser-safe.

/** Wheel notches for "scroll down" / "scroll up", about one screen (start value; Phase 0 measured it). [[SCROLL_NOTCHES]] */
export const SCROLL_NOTCHES = 10;

export type ClickCommand = "click" | "double" | "right";
export type ScrollCommand = "scrollDown" | "scrollUp";
export type CursorCommand = ClickCommand | ScrollCommand;
