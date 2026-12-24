// "Open my lease demo file" as it went wrong in real use (2026-12-24): the agent's own steps through the real tool glue
// and the real executor, with five unsure guesses beside the one found file. Each way must end in exactly one open of
// that file by its usual Windows program, with no "Which one?" card. The names are made up.
import { describe, expect, it } from "vitest";
import { agentActTools } from "../src/control/agentActTools";
import { agentReadTools } from "../src/control/agentReadTools";
import { appSlots, composeRunner } from "../src/control/agentRunner";
import type { ToolResult } from "../src/core/agent/readTools";
import { Executor } from "../src/core/control/executor";
import type { Logger } from "../src/core/log";
import type { Entry } from "../src/core/types";

const LEASE = String.raw`C:\Users\a\Documents\Lease (demo).txt`;
const GUESSES = ["Lease Manager", "Demo Player", "Release Notes", "Lessons", "Leash"];
const log: Logger = { info: () => {}, warn: () => {}, error: () => {} };

function pc() {
  const opened: string[] = [];
  const said: string[] = [];
  let clock = 0;
  const helper = {
    windows: async () => [],
    find: async () => ({ ok: true as const, items: [{ path: LEASE, folder: false }] }),
    pointer: async () => ({ x: 0, y: 0 }),
  } as never;
  const executor = new Executor({
    helper,
    screens: () => [],
    open: async (_what, pick) => {
      if (pick === undefined) return { status: "unsure", choices: GUESSES };
      opened.push(GUESSES[pick]!);
      return { status: "launched", count: 1, inBrowser: false };
    },
    openFile: async (path) => (opened.push(path), { status: "launched", count: 1, inBrowser: false }),
    ground: async () => ({ kind: "none" }),
    ui: { say: (text) => void said.push(text), cue: () => {}, hideCue: () => {}, badges: () => {} },
    showHelp: () => {},
    // Every wait ends at once and moves the clock on, so a card nobody answers times out.
    after: (ms, fn) => {
      clock += ms;
      const t = setTimeout(fn, 0);
      return () => clearTimeout(t);
    },
    now: () => clock,
    log,
  });
  const apps: Entry[] = GUESSES.map((label) => ({ id: `app:${label}`, kind: "app", label, launch: { type: "appsFolder", appId: label } }));
  const folders = () => ({ desktop: "C:\\none", documents: "C:\\none", downloads: "C:\\none", pictures: "C:\\none", music: "C:\\none", videos: "C:\\none" });
  // pathKind and realPath stand in for the disk: the made-up file is there and is no link.
  const act = agentActTools({ executor, helper, screens: () => [], folders, log, ...{ pathKind: async () => "file" as const, realPath: async (p: string) => p } });
  const none = async (): Promise<ToolResult> => ({ ok: false, reason: "not in this test" });
  const { run } = composeRunner(
    appSlots({ read: agentReadTools({ helper, apps: async () => apps, screens: () => [], log }), act, perm: Object.assign(none, { windowToClose: () => {} }), more: none, commands: false }),
  );
  return { run, opened, said };
}

describe("open my lease demo file: every way the agent went about it opens that one file", () => {
  const endsWell = (p: ReturnType<typeof pc>) => {
    expect(p.opened).toEqual([LEASE]);
    expect(p.said.filter((t) => t.startsWith("Which one?"))).toEqual([]);
  };

  it("find_apps, then open by name", async () => {
    const p = pc();
    await p.run("find_apps", { query: "lease demo" });
    await p.run("open", { what: "lease demo" });
    endsWell(p);
  });

  it("find_files, then open with the returned path", async () => {
    const p = pc();
    const found = await p.run("find_files", { query: "lease demo" });
    expect(found.ok && found.text).toContain(LEASE);
    expect(await p.run("open", { what: LEASE })).toMatchObject({ ok: true });
    endsWell(p);
  });

  it("open by name at once", async () => {
    const p = pc();
    await p.run("open", { what: "lease demo" });
    endsWell(p);
  });

  it("find_files, open the path, and by name if that is refused", async () => {
    const p = pc();
    await p.run("find_files", { query: "lease demo" });
    const byPath = await p.run("open", { what: LEASE });
    if (!byPath.ok) await p.run("open", { what: "lease demo" });
    endsWell(p);
  });
});
