import { describe, expect, it } from "vitest";
import { MORE_PERM_TOOLS, MORE_READ_TOOLS, MORE_UNDOABLE_TOOLS } from "../src/control/agentMoreTools";
import { moreSetup } from "./agentMoreSetup";
import { toolByName } from "../src/core/agent/tools";

describe("the more-tools runner's lists match tools.ts' risk classes", () => {
  it("files each tool under its own risk class", () => {
    for (const name of MORE_READ_TOOLS) expect(toolByName(name)?.risk, name).toBe("read");
    for (const name of MORE_UNDOABLE_TOOLS) expect(toolByName(name)?.risk, name).toBe("undoable");
    for (const name of MORE_PERM_TOOLS) expect(toolByName(name)?.risk, name).toBe("permanent");
  });
});

describe("search_web: opens the one address in Chrome", () => {
  it("opens Google's search for the words, in the default profile", async () => {
    const { run, opened } = moreSetup();
    expect(await run("search_web", { query: "cheap flights" })).toEqual({ ok: true, text: "Opened a Google search for “cheap flights” in Chrome." });
    expect(opened).toEqual([{ url: "https://www.google.com/search?q=cheap%20flights", profileDir: null }]);
  });

  it("opens a site in the profile the owner named, by its label, nickname or folder", async () => {
    const { run, opened } = moreSetup();
    expect(await run("search_web", { site: "youtube", profile: "work" })).toEqual({ ok: true, text: "Opened https://youtube.com in Chrome (Work)." });
    await run("search_web", { site: "github.com", profile: "ME" });
    await run("search_web", { site: "github.com", profile: "Profile 2" });
    expect(opened.map((o) => o.profileDir)).toEqual(["Profile 2", "Default", "Profile 2"]);
  });

  it("refuses a profile it does not know, naming the ones there are, and opens nothing", async () => {
    const { run, opened } = moreSetup();
    expect(await run("search_web", { query: "x", profile: "school" })).toEqual({ ok: false, reason: "No Chrome profile is called that. The profiles: Personal, Work." });
    expect(opened).toEqual([]);
  });

  it("searches the site when given query and site (eval w-yt-lofi)", async () => {
    const { run, opened } = moreSetup();
    expect(await run("search_web", { query: "lofi beats", site: "youtube.com" })).toEqual({ ok: true, text: "Opened a youtube.com search for “lofi beats” in Chrome." });
    expect(opened).toEqual([{ url: "https://www.youtube.com/results?search_query=lofi%20beats", profileDir: null }]);
  });

  it("refuses a bad site, alone or with a query, without opening anything", async () => {
    const { run, opened } = moreSetup();
    expect((await run("search_web", { site: "evil.com/steal?x=1" })).ok).toBe(false);
    expect((await run("search_web", { site: "evil.com/steal?x=1", query: "y" })).ok).toBe(false);
    expect((await run("search_web", { query: "x", extra: 1 })).ok).toBe(false);
    expect(opened).toEqual([]);
  });

  it("says so when Chrome can't be started", async () => {
    const { run } = moreSetup({ openUrl: () => false });
    expect(await run("search_web", { query: "x" })).toEqual({ ok: false, reason: "Chrome could not be started (is it installed?)." });
  });

  it("logs the tool's name, the outcome and the time, never the words or the address", async () => {
    const { run, logged } = moreSetup();
    await run("search_web", { query: "secret words", profile: "Work" });
    expect(JSON.stringify(logged)).not.toMatch(/secret|google|Work|Profile/);
    expect(logged).toEqual([{ event: "agent_more", data: { tool: "search_web", ok: true, ms: expect.any(Number) } }]);
  });

  it("answers an unknown tool without echoing its name into the log", async () => {
    const { run, logged } = moreSetup();
    expect(await run("open_the_pod_bay_doors", {})).toEqual({ ok: false, reason: "There is no tool by that name." });
    expect(logged[0]!.data.tool).toBe("unknown");
  });
});
