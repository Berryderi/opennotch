import os from "node:os";
import path from "node:path";
import { uniqueByLabel } from "../catalogIndex";
import { folderEntries, websiteEntries, type Config } from "../config";
import type { Logger } from "../log";
import { currentPlatform, type Platform } from "../platform";
import type { Catalog, Entry } from "../types";
import { applyProfileRefs, chromeEntries, readChromeProfiles, type Browser } from "./chrome";
import { readChromePages } from "./chromePages";
import { applicationDirs, currentDesktops, readDesktopEntries } from "./desktopEntries";
import { readEpicGames } from "./epic";
import { heroicInstalledFiles, readHeroicGames } from "./heroic";
import { readStartApps } from "./startApps";
import { readSteamGames, steamRoots } from "./steam";

/** What is installed on this device, per platform; games first so they win label collisions. */
function installedSources(platform: Platform, log: Logger): [string, () => Promise<Entry[]>][] {
  const env = process.env;
  const home = os.homedir();
  const steam: [string, () => Promise<Entry[]>] = ["steam", () => readSteamGames(log, steamRoots(platform, env, home))];
  if (platform === "win32") {
    return [["epic", () => readEpicGames(log)], steam, ["startApps", () => readStartApps()]];
  }
  return [
    ["heroic", () => readHeroicGames(log, heroicInstalledFiles(env, home))],
    steam,
    ["desktopEntries", () => readDesktopEntries(log, applicationDirs(env, home), currentDesktops(env))],
  ];
}

export async function buildCatalog(config: Config, log: Logger, browser: Browser | null, platform: Platform = currentPlatform()): Promise<Catalog> {
  const source = async <T>(name: string, read: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await read();
    } catch (err) {
      log.error("catalog_source_failed", { source: name, error: String(err) });
      return [];
    }
  };
  const sources = installedSources(platform, log);
  const [installed, profiles] = await Promise.all([
    Promise.all(sources.map(([name, read]) => source(name, read))),
    browser ? source("browser", () => readChromeProfiles(browser.localState, config.chromeProfiles)) : Promise.resolve([]),
  ]);
  const pages = browser
    ? await source("pages", () => readChromePages(path.dirname(browser.localState), profiles.map((p) => p.dir), new Date(), log))
    : [];
  const { websites, personalProfiles } = applyProfileRefs(config, profiles);
  // Configured and specific entries first: they win label collisions and sit in the first Jev chunk.
  const entries = uniqueByLabel([
    ...chromeEntries(profiles, browser?.name),
    ...websiteEntries(websites, log),
    ...folderEntries(config.folders),
    ...installed.flat(),
    // Last: pages are the most numerous and least specific; they fill the later Jev chunks.
    ...pages,
  ]);
  const counts = Object.fromEntries(sources.map(([name], i) => [name, installed[i]!.length]));
  log.info("catalog_built", { platform, entries: entries.length, profiles: profiles.length, browser: browser?.name ?? null, pages: pages.length, ...counts });
  return { entries, profiles, personalProfiles, aliases: config.aliases };
}
