// The gaze part of the tray menu, kept pure so each platform and state is unit-tested.
import type { MenuItemConstructorOptions } from "electron";
import type { Platform } from "../platform";

/** Electron accelerator → how the spec and the pill write it ("Control+Alt+G" → "Ctrl+Alt+G"). */
export function prettyHotkey(accelerator: string): string {
  return accelerator
    .split("+")
    .map((key) => (/^(Control|Ctrl|CommandOrControl|CmdOrCtrl)$/i.test(key) ? "Ctrl" : key))
    .join("+");
}

export interface GazeMenuOptions {
  platform: Platform;
  /** Gaze mode is not off. */
  on: boolean;
  hotkey: string;
  toggle(): void;
  recalibrate(): void;
}

export function gazeMenuItems({ platform, on, hotkey, toggle, recalibrate }: GazeMenuOptions): MenuItemConstructorOptions[] {
  // Linux desktops have no icon positions to read yet (spec: Ubuntu).
  if (platform !== "win32") return [{ label: "Gaze mode (not available on this desktop)", enabled: false }];
  return [
    { label: `Gaze mode (${prettyHotkey(hotkey)})`, type: "checkbox", checked: on, click: () => toggle() },
    { label: "Recalibrate gaze", click: () => recalibrate() },
  ];
}
