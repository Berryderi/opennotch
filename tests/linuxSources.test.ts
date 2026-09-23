import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applicationDirs, currentDesktops, parseDesktopEntry, readDesktopEntries } from "../src/core/catalog/desktopEntries";
import { heroicInstalledFiles, parseHeroicInstalled } from "../src/core/catalog/heroic";
import { steamRoots } from "../src/core/catalog/steam";
import { nullLogger } from "../src/core/log";

const entry = (body: string) => `[Desktop Entry]\n${body}\n\n[Desktop Action new]\nName=New Window\nExec=x --new\n`;

describe("desktop entries", () => {
  it("reads an application's unlocalised name and ignores action groups", () => {
    expect(parseDesktopEntry(entry("Type=Application\nName=Claude\nName[fr]=Claude FR\nExec=claude %U"), "/usr/share/applications/claude.desktop", ["GNOME"])).toEqual({
      id: "desktop:claude",
      kind: "app",
      label: "Claude",
      launch: { type: "desktopFile", path: "/usr/share/applications/claude.desktop" },
    });
  });

  it("skips hidden, non-application and other-desktop entries", () => {
    expect(parseDesktopEntry(entry("Type=Application\nName=X\nNoDisplay=true"), "/a/x.desktop", ["GNOME"])).toBeNull();
    expect(parseDesktopEntry(entry("Type=Link\nName=X"), "/a/x.desktop", ["GNOME"])).toBeNull();
    expect(parseDesktopEntry(entry("Type=Application\nName=X\nOnlyShowIn=KDE;"), "/a/x.desktop", ["ubuntu", "GNOME"])).toBeNull();
    expect(parseDesktopEntry(entry("Type=Application\nName=X\nNotShowIn=GNOME;"), "/a/x.desktop", ["ubuntu", "GNOME"])).toBeNull();
    expect(parseDesktopEntry(entry("Type=Application\nName=X\nOnlyShowIn=GNOME;Unity;"), "/a/x.desktop", ["ubuntu", "GNOME"])).not.toBeNull();
  });

  it("reads the current desktop names from XDG_CURRENT_DESKTOP", () => {
    expect(currentDesktops({ XDG_CURRENT_DESKTOP: "ubuntu:GNOME" })).toEqual(["ubuntu", "GNOME"]);
    expect(currentDesktops({})).toEqual([]);
  });

  it("lists application folders in XDG precedence order, plus snap and flatpak", () => {
    expect(applicationDirs({ XDG_DATA_DIRS: "/usr/local/share:/usr/share" }, "/home/u")).toEqual([
      "/home/u/.local/share/applications",
      "/usr/local/share/applications",
      "/usr/share/applications",
      "/var/lib/snapd/desktop/applications",
      "/home/u/.local/share/flatpak/exports/share/applications",
      "/var/lib/flatpak/exports/share/applications",
    ]);
  });

  it("lets a user override hide a system entry and skips folders that don't exist", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "jl-apps-"));
    const user = path.join(root, "user");
    const system = path.join(root, "system");
    mkdirSync(user);
    mkdirSync(system);
    writeFileSync(path.join(user, "x.desktop"), entry("Type=Application\nName=X\nHidden=true"));
    writeFileSync(path.join(system, "x.desktop"), entry("Type=Application\nName=X"));
    writeFileSync(path.join(system, "y.desktop"), entry("Type=Application\nName=Y"));
    const entries = await readDesktopEntries(nullLogger, [user, path.join(root, "missing"), system], ["GNOME"]);
    expect(entries.map((e) => e.label)).toEqual(["Y"]);
  });
});

describe("games on Linux", () => {
  it("reads Heroic's Epic games and skips DLC", () => {
    const json = JSON.stringify({
      Sugar: { app_name: "Sugar", title: "Rocket League®", is_dlc: false },
      Dlc1: { app_name: "Dlc1", title: "Pack", is_dlc: true },
    });
    expect(parseHeroicInstalled(json)).toEqual([
      { id: "heroic:Sugar", kind: "game", label: "Rocket League", launch: { type: "uri", uri: "heroic://launch?appName=Sugar&runner=legendary" } },
    ]);
  });

  it("knows where Steam and Heroic keep their files", () => {
    expect(steamRoots("linux", {}, "/home/u")).toEqual([
      "/home/u/.steam/steam",
      "/home/u/.local/share/Steam",
      "/home/u/.var/app/com.valvesoftware.Steam/.local/share/Steam",
    ]);
    expect(steamRoots("win32", { "ProgramFiles(x86)": "C:\\Program Files (x86)" }, "C:\\Users\\u")).toEqual(["C:\\Program Files (x86)\\Steam"]);
    expect(heroicInstalledFiles({}, "/home/u")).toEqual([
      "/home/u/.config/heroic/legendaryConfig/legendary/installed.json",
      "/home/u/.var/app/com.heroicgameslauncher.hgl/config/heroic/legendaryConfig/legendary/installed.json",
    ]);
  });
});
