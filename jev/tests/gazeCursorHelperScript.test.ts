import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CursorHelper, type HelperProcess } from "../src/core/gaze/cursorHelper";
import { HELPER_START_TIMEOUT_MS, HELPER_TIMEOUT_MS } from "../src/core/gaze/cursorTuning";
import { nullLogger } from "../src/core/log";
import { spawnHelperProcess } from "../src/core/screen/helperProcess";

const SCRIPT = path.join(__dirname, "..", "resources", "gaze-cursor.ps1");
const timers = {
  after: (ms: number, fn: () => void) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

describe.skipIf(process.platform !== "win32")("resources/gaze-cursor.ps1 on this PC (never moves the pointer, never clicks)", () => {
  let proc: HelperProcess;
  let helper: CursorHelper;
  const lines: string[] = [];

  beforeAll(async () => {
    const spawn = (): HelperProcess => {
      proc = spawnHelperProcess(SCRIPT, process.pid, nullLogger, "C:\\Users\\nobody");
      proc.onLine((line) => lines.push(line));
      return proc;
    };
    helper = new CursorHelper(spawn, nullLogger, { onExit: () => {} }, timers, HELPER_TIMEOUT_MS * 5, HELPER_START_TIMEOUT_MS);
    await helper.start();
  }, HELPER_START_TIMEOUT_MS + 5000);

  afterAll(() => helper.stop());

  it("says where the pointer is, in whole pixels", async () => {
    const reply = await helper.pos();
    expect(reply.moved).toBe(false);
    expect(Number.isInteger(reply.at.x) && Number.isInteger(reply.at.y)).toBe(true);
  });

  it("refuses to move the pointer when it isn't where the caller expected", async () => {
    const { at } = await helper.pos();
    const reply = await helper.move({ x: at.x + 50, y: at.y }, { x: at.x + 7, y: at.y + 7 });
    expect(reply.moved).toBe(false);
  });

  it("answers a lookup with control types and rectangles only", async () => {
    const { at } = await helper.pos();
    const reply = await helper.near(at, 76);
    for (const item of reply.items) {
      expect(Object.keys(item).sort()).toEqual(["rect", "type"]);
      expect(item.type).toMatch(/^[A-Za-z]+$/);
    }
    expect(reply.ms).toBeGreaterThanOrEqual(0);
  });

  it("answers 'bad' to an unknown action and sends no input", async () => {
    const before = lines.length;
    proc.write("999999 act dance");
    await vi.waitFor(() => expect(lines.slice(before).some((l) => l.includes('"id":999999'))).toBe(true), { timeout: HELPER_TIMEOUT_MS });
    expect(lines.slice(before).find((l) => l.includes('"id":999999'))).toBe('{"id":999999,"ok":false,"reason":"bad"}');
  });
});
