import { describe, expect, it } from "vitest";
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
