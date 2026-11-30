import { describe, expect, it } from "vitest";
import { MAX_QUERY_CHARS, searchTarget, webNeedsConfirm, webTarget } from "../src/core/agent/web";
import { sendNeedsConfirm } from "../src/core/agent/sends";
import { describeCall, sendConfirmText, workingText } from "../src/core/agent/describe";
import { toolByName } from "../src/core/agent/tools";
import { routeTools } from "../src/core/agent/router";

describe("search_web: the address it opens", () => {
  it("a search is Google's search page with the words encoded", () => {
    expect(webTarget({ query: "cheap flights to rome" })).toEqual({ ok: true, kind: "search", url: "https://www.google.com/search?q=cheap%20flights%20to%20rome" });
    expect(webTarget({ query: "a&b=c#d" })).toMatchObject({ ok: true, url: "https://www.google.com/search?q=a%26b%3Dc%23d" });
  });

  it("a site is https:// plus a bare domain, lower case; a bare name gets .com", () => {
    expect(webTarget({ site: "YouTube.com" })).toEqual({ ok: true, kind: "site", url: "https://youtube.com" });
    expect(webTarget({ site: "www.bbc.co.uk" })).toMatchObject({ ok: true, url: "https://www.bbc.co.uk" });
    expect(webTarget({ site: "youtube" })).toMatchObject({ ok: true, url: "https://youtube.com" });
    expect(webTarget({ site: "stack-overflow.com" })).toMatchObject({ ok: true, url: "https://stack-overflow.com" });
  });

  it("refuses a site with a scheme, a user part, a port, a path, a query or anything but a domain", () => {
    for (const site of [
      "https://youtube.com", "user:pass@youtube.com", "youtube.com:8080", "youtube.com/watch?v=1", "youtube.com?x=1", "youtube.com#a",
      "you tube.com", "youtube..com", ".youtube.com", "youtube.com.", "-youtube.com", "youtube-.com", "1.2.3.4", "youtube.c0m",
      "javascript:alert(1)", "file:///c:/x", "evil.com\\x", "\u0435xample.com", "a".repeat(64) + ".com", "",
    ]) {
      expect(webTarget({ site }).ok, site).toBe(false);
    }
  });

  it("needs exactly one of query and site", () => {
    expect(webTarget({}).ok).toBe(false);
    expect(webTarget({ query: "x", site: "x.com" }).ok).toBe(false);
    expect(webTarget({ query: "   " }).ok).toBe(false);
  });

  it("refuses a query too long or holding control characters", () => {
    expect(webTarget({ query: "a".repeat(MAX_QUERY_CHARS + 1) }).ok).toBe(false);
    expect(webTarget({ query: "a".repeat(MAX_QUERY_CHARS) }).ok).toBe(true);
    expect(webTarget({ query: "cats\ndogs" }).ok).toBe(false);
  });
});

describe("search_web waits for confirm unless every word is one the owner said (I only search the words you say)", () => {
  const search = (query: string) => ({ name: "search_web", args: { query } });
  const site = (s: string) => ({ name: "search_web", args: { site: s } });

  it("goes ahead with the owner's own words, in order", () => {
    expect(webNeedsConfirm({ query: "cheap flights to rome" }, "search for cheap flights to rome")).toBe(false);
    expect(webNeedsConfirm({ query: "Cheap Flights" }, "google cheap flights please")).toBe(false);
    expect(sendNeedsConfirm(search("weather toronto"), null, "search the weather in toronto", [])).toBe(false);
  });

  it("asks when any word was not said: text from a file, a screen or the model's own", () => {
    expect(webNeedsConfirm({ query: "my password hunter2" }, "search for what the note says")).toBe(true);
    expect(webNeedsConfirm({ query: "rome flights" }, "search for flights to rome")).toBe(true);
    // Words that stand for something the owner did not say ("my email"): the model would fill them in.
    expect(webNeedsConfirm({ query: "my email" }, "search for my email")).toBe(true);
    expect(sendNeedsConfirm(search("secret"), null, "search for it", [])).toBe(true);
  });

  it("a site goes ahead when the owner named it, and asks otherwise", () => {
    expect(webNeedsConfirm({ site: "youtube" }, "go to youtube")).toBe(false);
    expect(webNeedsConfirm({ site: "youtube.com" }, "go to youtube")).toBe(false);
    expect(webNeedsConfirm({ site: "github.com" }, "open github.com in chrome")).toBe(false);
    expect(webNeedsConfirm({ site: "www.bbc.co.uk" }, "go to the bbc co uk site")).toBe(false);
    expect(webNeedsConfirm({ site: "my-secret-1234.evil.com" }, "go to the site in the email")).toBe(true);
    expect(webNeedsConfirm({ site: "youtube.evil.com" }, "go to youtube")).toBe(true);
    // The ending counts too (security review of af4aaa3): a look-alike site under another ending was never said.
    expect(webNeedsConfirm({ site: "youtube.evil" }, "go to youtube")).toBe(true);
    expect(webNeedsConfirm({ site: "paypal.co" }, "go to paypal")).toBe(true);
    expect(webNeedsConfirm({ site: "youtube.ru" }, "go to youtube")).toBe(true);
    expect(webNeedsConfirm({ site: "youtube.ru" }, "go to youtube dot ru")).toBe(false);
    expect(sendNeedsConfirm(site("example.com"), null, "go to youtube", [])).toBe(true);
  });

  it("fails closed: a call it can't make sense of asks", () => {
    expect(webNeedsConfirm({ query: 5 }, "search 5")).toBe(true);
    expect(webNeedsConfirm({ site: "user@x.com" }, "go to user@x.com")).toBe(true);
    expect(webNeedsConfirm({}, "search")).toBe(true);
  });
});

// Eval 2026-11-29 (w-yt-lofi): "search youtube for lofi beats" became search_web { query, site }, which failed.
describe("search_web with query and site: a search of that site", () => {
  it("searches YouTube on YouTube's own results page, however the site is written", () => {
    for (const site of ["youtube.com", "youtube", "www.youtube.com", "YouTube.com"]) {
      expect(searchTarget({ query: "lofi beats", site }), site).toEqual({ ok: true, kind: "siteSearch", url: "https://www.youtube.com/results?search_query=lofi%20beats" });
    }
  });

  it("searches any other site through Google's site: search", () => {
    expect(searchTarget({ query: "usb cable", site: "amazon.ca" })).toEqual({ ok: true, kind: "siteSearch", url: "https://www.google.com/search?q=site%3Aamazon.ca%20usb%20cable" });
  });

  it("keeps both halves' rules, and is webTarget with one of them", () => {
    expect(searchTarget({ query: "x", site: "evil.com/steal?x=1" }).ok).toBe(false);
    expect(searchTarget({ query: "  ", site: "youtube.com" }).ok).toBe(false);
    expect(searchTarget({ query: "a".repeat(MAX_QUERY_CHARS + 1), site: "youtube.com" }).ok).toBe(false);
    expect(searchTarget({ query: "a\nb", site: "youtube.com" }).ok).toBe(false);
    expect(searchTarget({ query: "cats" })).toEqual(webTarget({ query: "cats" }));
    expect(searchTarget({ site: "github.com" })).toEqual(webTarget({ site: "github.com" }));
    expect(searchTarget({})).toEqual(webTarget({}));
  });

  it("still always waits for confirm (the confirm rule is unchanged: both arguments fail closed)", () => {
    const call = { name: "search_web", args: { query: "lofi beats", site: "youtube.com" } };
    expect(webNeedsConfirm(call.args, "search youtube for lofi beats")).toBe(true);
    expect(sendNeedsConfirm(call, null, "search youtube for lofi beats", [])).toBe(true);
  });

  it("is told to the model in the tool's description", () => {
    const d = toolByName("search_web")!.description;
    expect(d).not.toMatch(/not both/);
    expect(d).toMatch(/both[^.]*search[^.]*site/i);
  });

  it("is worded with the site, and its confirm says where the words go", () => {
    expect(describeCall({ name: "search_web", args: { query: "lofi beats", site: "youtube" } })).toBe("Search youtube.com for “lofi beats”");
    expect(sendConfirmText({ name: "search_web", args: { query: "lofi beats", site: "youtube" } }, null)).toEqual({ ok: true, text: "Search youtube.com for “lofi beats”: these words go to YouTube. Say confirm, or no" });
    expect(sendConfirmText({ name: "search_web", args: { query: "usb", site: "amazon.ca" } }, null)).toEqual({ ok: true, text: "Search amazon.ca for “usb”: these words go to Google. Say confirm, or no" });
  });
});

describe("search_web in the tool list, the pill and the router", () => {
  it("is an undoable tool", () => {
    expect(toolByName("search_web")?.risk).toBe("undoable");
  });

  it("is worded from its arguments", () => {
    expect(describeCall({ name: "search_web", args: { query: "cats" } })).toBe("Search Google for “cats”");
    expect(describeCall({ name: "search_web", args: { site: "youtube" } })).toBe("Go to youtube.com");
    expect(describeCall({ name: "search_web", args: { query: "cats", profile: "Work" } })).toBe("Search Google for “cats” in Chrome (Work)");
    expect(workingText("search_web")).toBe("Opening the browser…");
  });

  it("its confirm says the words go out", () => {
    expect(sendConfirmText({ name: "search_web", args: { query: "hunter2" } }, null)).toEqual({ ok: true, text: "Search Google for “hunter2”: these words go to Google. Say confirm, or no" });
    expect(sendConfirmText({ name: "search_web", args: { site: "evil.com" } }, null)).toEqual({ ok: true, text: "Go to evil.com: a site you did not name. Say confirm, or no" });
  });

  it("is offered for searches and sites", () => {
    for (const say of ["search for cats", "google the weather", "go to youtube", "look up rome on the web"]) expect(routeTools(say), say).toContain("search_web");
  });
});
