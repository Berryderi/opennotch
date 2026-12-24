import { randomUUID } from "node:crypto";
import { copyFile, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { holdsAll } from "../control/files";
import type { Logger } from "../log";
import { PAGE_PREFIX, type Entry, type PageSource } from "../types";

/** Only history from this many days back is considered. */
export const HISTORY_DAYS = 90;
/** A history page needs this many visits, or one typed visit, to count as a place the user goes back to. */
export const MIN_VISITS = 2;
/** A visit typed into the address bar counts this many times a clicked one. */
export const TYPED_WEIGHT = 2;
/** Score halves when a page's last visit is this many days old. */
export const RECENCY_DAYS = 7;
export const PAGES_PER_PROFILE = 50;
/** Keeps chips readable and each label cheap to embed. */
export const MAX_TITLE_CHARS = 120;

const DAY_MS = 86_400_000;
/** Seconds between 1601-01-01 (Chrome's epoch) and 1970-01-01. */
const CHROME_EPOCH_OFFSET_S = 11_644_473_600;
const WEB_URL = /^https?:\/\//i;
/** A first folder short and plain enough to name a part of a site ("d2l", "document"), not a person or record. */
const PLAIN_FOLDER = /^[a-z0-9-]{2,12}$/;
const GOOGLE_SEARCH_URL = /^https?:\/\/(www\.)?google\.[a-z.]+\/search/i;
/** Pages that are a step on the way somewhere, not somewhere to go. */
const JUNK_TITLE = /^((sign in|log in|signing in|logging in|redirecting|untitled)\b|error( \d{3}\b|$)|new tab$)/i;
/** Chrome uses the URL as the title of a page that has none; such a title names nothing to match. */
const URL_LIKE = /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i;
/** Mail pages put the account's address in the title; addresses stay out of labels, logs and the vector cache. */
const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;

export interface HistoryRow {
  title: string;
  url: string;
  visits: number;
  typed: number;
  lastVisit: Date;
}

export interface Bookmark {
  title: string;
  url: string;
}

export interface Page {
  title: string;
  url: string;
  /** Bookmarks score Infinity: the user saved them on purpose. */
  score: number;
}

const COPY_PREFIX = "jev-launcher-history-";
/** A copy's whole name, and the files SQLite may put beside it. */
const COPY_NAME = new RegExp(`^${COPY_PREFIX}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.db(-journal|-wal|-shm)?$`);
/** The copies being read right now. */
const reading = new Set<string>();

/**
 * Deletes copies an earlier run left behind (quit or crashed mid-read, or the delete failed): each is a whole browsing
 * history. One that can't be deleted is left for next time; only the error's code is logged.
 */
async function removeStaleCopies(tmpDir: string, log: Logger): Promise<void> {
  try {
    for (const entry of await readdir(tmpDir, { withFileTypes: true })) {
      const file = path.join(tmpDir, entry.name);
      if (!entry.isFile() || !COPY_NAME.test(entry.name) || reading.has(file.replace(/-(journal|wal|shm)$/, ""))) continue;
      await rm(file, { force: true }).catch((err: NodeJS.ErrnoException) => log.warn("chrome_history_copy_left", { code: err.code }));
    }
  } catch (err) {
    log.warn("chrome_history_sweep_failed", { code: (err as NodeJS.ErrnoException).code });
  }
}

interface UrlsRow {
  url: string;
  title: string;
  visits: number;
  typed: number;
  last_visit_s: number;
}

/**
 * Chrome locks `History` while it runs, so this reads a temporary copy. The copy holds every finished
 * write: Chrome uses a rollback journal (`History-journal`), not WAL.
 */
export async function readHistory(historyPath: string, now: Date, tmpDir: string = os.tmpdir()): Promise<HistoryRow[]> {
  const copy = path.join(tmpDir, `${COPY_PREFIX}${randomUUID()}.db`);
  reading.add(copy);
  try {
    await copyFile(historyPath, copy);
  } catch (err) {
    reading.delete(copy);
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return []; // Profile never browsed.
    throw err;
  }
  try {
    const db = new DatabaseSync(copy, { readOnly: true });
    try {
      // Times are converted in SQL: Chrome's microsecond values exceed JavaScript's safe integers.
      const rows = db
        .prepare(
          `SELECT url, title, visit_count AS visits, typed_count AS typed,
                  last_visit_time / 1000000 - ${CHROME_EPOCH_OFFSET_S} AS last_visit_s
           FROM urls
           WHERE hidden = 0 AND last_visit_time / 1000000 - ${CHROME_EPOCH_OFFSET_S} >= ?`,
        )
        .all(Math.floor((now.getTime() - HISTORY_DAYS * DAY_MS) / 1000)) as unknown as UrlsRow[];
      return rows
        .filter((r) => WEB_URL.test(r.url))
        .map((r) => ({ title: r.title ?? "", url: r.url, visits: r.visits, typed: r.typed, lastVisit: new Date(r.last_visit_s * 1000) }));
    } finally {
      db.close();
    }
  } finally {
    try {
      await rm(copy, { force: true });
    } finally {
      reading.delete(copy);
    }
  }
}

interface BookmarkNode {
  type?: string;
  name?: string;
  url?: string;
  children?: BookmarkNode[];
}

export function parseBookmarks(json: string): Bookmark[] {
  const roots = (JSON.parse(json.replace(/^﻿/, "")) as { roots?: Record<string, BookmarkNode> }).roots ?? {};
  const out: Bookmark[] = [];
  const walk = (node: BookmarkNode): void => {
    if (node.type === "url" && node.name && node.url && WEB_URL.test(node.url)) out.push({ title: node.name, url: node.url });
    node.children?.forEach(walk);
  };
  Object.values(roots).forEach(walk);
  return out;
}

export async function readBookmarks(bookmarksPath: string): Promise<Bookmark[]> {
  let raw: string;
  try {
    raw = await readFile(bookmarksPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return []; // Profile has no bookmarks.
    throw err;
  }
  return parseBookmarks(raw);
}

const normalize = (title: string): string => title.replace(/\s+/g, " ").trim();

const shorten = (title: string): string =>
  title.length > MAX_TITLE_CHARS ? `${title.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…` : title;

/** Judged on the whole title, before it is shortened, so a cut cannot hide an email address. */
const worthOpening = (p: Page): boolean =>
  p.title !== "" && !JUNK_TITLE.test(p.title) && !EMAIL.test(p.title) && !URL_LIKE.test(p.title) && !GOOGLE_SEARCH_URL.test(p.url);

/** One profile's pages: bookmarks first, then history by recency and frequency, one per title. */
export function selectPages(history: HistoryRow[], bookmarks: Bookmark[], now: Date): Page[] {
  const saved = bookmarks.map((b): Page => ({ title: normalize(b.title), url: b.url, score: Infinity }));
  const visited = history
    .filter((r) => r.visits >= MIN_VISITS || r.typed > 0)
    .map((r): Page => {
      const ageDays = Math.max(0, (now.getTime() - r.lastVisit.getTime()) / DAY_MS);
      return { title: normalize(r.title), url: r.url, score: (r.visits + TYPED_WEIGHT * r.typed) / (1 + ageDays / RECENCY_DAYS) };
    })
    .sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  return [...saved, ...visited]
    .filter(worthOpening)
    .map((p) => ({ ...p, title: shorten(p.title) }))
    .filter((p) => {
      const key = p.title.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, PAGES_PER_PROFILE);
}

/**
 * Where a page lives, for its description: the host, plus the first folder when it is a plain word
 * ("…/d2l"), which says more about the site than a page title often does.
 */
export function siteOf(url: string): string {
  const { host, pathname } = new URL(url);
  const folder = pathname.split("/").find((s) => s !== "");
  return folder && PLAIN_FOLDER.test(folder) && !/^\d+$/.test(folder) ? `${host}/${folder}` : host;
}

/** Words in a request that do not say which page is meant. */
const PAGE_FILLER = new Set(["my", "the", "a", "an", "please", "that", "this", "open", "page", "site", "website", "tab", "of", "for", "to", "in", "on"]);
const MIN_PAGE_WORD = 2;
/** The last " - …" or " | …" of a title, where sites put their own name ("Budget - Google Sheets"). */
const TITLE_SUFFIX = /\s[-–—|]\s(?!.*\s[-–—|]\s).*$/;

/**
 * Whether an entry may be listed for what was said. Lists are read out on the phone, which others may see, and can go
 * to the cloud, so a page known from history is listed only when its title and one of its sites together hold every
 * word that says which one, and at least one of those words is in the title before its last suffix and not in that
 * site: a site's name alone ("docs", "sheets", "youtube", which titles often end in) lists nothing. Everything else is listed as it is. A sure open does
 * not go through here.
 */
export function mayList(entry: Entry, said: string): boolean {
  const { label, launch } = entry;
  if (launch.type !== "page" || launch.saved) return true;
  const words = said
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= MIN_PAGE_WORD && !PAGE_FILLER.has(w));
  const title = label.slice(PAGE_PREFIX.length);
  // The address does not always say the site's name as the title does (spreadsheets, "Google Sheets").
  const own = title.replace(TITLE_SUFFIX, "");
  // One source at a time: words are never pooled over two sites.
  return launch.sources.some((s) => {
    const site = siteOf(s.url);
    return holdsAll(`${title} ${site}`, words) && words.some((w) => holdsAll(own, [w]) && !holdsAll(site, [w]));
  });
}

/** One entry per title; a title found in several profiles lists each, best-used first. */
export function pageEntries(perProfile: { profileDir: string; pages: Page[] }[]): Entry[] {
  const byTitle = new Map<string, { title: string; sources: (PageSource & { score: number })[] }>();
  for (const { profileDir, pages } of perProfile) {
    for (const p of pages) {
      const key = p.title.toLowerCase();
      const found = byTitle.get(key) ?? { title: p.title, sources: [] };
      found.sources.push({ profileDir, url: p.url, score: p.score });
      byTitle.set(key, found);
    }
  }
  return [...byTitle].map(([key, { title, sources }]): Entry => {
    const ordered = [...sources].sort((a, b) => b.score - a.score).map(({ profileDir, url }) => ({ profileDir, url }));
    return {
      id: `page:${key}`,
      kind: "page",
      label: `${PAGE_PREFIX}${title}`,
      description: `A web page on ${siteOf(ordered[0]!.url)}`,
      // selectPages scores bookmarks Infinity.
      launch: { type: "page", sources: ordered, ...(sources.some((s) => s.score === Infinity) ? { saved: true as const } : {}) },
    };
  });
}

/** Pages from every profile; a profile whose history or bookmarks cannot be read contributes what it can. */
export async function readChromePages(userDataDir: string, profileDirs: string[], now: Date, log: Logger, tmpDir: string = os.tmpdir()): Promise<Entry[]> {
  await removeStaleCopies(tmpDir, log);
  const perProfile = await Promise.all(
    profileDirs.map(async (profileDir) => {
      const guarded = async <T>(source: "history" | "bookmarks", read: () => Promise<T[]>): Promise<T[]> => {
        try {
          return await read();
        } catch (err) {
          log.warn("chrome_pages_failed", { profileDir, source, error: String(err) });
          return [];
        }
      };
      const [history, bookmarks] = await Promise.all([
        guarded("history", () => readHistory(path.join(userDataDir, profileDir, "History"), now, tmpDir)),
        guarded("bookmarks", () => readBookmarks(path.join(userDataDir, profileDir, "Bookmarks"))),
      ]);
      return { profileDir, pages: selectPages(history, bookmarks, now) };
    }),
  );
  return pageEntries(perProfile);
}
