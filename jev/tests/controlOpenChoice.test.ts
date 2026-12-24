import { describe, expect, it } from "vitest";
import { mayList, pageEntries } from "../src/core/catalog/chromePages";
import { decideOpen } from "../src/core/control/openChoice";
import type { Option, Resolution, Status } from "../src/core/types";

const option = (label: string, type: "appsFolder" | "website" = "appsFolder"): Option => ({
  label,
  targets: [{ entry: { id: label, kind: type === "website" ? "website" : "app", label, launch: type === "website" ? { type, url: "https://x.test" } : { type, appId: label } } }],
});
const res = (item: string, status: Status, labels: string[]): Resolution => ({
  item,
  status,
  options: labels.map((l) => option(l)),
  source: "local",
  confidence: status === "green" ? 0.95 : 0.6,
});

describe("decideOpen", () => {
  it("launches every sure item's first option and teaches nothing", () => {
    const d = decideOpen([res("spotify", "green", ["Spotify"]), res("discord", "green", ["Discord"])]);
    expect(d.kind).toBe("launch");
    if (d.kind !== "launch") return;
    expect(d.targets.map((t) => t.entry.label)).toEqual(["Spotify", "Discord"]);
    expect(d.taught).toBeNull();
  });

  it("nothing found is none", () => {
    expect(decideOpen([])).toEqual({ kind: "none" });
    expect(decideOpen([res("zzz", "none", [])])).toEqual({ kind: "none" });
  });

  it("one unsure item gives its readings as choices, at most five", () => {
    expect(decideOpen([res("no pad", "amber", ["Notepad", "Notepad++", "OneNote", "Paint", "Photos", "Clock"])])).toEqual({
      kind: "unsure",
      choices: ["Notepad", "Notepad++", "OneNote", "Paint", "Photos"],
    });
  });

  it("an unsure item among several gives no choices (the request is refused, as before)", () => {
    expect(decideOpen([res("spotify", "green", ["Spotify"]), res("no pad", "amber", ["Notepad"])])).toEqual({ kind: "unsure", choices: [] });
  });

  it("a pick launches that reading and teaches it for the words that were said", () => {
    const d = decideOpen([res("no pad", "amber", ["Notepad", "Notepad++"])], 1);
    expect(d.kind).toBe("launch");
    if (d.kind !== "launch") return;
    expect(d.targets.map((t) => t.entry.label)).toEqual(["Notepad++"]);
    expect(d.taught?.item).toBe("no pad");
    expect(d.taught?.targets.map((t) => t.entry.label)).toEqual(["Notepad++"]);
  });

  it("a pick that does not fit what is there now is unsure with no choices, never a different launch", () => {
    expect(decideOpen([res("no pad", "amber", ["Notepad"])], 3)).toEqual({ kind: "unsure", choices: [] });
    expect(decideOpen([res("a", "amber", ["A"]), res("b", "amber", ["B"])], 0)).toEqual({ kind: "unsure", choices: [] });
    expect(decideOpen([res("no pad", "amber", ["Notepad"])], -1)).toEqual({ kind: "unsure", choices: [] });
  });
});

// Made-up pages. The card is read out on the phone, which others may see.
const page = (title: string, url: string, score = 3): Option => {
  const entry = pageEntries([{ profileDir: "Default", pages: [{ title, url, score }] }])[0]!;
  return { label: entry.label, targets: [{ entry, profileDir: "Default" }] };
};
const weak = (item: string, options: Option[]): Resolution => ({ item, status: "amber", options, source: "local", confidence: 0.6 });

describe("decideOpen: browser pages on the card", () => {
  const app = option("Demo Player");
  const unrelated = page("Fern care tips", "https://plants.example/ferns");
  const titled = page("Lease demo notes", "https://notes.example/a");
  const sited = page("Lease portal", "https://demo.example/");
  const half = page("Lease prices", "https://prices.example/");

  it("offers a history page only when its title and its site hold every spoken word", () => {
    expect(decideOpen([weak("open the lease demo page", [unrelated, titled, half, sited, app])])).toEqual({
      kind: "unsure",
      choices: ["Page: Lease demo notes", "Page: Lease portal", "Demo Player"],
    });
  });

  it("a pick counts along the list that was read out", () => {
    const d = decideOpen([weak("lease demo", [unrelated, app, titled])], 1);
    expect(d.kind === "launch" && d.targets.map((t) => t.entry.label)).toEqual(["Page: Lease demo notes"]);
  });

  it("nothing left to offer is not found, never an empty card", () => {
    expect(decideOpen([weak("lease demo", [unrelated, half])])).toEqual({ kind: "none" });
  });

  it("a bookmark follows the same rule", () => {
    const saved = page("Fern care tips", "https://plants.example/ferns", Infinity);
    expect(decideOpen([weak("lease demo", [saved])])).toEqual({ kind: "none" });
    expect(decideOpen([weak("fern tips", [saved])])).toEqual({ kind: "unsure", choices: ["Page: Fern care tips"] });
  });

  it("a sure match by a learned word still opens, though neither title nor site holds the word", () => {
    const d = decideOpen([{ ...weak("homeroom", [unrelated]), status: "green", learned: [{ word: "homeroom", sites: ["plants.example"] }] }]);
    expect(d.kind === "launch" && d.targets.map((t) => t.entry.label)).toEqual(["Page: Fern care tips"]);
  });

  it("a sure match still opens a history page", () => {
    const d = decideOpen([{ ...weak("plants", [unrelated]), status: "green" }]);
    expect(d.kind).toBe("launch");
  });
});

describe("mayList: a site's name alone lists no history page", () => {
  const entryOf = (o: Option) => o.targets[0]!.entry;
  const draft = entryOf(page("Lease draft - Google Docs", "https://docs.google.com/document/d/1"));

  it.each([
    ["in the site only", entryOf(page("Lease draft", "https://docs.example/")), "docs"],
    ["in the title and the site", draft, "docs"],
    ["both of the site's names", draft, "google docs"],
  ])("not listed for a site word %s", (_case, entry, said) => {
    expect(mayList(entry, said)).toBe(false);
  });

  it("listed for a title word, alone or with a site word", () => {
    expect(mayList(draft, "lease")).toBe(true);
    expect(mayList(draft, "my lease docs")).toBe(true);
  });

  it("does not count the title's own suffix, which the address may spell differently", () => {
    const budget = entryOf(page("Budget - Google Sheets", "https://docs.google.com/spreadsheets/d/1"));
    expect(mayList(budget, "sheets")).toBe(false);
    expect(mayList(budget, "google sheets")).toBe(false);
    expect(mayList(budget, "budget sheets")).toBe(true);
  });

  it("decides by one source at a time", () => {
    const [both] = pageEntries([
      { profileDir: "Default", pages: [{ title: "Lease draft", url: "https://docs.example/", score: 3 }] },
      { profileDir: "Profile 1", pages: [{ title: "Lease draft", url: "https://files.example/", score: 2 }] },
    ]);
    expect(mayList(both!, "lease docs files")).toBe(false);
    expect(mayList(both!, "lease files")).toBe(true);
  });
});
