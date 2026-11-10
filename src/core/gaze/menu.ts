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

/** What the hotkey starts: voice control, the head pointer, or v1's icon highlight (head mode with gazeMode "icons"). */
export type ControlKind = "voice" | "head" | "icons";

export interface GazeMenuOptions {
  platform: Platform;
  /** The control mode is not off. */
  on: boolean;
  hotkey: string;
  /** Absent: icons, v1's name. */
  kind?: ControlKind;
  toggle(): void;
  recalibrate(): void;
  /** Opens the home window where the mode is chosen. */
  openHome?(): void;
}

const KIND_LABEL: Record<ControlKind, string> = { voice: "Voice control", head: "Head pointer", icons: "Gaze mode" };

export function gazeMenuItems({ platform, on, hotkey, kind = "icons", toggle, recalibrate, openHome }: GazeMenuOptions): MenuItemConstructorOptions[] {
  // Linux desktops have no icon positions to read yet (spec: Ubuntu).
  if (platform !== "win32") return [{ label: "Gaze mode (not available on this desktop)", enabled: false }];
  const items: MenuItemConstructorOptions[] = [{ label: `${KIND_LABEL[kind]} (${prettyHotkey(hotkey)})`, type: "checkbox", checked: on, click: () => toggle() }];
  if (kind !== "voice") items.push({ label: kind === "head" ? "Recalibrate head pointer" : "Recalibrate gaze", click: () => recalibrate() });
  if (openHome) items.push({ label: "Control mode…", click: () => openHome() });
  return items;
}
