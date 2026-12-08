// conhost.exe started with usable input and output handles ("ignore" is NUL) opens no window, reads the end of that
// input and quits, with its program: start_claude said "Done" and no Claude ran (Andrei's PC, 2026-12-03).
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { startDetached } from "../src/core/launch";

const CONHOST = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "conhost.exe");

describe.skipIf(process.platform !== "win32")("startDetached with a console window (Windows)", () => {
  it("the program keeps running in a real console, in its folder, with its arguments intact", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "launch-console-")));
    try {
      const cwd = path.join(root, "my [shop] app");
      await mkdir(cwd);
      const marker = path.join(root, "out.json");
      const script = path.join(root, "child.js");
      // Written only after 2.5 s: a console that quits at once takes the program with it before that.
      await writeFile(
        script,
        `setTimeout(() => require("fs").writeFileSync(${JSON.stringify(marker)}, JSON.stringify({
          tty: [process.stdin.isTTY, process.stdout.isTTY], cwd: process.cwd(), args: process.argv.slice(2),
          leaked: Object.keys(process.env).filter((k) => /^OPENNOTCH_LAUNCH/i.test(k)) })), 2500);`,
      );
      const args = ["--setting-sources=", "--tools", "Read,Edit", "--", "fix the \"failing\" test & echo hi; it's 100% $env:PATH `broken` ^ | \\\"x\\\" C:\\my dir\\"];
      expect(await startDetached({ file: CONHOST, args: [process.execPath, script, ...args], cwd })).toBe(true);
      // Waits for the file itself (the program's real work), not for a fixed time: a busy PC can start node late.
      let got: string | null = null;
      for (let i = 0; i < 300 && !got; i++) {
        got = await readFile(marker, "utf8").catch(() => null);
        if (!got) await new Promise((r) => setTimeout(r, 100));
      }
      expect(JSON.parse(got ?? "null")).toEqual({ tty: [true, true], cwd, args, leaked: [] });
    } finally {
      // The console lets go of its folder a moment after its program ends.
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  }, 60_000);

  it("resolves false when the program in the console ends at once", async () => {
    // startDetached calls a console "started" once it has stayed up CONSOLE_ALIVE_MS (1 s). On a busy PC, node can need
    // longer than that just to start and exit, and true is then the right answer for that run (it was still alive at
    // the check): nothing in the test can see the exit time. So ask again, up to ATTEMPTS times, and require the false
    // that a console which really ended at once must give. A regression that always says true fails every attempt.
    const ATTEMPTS = 5;
    const answers: boolean[] = [];
    for (let i = 0; i < ATTEMPTS && !answers.includes(false); i++) {
      answers.push(await startDetached({ file: CONHOST, args: [process.execPath, "-e", "0"], cwd: tmpdir() }));
    }
    expect(answers).toContain(false);
  }, 90_000);

  it("resolves false at once, whatever the load, when the program in the console does not exist", async () => {
    // Needs no program to start and finish, so it does not depend on how fast this PC is right now.
    expect(await startDetached({ file: CONHOST, args: [path.join(tmpdir(), "launch-console-no-such-dir", "no-such-program.exe")], cwd: tmpdir() })).toBe(false);
  }, 20_000);
});
