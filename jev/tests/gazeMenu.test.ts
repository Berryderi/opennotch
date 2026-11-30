import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, vi } from "vitest";
import { gazeMenuItems, prettyHotkey } from "../src/core/gaze/menu";

const handlers = () => ({ toggle: vi.fn(), recalibrate: vi.fn() });
const click = (item: MenuItemConstructorOptions | undefined) =>
  (item?.click as (() => void) | undefined)?.();

describe("prettyHotkey", () => {
  it("writes Control as Ctrl, as the spec and the pill say it", () => {
    expect(prettyHotkey("Control+Alt+G")).toBe("Ctrl+Alt+G");
    expect(prettyHotkey("CommandOrControl+Shift+G")).toBe("Ctrl+Shift+G");
    expect(prettyHotkey("CmdOrCtrl+G")).toBe("Ctrl+G");
    expect(prettyHotkey("Alt+F9")).toBe("Alt+F9");
  });
});

describe("gazeMenuItems", () => {
  it("Windows, off: an unchecked gaze mode item named after its hotkey, and Recalibrate gaze", () => {
    const h = handlers();
    const items = gazeMenuItems({ platform: "win32", on: false, hotkey: "Control+Alt+G", ...h });
    expect(items.map((i) => i.label)).toEqual(["Gaze mode (Ctrl+Alt+G)", "Recalibrate gaze"]);
    expect(items[0]).toMatchObject({ type: "checkbox", checked: false });
    expect(items.every((i) => i.enabled !== false)).toBe(true);
    click(items[0]);
    expect(h.toggle).toHaveBeenCalledTimes(1);
    click(items[1]);
    expect(h.recalibrate).toHaveBeenCalledTimes(1);
  });

  it("Windows, on: the gaze mode item is checked", () => {
    const items = gazeMenuItems({ platform: "win32", on: true, hotkey: "Control+Alt+H", ...handlers() });
    expect(items[0]).toMatchObject({ label: "Gaze mode (Ctrl+Alt+H)", type: "checkbox", checked: true });
  });

  it("Linux: one disabled 'not available' item, no recalibrate, no handlers", () => {
    const h = handlers();
    const items = gazeMenuItems({ platform: "linux", on: false, hotkey: "Control+Alt+G", ...h });
    expect(items).toEqual([{ label: "Gaze mode (not available on this desktop)", enabled: false }]);
  });
});

describe("gazeMenuItems: control modes", () => {
  it("voice control: its own name, no recalibrate, and a Control mode item that opens the home window", () => {
    const h = handlers();
    const openHome = vi.fn();
    const items = gazeMenuItems({ platform: "win32", on: true, hotkey: "Control+Alt+G", kind: "voice", openHome, ...h });
    expect(items.map((i) => i.label)).toEqual(["Voice control (Ctrl+Alt+G)", "Control mode…"]);
    expect(items[0]).toMatchObject({ type: "checkbox", checked: true });
    click(items[1]);
    expect(openHome).toHaveBeenCalledTimes(1);
  });

  it("head pointer: its own name and its own recalibrate item", () => {
    const h = handlers();
    const items = gazeMenuItems({ platform: "win32", on: false, hotkey: "Control+Alt+G", kind: "head", openHome: vi.fn(), ...h });
    expect(items.map((i) => i.label)).toEqual(["Head pointer (Ctrl+Alt+G)", "Recalibrate head pointer", "Control mode…"]);
    click(items[1]);
    expect(h.recalibrate).toHaveBeenCalledTimes(1);
  });

  it("icon mode keeps v1's names", () => {
    const items = gazeMenuItems({ platform: "win32", on: false, hotkey: "Control+Alt+G", kind: "icons", ...handlers() });
    expect(items.map((i) => i.label)).toEqual(["Gaze mode (Ctrl+Alt+G)", "Recalibrate gaze"]);
  });
});
