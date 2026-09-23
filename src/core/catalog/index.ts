import { uniqueByLabel } from "../catalogIndex";
import { folderEntries, websiteEntries, type Config } from "../config";
import type { Logger } from "../log";
import type { Catalog } from "../types";
import { applyProfileRefs, chromeEntries, readChromeProfiles, type Browser } from "./chrome";
import { readEpicGames } from "./epic";
import { readStartApps } from "./startApps";
import { readSteamGames } from "./steam";

export async function buildCatalog(config: Config, log: Logger, browser: Browser | null): Promise<Catalog> {
  const source = async <T>(name: string, pending: Promise<T[]>): Promise<T[]> => {
    try {
      return await pending;
    } catch (err) {
      log.error("catalog_source_failed", { source: name, error: String(err) });
      return [];
    }
  };
  const [startApps, epic, steam, profiles] = await Promise.all([
    source("startApps", readStartApps()),
    source("epic", readEpicGames(log)),
    source("steam", readSteamGames(log)),
    browser ? source("chrome", readChromeProfiles(browser.localState, config.chromeProfiles)) : Promise.resolve([]),
  ]);
  const { websites, personalProfiles } = applyProfileRefs(config, profiles);
  // Configured and specific entries first: they win label collisions and sit in the first Jev chunk.
  const entries = uniqueByLabel([
    ...chromeEntries(profiles, browser?.name),
    ...websiteEntries(websites, log),
    ...folderEntries(config.folders),
    ...epic,
    ...steam,
    ...startApps,
  ]);
  log.info("catalog_built", { entries: entries.length, startApps: startApps.length, epic: epic.length, steam: steam.length, profiles: profiles.length });
  return { entries, profiles, personalProfiles, aliases: config.aliases };
}
