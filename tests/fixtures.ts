import { CatalogIndex } from "../src/core/catalogIndex";
import type { Catalog, Entry } from "../src/core/types";

export const E = {
  chromeSchool: { id: "chrome:Profile 5", kind: "chrome", label: "Chrome – school (mvsb.ca)", launch: { type: "chrome", profileDir: "Profile 5" } },
  chromeLee: { id: "chrome:Profile 14", kind: "chrome", label: "Chrome – lee", launch: { type: "chrome", profileDir: "Profile 14" } },
  gmail: { id: "web:gmail", kind: "website", label: "Website: Gmail", launch: { type: "website", url: "https://mail.google.com" } },
  classroom: { id: "web:google-classroom", kind: "website", label: "Website: Google Classroom", launch: { type: "website", url: "https://classroom.google.com", defaultProfile: "Profile 5" } },
  rocket: { id: "epic:Sugar", kind: "game", label: "Rocket League", launch: { type: "uri", uri: "com.epicgames.launcher://apps/Sugar?action=launch&silent=true" } },
  claude: { id: "app:claude", kind: "app", label: "Claude", launch: { type: "appsFolder", appId: "Claude_pzs8sxrjxfjjc!Claude" } },
  discord: { id: "app:discord", kind: "app", label: "Discord", launch: { type: "appsFolder", appId: "com.squirrel.Discord.Discord" } },
  cod: { id: "app:cod", kind: "app", label: "Call of Duty", launch: { type: "appsFolder", appId: "cod" } },
  qrs: {
    id: "page:homepage - course-alpha-applied geometry-carver",
    kind: "page",
    label: "Page: Homepage - COURSE-ALPHA-Applied Geometry-Carver",
    launch: { type: "page", sources: [{ profileDir: "Profile 5", url: "https://mvsb.learn-example.ca/d2l/home/298" }] },
  },
  mapleton: {
    id: "page:homepage - mapleton dsb",
    kind: "page",
    label: "Page: Homepage - Mapleton DSB",
    launch: {
      type: "page",
      sources: [
        { profileDir: "Profile 5", url: "https://mvsb.learn-example.ca/d2l/home?p=5" },
        { profileDir: "Profile 18", url: "https://mvsb.learn-example.ca/d2l/home?p=18" },
      ],
    },
  },
} satisfies Record<string, Entry>;

export function makeCatalog(overrides: Partial<Catalog> = {}): Catalog {
  return {
    entries: Object.values(E),
    profiles: [
      { dir: "Profile 5", label: "school (mvsb.ca)" },
      { dir: "Profile 14", label: "lee" },
      { dir: "Profile 2", label: "mango" },
      { dir: "Profile 18", label: "Work (mvsb.ca)" },
    ],
    personalProfiles: ["Profile 14", "Profile 2"],
    aliases: { gaming: ["Rocket League", "app:discord"] },
    ...overrides,
  };
}

export const makeIndex = (overrides: Partial<Catalog> = {}): CatalogIndex => new CatalogIndex(makeCatalog(overrides));
