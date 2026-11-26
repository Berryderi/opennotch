import { describe, expect, it } from "vitest";
import { describeCall, workingText } from "../src/core/agent/describe";
import { routeTools } from "../src/core/agent/router";
import { SETTINGS_PAGES, SETTINGS_PAGE_NAMES } from "../src/core/agent/settingsPages";
import { toolByName } from "../src/core/agent/tools";
import { moreSetup } from "./agentMoreSetup";

function settings(opened = true) {
  const uris: string[] = [];
  const setup = moreSetup({ openSettings: async (uri) => (uris.push(uri), opened) });
  return { ...setup, uris };
}

describe("the Settings pages the agent may open", () => {
  it("are fixed ms-settings: addresses, nothing else", () => {
    for (const name of SETTINGS_PAGE_NAMES) expect(SETTINGS_PAGES[name].uri, name).toMatch(/^ms-settings:[a-z-]+$/);
    expect(SETTINGS_PAGE_NAMES).toEqual(expect.arrayContaining(["bluetooth", "wifi", "display", "sound", "notifications", "windows_update", "personalization", "apps", "privacy"]));
  });

  it("leave out security and account pages (the agent never touches security settings or accounts)", () => {
    const all = SETTINGS_PAGE_NAMES.map((n) => SETTINGS_PAGES[n].uri).join(" ");
    expect(all).not.toMatch(/windowsdefender|signinoptions|yourinfo|emailandaccounts|otherusers|family|workplace|developers|recovery|backup/);
  });

  it("are the tool's only choices", () => {
    const spec = toolByName("open_settings");
    expect(spec?.risk).toBe("undoable");
    expect((spec?.params.properties.page as { enum: string[] }).enum).toEqual([...SETTINGS_PAGE_NAMES]);
  });
});

describe("open_settings (undoable)", () => {
  it("opens the page's fixed address", async () => {
    const { run, uris } = settings();
    expect(await run("open_settings", { page: "bluetooth" })).toEqual({ ok: true, text: "Opened Settings at Bluetooth." });
    expect(await run("open_settings", { page: "windows_update" })).toEqual({ ok: true, text: "Opened Settings at Windows Update." });
    expect(uris).toEqual(["ms-settings:bluetooth", "ms-settings:windowsupdate"]);
  });

  it("refuses any other page or address without opening anything", async () => {
    const { run, uris } = settings();
    for (const page of ["ms-settings:windowsdefender", "windowsdefender", "file:///c:/windows/system32/cmd.exe", "signinoptions", ""]) {
      expect((await run("open_settings", { page })).ok, page).toBe(false);
    }
    expect(uris).toEqual([]);
  });

  it("says so when Windows does not open it", async () => {
    const { run } = settings(false);
    expect(await run("open_settings", { page: "display" })).toEqual({ ok: false, reason: "Windows did not open Settings." });
  });

  it("is worded and routed", () => {
    expect(describeCall({ name: "open_settings", args: { page: "wifi" } })).toBe("Open Settings at Wi-Fi");
    expect(workingText("open_settings")).toBe("Opening Settings…");
    for (const say of ["open bluetooth settings", "show me the wifi settings", "open windows update", "change my wallpaper"]) expect(routeTools(say), say).toContain("open_settings");
  });
});
