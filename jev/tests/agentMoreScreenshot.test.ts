import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UserFolders } from "../src/core/agent/actPaths";
import { describeCall, workingText } from "../src/core/agent/describe";
import { routeTools } from "../src/core/agent/router";
import { toolByName } from "../src/core/agent/tools";
import type { ScreenInfo } from "../src/core/control/screens";
import { MAX_SAME_NAME, screenshotName } from "../src/control/agentMoreTools";
import { moreSetup } from "./agentMoreSetup";

// Jev's file tools take only full Windows paths (C:\...) into the Windows user folders, and these tests make junctions
// and Zone.Identifier marks: the ones that touch those folders on disk run on Windows only (the Windows run before each merge covers them).
const notWindows = process.platform !== "win32";

// Real folders under the repo's ignored out/ folder (the system temp folder is inside AppData, which is refused).
const OUT = path.join(__dirname, "..", "out");
let base = "";
let folders: UserFolders;

const screenAt = (number: number, id: number): ScreenInfo => ({ number, id, primary: number === 1, bounds: { x: 0, y: 0, w: 10, h: 10 }, work: { x: 0, y: 0, w: 10, h: 10 } });
const SCREENS = [screenAt(1, 101), screenAt(2, 202)];
/** 2026-11-25 22:41:07 local time. */
const AT = new Date(2026, 10, 25, 22, 41, 7);
const png = (id: number) => Buffer.from(`png-of-${id}`);

beforeEach(() => {
  mkdirSync(OUT, { recursive: true });
  base = mkdtempSync(path.join(OUT, "agent-shots-"));
  const make = (name: string) => {
    const p = path.join(base, name);
    mkdirSync(p, { recursive: true });
    return p;
  };
  folders = { desktop: make("Desktop"), documents: make("Documents"), downloads: make("Downloads"), pictures: make("Pictures"), music: make("Music"), videos: make("Videos") };
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function shots(over: Parameters<typeof moreSetup>[0] = {}) {
  const captured: number[] = [];
  const setup = moreSetup({
    folders: () => folders,
    screens: () => SCREENS,
    now: () => AT,
    captureScreen: async (s) => (captured.push(s.id), png(s.id)),
    ...over,
  });
  return { ...setup, captured, dir: () => path.join(folders.pictures, "Screenshots") };
}

describe("save_screenshot (undoable)", () => {
  it("is an undoable tool with fixed words", () => {
    expect(toolByName("save_screenshot")?.risk).toBe("undoable");
    expect(describeCall({ name: "save_screenshot", args: { screen: 2 } })).toBe("Save a screenshot of screen 2");
    expect(describeCall({ name: "save_screenshot", args: {} })).toBe("Save a screenshot of every screen");
    expect(workingText("save_screenshot")).toBe("Taking a screenshot…");
    for (const say of ["take a screenshot", "save a screen shot of screen 2", "capture my screen"]) expect(routeTools(say), say).toContain("save_screenshot");
  });

  it("names the file by local date and time", () => {
    expect(screenshotName(AT, null)).toBe("Screenshot 2026-11-25 22-41-07.png");
    expect(screenshotName(AT, 2)).toBe("Screenshot 2026-11-25 22-41-07 screen 2.png");
  });

  it.skipIf(notWindows)("saves one screen into Pictures\\Screenshots, making the folder", async () => {
    const { run, captured, dir } = shots();
    expect(existsSync(dir())).toBe(false);
    // The full path (eval 2026-11-29, m-shot-school): told only "Pictures\Screenshots", the model moved it by a relative path.
    expect(await run("save_screenshot", { screen: 2 })).toEqual({ ok: true, text: `Saved a screenshot of screen 2: ${path.join(dir(), "Screenshot 2026-11-25 22-41-07.png")}.` });
    expect(captured).toEqual([202]);
    expect(readFileSync(path.join(dir(), "Screenshot 2026-11-25 22-41-07.png")).toString()).toBe("png-of-202");
  });

  it.skipIf(notWindows)("every screen: one file each, named by screen", async () => {
    const { run, dir } = shots();
    const got = await run("save_screenshot", {});
    expect(got).toEqual({ ok: true, text: `Saved a screenshot of each screen: ${path.join(dir(), "Screenshot 2026-11-25 22-41-07 screen 1.png")}, ${path.join(dir(), "Screenshot 2026-11-25 22-41-07 screen 2.png")}.` });
    expect(readdirSync(dir()).sort()).toEqual(["Screenshot 2026-11-25 22-41-07 screen 1.png", "Screenshot 2026-11-25 22-41-07 screen 2.png"]);
  });

  it.skipIf(notWindows)("never overwrites: a name taken gets (2), (3)…, and gives up after a few", async () => {
    const { run, dir } = shots();
    mkdirSync(dir());
    writeFileSync(path.join(dir(), "Screenshot 2026-11-25 22-41-07.png"), "older");
    expect(await run("save_screenshot", { screen: 1 })).toMatchObject({ ok: true, text: expect.stringContaining("Screenshot 2026-11-25 22-41-07 (2).png") });
    expect(readFileSync(path.join(dir(), "Screenshot 2026-11-25 22-41-07.png")).toString()).toBe("older");
    for (let n = 3; n <= MAX_SAME_NAME; n += 1) writeFileSync(path.join(dir(), `Screenshot 2026-11-25 22-41-07 (${n}).png`), "older");
    expect(await run("save_screenshot", { screen: 1 })).toEqual({ ok: false, reason: "Too many screenshots with the same time: try again in a second." });
  });

  it("refuses a screen that is not there, and saves nothing", async () => {
    const { run, captured, dir } = shots();
    expect(await run("save_screenshot", { screen: 3 })).toEqual({ ok: false, reason: "There is no screen 3: this PC has 2." });
    expect(captured).toEqual([]);
    expect(existsSync(dir())).toBe(false);
  });

  it.skipIf(notWindows)("refuses when Screenshots is a link or a file, and writes nothing through it", async () => {
    mkdirSync(path.join(base, "elsewhere"));
    symlinkSync(path.join(base, "elsewhere"), path.join(folders.pictures, "Screenshots"), "junction");
    const { run } = shots();
    expect(await run("save_screenshot", { screen: 1 })).toEqual({ ok: false, reason: "The path goes through a link or junction: links are not followed." });
    expect(readdirSync(path.join(base, "elsewhere"))).toEqual([]);
    rmSync(path.join(folders.pictures, "Screenshots"));
    writeFileSync(path.join(folders.pictures, "Screenshots"), "a file");
    expect(await run("save_screenshot", { screen: 1 })).toEqual({ ok: false, reason: "Pictures\\Screenshots is a file, not a folder." });
  });

  it("says so when the screen can't be captured", async () => {
    const { run, dir } = shots({ captureScreen: async () => null });
    expect(await run("save_screenshot", { screen: 1 })).toEqual({ ok: false, reason: "Windows did not give a picture of that screen." });
    expect(existsSync(dir()) ? readdirSync(dir()) : []).toEqual([]);
  });

  it("logs only the outcome, never the file name or path", async () => {
    const { run, logged } = shots();
    await run("save_screenshot", { screen: 1 });
    expect(JSON.stringify(logged)).not.toMatch(/Screenshot|Pictures|agent-shots/);
  });
});
