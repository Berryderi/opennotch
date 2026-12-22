import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  pageEntries,
  parseBookmarks,
  siteOf,
  readChromePages,
  readHistory,
  selectPages,
  type HistoryRow,
  type Page,
} from "../src/core/catalog/chromePages";
import type { Logger } from "../src/core/log";

const NOW = new Date("2026-09-23T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);
/** Chrome stores times as microseconds since 1601-01-01 UTC. */
const chromeTime = (d: Date) => (BigInt(d.getTime()) + 11_644_473_600_000n) * 1000n;

interface UrlRow {
  url: string;
  title: string;
  visits?: number;
  typed?: number;
  ageDays?: number;
  hidden?: number;
}

function writeHistory(file: string, rows: UrlRow[]): void {
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE urls (id INTEGER PRIMARY KEY, url LONGVARCHAR, title LONGVARCHAR, visit_count INTEGER DEFAULT 0 NOT NULL, typed_count INTEGER DEFAULT 0 NOT NULL, last_visit_time INTEGER NOT NULL, hidden INTEGER DEFAULT 0 NOT NULL)",
  );
  const insert = db.prepare("INSERT INTO urls (url, title, visit_count, typed_count, last_visit_time, hidden) VALUES (?, ?, ?, ?, ?, ?)");
  for (const r of rows) insert.run(r.url, r.title, r.visits ?? 2, r.typed ?? 0, chromeTime(daysAgo(r.ageDays ?? 1)), r.hidden ?? 0);
  db.close();
}

const row = (title: string, over: Partial<HistoryRow> = {}): HistoryRow => ({
  title,
  url: `https://example.com/${encodeURIComponent(title)}`,
  visits: 2,
  typed: 0,
  lastVisit: daysAgo(1),
  ...over,
});

function recordingLogger(): Logger & { events: { level: string; event: string; data?: Record<string, unknown> }[] } {
  const events: { level: string; event: string; data?: Record<string, unknown> }[] = [];
  return {
    events,
    info: (event, data) => events.push({ level: "info", event, data }),
    warn: (event, data) => events.push({ level: "warn", event, data }),
    error: (event, data) => events.push({ level: "error", event, data }),
  };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "jev-pages-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("readHistory", () => {
  it("returns recent, visible web pages and leaves no temp copy behind", async () => {
    const history = path.join(dir, "History");
    writeHistory(history, [
      { url: "https://mvsb.learn-example.ca/d2l/home/298", title: "Homepage - COURSE-ALPHA-Applied Geometry-Carver", visits: 2, ageDays: 1 },
      { url: "https://old.example.com/", title: "Old", ageDays: 91 },
      { url: "https://hidden.example.com/", title: "Hidden", hidden: 1 },
      { url: "chrome://settings/", title: "Settings" },
      { url: "file:///C:/notes.txt", title: "notes.txt" },
    ]);
    const tmp = path.join(dir, "tmp");
    mkdirSync(tmp);

    const rows = await readHistory(history, NOW, tmp);

    expect(rows).toEqual([
      {
        title: "Homepage - COURSE-ALPHA-Applied Geometry-Carver",
        url: "https://mvsb.learn-example.ca/d2l/home/298",
        visits: 2,
        typed: 0,
        lastVisit: new Date(Math.floor(daysAgo(1).getTime() / 1000) * 1000),
      },
    ]);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it("returns nothing when the profile has no History file", async () => {
    await expect(readHistory(path.join(dir, "History"), NOW, dir)).resolves.toEqual([]);
  });

  it("rejects a file that is not a database, and still removes the copy", async () => {
    const history = path.join(dir, "History");
    writeFileSync(history, "this is not sqlite ".repeat(100));
    const tmp = path.join(dir, "tmp");
    mkdirSync(tmp);
    await expect(readHistory(history, NOW, tmp)).rejects.toThrow();
    expect(readdirSync(tmp)).toEqual([]);
  });
});

describe("parseBookmarks", () => {
  it("collects web bookmarks from every root and nested folder", () => {
    const json = JSON.stringify({
      roots: {
        bookmark_bar: {
          type: "folder",
          children: [
            { type: "url", name: "Brightspace", url: "https://mvsb.learn-example.ca/d2l/home" },
            { type: "folder", name: "School", children: [{ type: "url", name: "Classroom", url: "https://classroom.google.com/" }] },
            { type: "url", name: "Bookmarklet", url: "javascript:alert(1)" },
          ],
        },
        other: { type: "folder", children: [{ type: "url", name: "", url: "https://no-name.example.com/" }] },
        synced: { type: "folder", children: [{ type: "url", name: "Synced", url: "https://synced.example.com/" }] },
      },
    });
    expect(parseBookmarks("\uFEFF" + json)).toEqual([
      { title: "Brightspace", url: "https://mvsb.learn-example.ca/d2l/home" },
      { title: "Classroom", url: "https://classroom.google.com/" },
      { title: "Synced", url: "https://synced.example.com/" },
    ]);
  });
});

describe("selectPages", () => {
  it("drops sign-in, error, redirect and search-result pages", () => {
    const pages = selectPages(
      [
        row("Sign in to your account"),
        row("Sign in - Google Accounts"),
        row("Error 403 (SAML Error)!!1"),
        row("Redirecting"),
        row("Logging in... - Mapleton DSB"),
        row("Error"),
        row(""),
        row("world map - Google Search", { url: "https://www.google.com/search?q=world+map" }),
        row("Homepage - Mapleton DSB"),
      ],
      [],
      NOW,
    );
    expect(pages.map((p) => p.title)).toEqual(["Homepage - Mapleton DSB"]);
  });

  // Mail titles carry the account's address; addresses stay out of labels.
  it("drops pages whose title contains an email address", () => {
    const pages = selectPages(
      [row("Inbox (4,269) - student@mvsb.ca - Mapleton District School Board Mail"), row("Homepage - Mapleton DSB")],
      [{ title: "Mail me at someone@example.com", url: "https://example.com/" }],
      NOW,
    );
    expect(pages.map((p) => p.title)).toEqual(["Homepage - Mapleton DSB"]);
  });

  it("finds an email address even past the point where a long title is cut", () => {
    const title = `Invitation: Project Team Meetings @ Weekly from 2pm to 2:30pm on Monday from Mon Jan 12 to Fri Aug 21 (EDT) (student.name@mvsb.ca)`;
    expect(title.length).toBeGreaterThan(120);
    expect(selectPages([row(title)], [], NOW)).toEqual([]);
  });

  // Chrome stores the URL as the title when a page has none; such a title names nothing.
  it("drops titles that are a URL or a bare domain", () => {
    const pages = selectPages(
      [row("accounts.google.com/o/saml2/idp?idpid=C04&SAMLRequest=hFLB"), row("https://example.com/a"), row("mvsb.ca"), row("Error Handling in Node.js")],
      [],
      NOW,
    );
    expect(pages.map((p) => p.title)).toEqual(["Error Handling in Node.js"]);
  });

  it("keeps pages visited twice or typed once, and drops one-off visits", () => {
    const pages = selectPages([row("Twice", { visits: 2 }), row("Typed", { visits: 1, typed: 1 }), row("Once", { visits: 1 })], [], NOW);
    expect(pages.map((p) => p.title).sort()).toEqual(["Twice", "Typed"]);
  });

  it("ranks a page opened yesterday above one used three times as often a month ago", () => {
    const pages = selectPages([row("Old favourite", { visits: 6, lastVisit: daysAgo(30) }), row("Yesterday", { visits: 2, lastVisit: daysAgo(1) })], [], NOW);
    expect(pages.map((p) => p.title)).toEqual(["Yesterday", "Old favourite"]);
  });

  it("counts a typed visit more than a clicked one", () => {
    const pages = selectPages([row("Clicked", { visits: 3 }), row("Typed", { visits: 2, typed: 1 })], [], NOW);
    expect(pages.map((p) => p.title)).toEqual(["Typed", "Clicked"]);
  });

  it("keeps at most 50 pages per profile, best first", () => {
    const rows = Array.from({ length: 60 }, (_, i) => row(`Page ${i}`, { visits: 100 - i }));
    const pages = selectPages(rows, [], NOW);
    expect(pages).toHaveLength(50);
    expect(pages[0]!.title).toBe("Page 0");
    expect(pages[49]!.title).toBe("Page 49");
  });

  it("puts bookmarks first and treats whitespace and case variants of a title as one page", () => {
    const pages = selectPages(
      [row("Homepage  -  Mapleton DSB", { visits: 50 }), row("homepage - mapleton dsb", { visits: 3 }), row("Other", { visits: 40 })],
      [{ title: "Homepage - Mapleton DSB", url: "https://mvsb.learn-example.ca/d2l/home" }],
      NOW,
    );
    expect(pages.map((p) => [p.title, p.url])).toEqual([
      ["Homepage - Mapleton DSB", "https://mvsb.learn-example.ca/d2l/home"],
      ["Other", "https://example.com/Other"],
    ]);
  });

  it("shortens very long titles so chips stay readable", () => {
    const [page] = selectPages([row("x".repeat(500))], [], NOW);
    expect(page!.title.length).toBeLessThanOrEqual(120);
    expect(page!.title.endsWith("…")).toBe(true);
  });
});

describe("siteOf", () => {
  it("keeps the host and a short, plain first folder, and nothing that could identify the page", () => {
    expect(siteOf("https://mvsb.learn-example.ca/d2l/home/298")).toBe("mvsb.learn-example.ca/d2l");
    expect(siteOf("https://classroom.google.com/")).toBe("classroom.google.com");
    expect(siteOf("https://docs.google.com/document/d/1AbC/edit")).toBe("docs.google.com/document");
    expect(siteOf("https://github.com/Berryderi/jev-launcher")).toBe("github.com");
    expect(siteOf("https://drive.google.com/u/0/my-drive")).toBe("drive.google.com");
    expect(siteOf("https://example.com/averyveryverylongfolder/x")).toBe("example.com");
    expect(siteOf("https://example.com/?q=secret")).toBe("example.com");
  });
});

describe("pageEntries", () => {
  const page = (title: string, url: string, score: number): Page => ({ title, url, score });

  it("merges one title found in several profiles into one entry, best-used profile first", () => {
    const entries = pageEntries([
      { profileDir: "Profile 18", pages: [page("Homepage - Mapleton DSB", "https://mvsb.learn-example.ca/d2l/home", 1)] },
      {
        profileDir: "Profile 5",
        pages: [
          page("Homepage - Mapleton DSB", "https://mvsb.learn-example.ca/d2l/home?ou=1", 9),
          page("Homepage - COURSE-ALPHA-Applied Geometry-Carver", "https://mvsb.learn-example.ca/d2l/home/298", 2),
        ],
      },
    ]);
    expect(entries).toEqual([
      {
        id: "page:homepage - mapleton dsb",
        kind: "page",
        label: "Page: Homepage - Mapleton DSB",
        description: "A web page on mvsb.learn-example.ca/d2l",
        launch: {
          type: "page",
          sources: [
            { profileDir: "Profile 5", url: "https://mvsb.learn-example.ca/d2l/home?ou=1" },
            { profileDir: "Profile 18", url: "https://mvsb.learn-example.ca/d2l/home" },
          ],
        },
      },
      {
        id: "page:homepage - course-alpha-applied geometry-carver",
        kind: "page",
        label: "Page: Homepage - COURSE-ALPHA-Applied Geometry-Carver",
        description: "A web page on mvsb.learn-example.ca/d2l",
        launch: { type: "page", sources: [{ profileDir: "Profile 5", url: "https://mvsb.learn-example.ca/d2l/home/298" }] },
      },
    ]);
  });
});

describe("readChromePages", () => {
  it("reads every profile's history and bookmarks, and skips a broken profile without losing the rest", async () => {
    mkdirSync(path.join(dir, "Profile 5"));
    writeHistory(path.join(dir, "Profile 5", "History"), [
      { url: "https://mvsb.learn-example.ca/d2l/home/298", title: "Homepage - COURSE-ALPHA-Applied Geometry-Carver" },
    ]);
    mkdirSync(path.join(dir, "Profile 2"));
    writeFileSync(
      path.join(dir, "Profile 2", "Bookmarks"),
      JSON.stringify({ roots: { bookmark_bar: { type: "folder", children: [{ type: "url", name: "Number Club", url: "https://som.example.com/" }] } } }),
    );
    mkdirSync(path.join(dir, "Profile 9"));
    writeFileSync(path.join(dir, "Profile 9", "History"), "garbage ".repeat(100));
    writeFileSync(path.join(dir, "Profile 9", "Bookmarks"), "{ not json");
    const log = recordingLogger();

    const entries = await readChromePages(dir, ["Profile 5", "Profile 2", "Profile 9", "Profile 404"], NOW, log, dir);

    expect(entries.map((e) => e.label)).toEqual(["Page: Homepage - COURSE-ALPHA-Applied Geometry-Carver", "Page: Number Club"]);
    expect(log.events.filter((e) => e.event === "chrome_pages_failed").map((e) => [e.data?.profileDir, e.data?.source]).sort()).toEqual([
      ["Profile 9", "bookmarks"],
      ["Profile 9", "history"],
    ]);
  });
});

describe("copies of the history an earlier run left behind", () => {
  const NAME = "jev-launcher-history-0f8fad5b-d9cb-469f-a165-70867728950e.db";
  const quiet: Logger = { info: () => {}, warn: () => {}, error: () => {} };
  const inTemp = async (run: (dir: string) => Promise<void>): Promise<void> => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "jev-copies-"));
    try {
      await run(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const build = (dir: string, log = quiet) => readChromePages(path.join(dir, "no-chrome"), [], new Date(), log, dir);

  it("go before the pages are read, with SQLite's side files", async () => {
    await inTemp(async (dir) => {
      const stale = [NAME, `${NAME}-journal`, `${NAME}-wal`, `${NAME}-shm`];
      for (const name of stale) writeFileSync(path.join(dir, name), "x");
      await build(dir);
      expect(readdirSync(dir)).toEqual([]);
    });
  });

  it("only files with the whole name go", async () => {
    await inTemp(async (dir) => {
      const kept = ["jev-launcher-history-notes.db", `my-${NAME}`, `${NAME}.bak`, NAME.replace(".db", ".txt")];
      for (const name of kept) writeFileSync(path.join(dir, name), "x");
      const folder = "jev-launcher-history-11111111-2222-4333-8444-555555555555.db";
      mkdirSync(path.join(dir, folder));
      writeFileSync(path.join(dir, folder, NAME), "x");
      await build(dir);
      expect(readdirSync(dir).sort()).toEqual([...kept, folder].sort());
      expect(readdirSync(path.join(dir, folder))).toEqual([NAME]);
    });
  });

  // Only Windows refuses to delete a file that is open.
  it.skipIf(process.platform !== "win32")("one in use is left, noted without its name, and the build goes on", async () => {
    await inTemp(async (dir) => {
      const open = new DatabaseSync(path.join(dir, NAME));
      const warned: string[] = [];
      try {
        await expect(build(dir, { ...quiet, warn: (e: string, d?: unknown) => void warned.push(JSON.stringify([e, d])) })).resolves.toEqual([]);
      } finally {
        open.close();
      }
      expect(warned).toHaveLength(1);
      expect(warned[0]).not.toContain("0f8fad5b");
    });
  });
});
