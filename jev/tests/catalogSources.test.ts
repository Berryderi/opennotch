import { describe, expect, it } from "vitest";
import { chromeEntries, parseChromeProfiles } from "../src/core/catalog/chrome";
import { parseEpicManifest } from "../src/core/catalog/epic";
import { parseStartApps } from "../src/core/catalog/startApps";
import { parseAppManifest, parseLibraryFolders } from "../src/core/catalog/steam";

describe("parseStartApps", () => {
  it("keeps real apps, drops junk, URLs, plain Chrome and duplicates, cleans ®", () => {
    const json = JSON.stringify([
      { Name: "Claude", AppID: "Claude_pzs8sxrjxfjjc!Claude" },
      { Name: "Uninstall Foo", AppID: "foo" },
      { Name: "Steam Support Center", AppID: "http://support.steampowered.com/" },
      { Name: "Google Chrome", AppID: "Chrome" },
      { Name: "Call of Duty® Modern Warfare® II", AppID: "cod" },
      { Name: "Claude", AppID: "dupe" },
    ]);
    expect(parseStartApps("\uFEFF" + json)).toEqual([
      { id: "app:Claude_pzs8sxrjxfjjc!Claude", kind: "app", label: "Claude", launch: { type: "appsFolder", appId: "Claude_pzs8sxrjxfjjc!Claude" } },
      { id: "app:cod", kind: "app", label: "Call of Duty Modern Warfare II", launch: { type: "appsFolder", appId: "cod" } },
    ]);
  });

  it("accepts PowerShell's single-object output", () => {
    expect(parseStartApps(JSON.stringify({ Name: "Discord", AppID: "com.squirrel.Discord.Discord" }))).toHaveLength(1);
  });
});

describe("parseEpicManifest", () => {
  it("turns the Rocket League manifest into a launchable game", () => {
    const manifest = {
      DisplayName: "Rocket League®",
      AppName: "Sugar",
      CatalogNamespace: "sugar",
      CatalogItemId: "9773aa1aa54f4f7b80e44bef04986cea",
      AppCategories: ["public", "games", "applications"],
      bIsApplication: true,
    };
    expect(parseEpicManifest(JSON.stringify(manifest))).toEqual({
      id: "epic:Sugar",
      kind: "game",
      label: "Rocket League",
      launch: {
        type: "uri",
        uri: "com.epicgames.launcher://apps/sugar%3A9773aa1aa54f4f7b80e44bef04986cea%3ASugar?action=launch&silent=true",
      },
    });
  });

  it("ignores engines and plugins", () => {
    const ue = { DisplayName: "Unreal Engine", AppName: "UE_5.7", AppCategories: ["engines/ue5", "engines"], bIsApplication: false };
    expect(parseEpicManifest(JSON.stringify(ue))).toBeNull();
  });
});

describe("steam", () => {
  it("reads every library path", () => {
    const vdf = '"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"D:\\\\SteamLibrary"\n\t}\n}';
    expect(parseLibraryFolders(vdf)).toEqual(["C:\\Program Files (x86)\\Steam", "D:\\SteamLibrary"]);
  });

  it("turns a game manifest into a steam:// entry and skips redistributables", () => {
    expect(parseAppManifest('"AppState"\n{\n\t"appid"\t\t"322170"\n\t"name"\t\t"Geometry Dash"\n}')).toEqual({
      id: "steam:322170",
      kind: "game",
      label: "Geometry Dash",
      launch: { type: "uri", uri: "steam://rungameid/322170" },
    });
    expect(parseAppManifest('"AppState"\n{\n\t"appid"\t\t"228980"\n\t"name"\t\t"Steamworks Common Redistributables"\n}')).toBeNull();
  });
});

describe("chrome", () => {
  const localState = JSON.stringify({
    profile: {
      info_cache: {
        "Profile 5": { name: "mvsb.ca" },
        "Profile 14": { name: "lee" },
        "Profile 15": { name: "examplestartup.com" },
        "Profile 16": { name: "examplestartup.com" },
        Default: { name: "Person 1" },
      },
    },
  });

  it("labels profiles with nicknames and disambiguates duplicates", () => {
    const profiles = parseChromeProfiles(localState, { "Profile 5": ["school"], "Profile 14": ["lee"] });
    expect(profiles.map(({ dir, label }) => ({ dir, label }))).toEqual([
      { dir: "Profile 5", label: "school (mvsb.ca)" },
      { dir: "Profile 14", label: "lee" },
      { dir: "Profile 15", label: "examplestartup.com [Profile 15]" },
      { dir: "Profile 16", label: "examplestartup.com [Profile 16]" },
      { dir: "Default", label: "Person 1" },
    ]);
  });

  it("makes one Chrome entry per profile", () => {
    expect(chromeEntries([{ dir: "Profile 5", label: "school (mvsb.ca)" }])).toEqual([
      { id: "chrome:Profile 5", kind: "chrome", label: "Chrome – school (mvsb.ca)", launch: { type: "chrome", profileDir: "Profile 5" } },
    ]);
  });
});
