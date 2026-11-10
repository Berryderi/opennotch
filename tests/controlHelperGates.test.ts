import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The control helper sends real input, so its refusal gates cannot be exercised in a test without clicking on the
// user's desktop. This pins the structure instead: every command that sends input or changes a window asks a gate
// first, and the gates refuse the launcher's own windows on every path (a click on the home window's AI switch must
// be as impossible as typing into it).
const script = readFileSync(path.join(__dirname, "..", "resources", "control-helper.ps1"), "utf8");

/** The body of `static <type> <name>(...) { ... }`, by brace matching. */
function body(name: string): string {
  const start = script.search(new RegExp(`static [A-Za-z\\[\\]<>]+ ${name}\\(`));
  if (start < 0) throw new Error(`no function ${name} in the helper`);
  const open = script.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < script.length; i++) {
    if (script[i] === "{") depth++;
    if (script[i] === "}" && --depth === 0) return script.slice(open, i + 1);
  }
  throw new Error(`unbalanced braces in ${name}`);
}

/** Where input or a window change happens. */
const ACTS = /\b(Send|SetCursorPos|SetForegroundWindow|ShowWindow|ShowWindowAsync|SetWindowPos|PostMessage)\(/;
const GATES = /\b(PointRefuse|Refuse|InputBlock)\(/;

describe("control helper: every input path is gated", () => {
  it.each(["Click", "ClickHere", "Scroll", "Type", "Keys", "Focus", "WinOp", "MoveWin"])("%s asks a gate before it acts", (name) => {
    const text = body(name);
    const gate = text.search(GATES);
    const act = text.search(ACTS);
    expect(gate, `${name} has no gate`).toBeGreaterThanOrEqual(0);
    expect(act, `${name} does nothing?`).toBeGreaterThanOrEqual(0);
    expect(gate, `${name} acts before its gate`).toBeLessThan(act);
  });

  it.each(["PointRefuse", "Refuse", "InputBlock"])("the %s gate refuses the launcher's own windows and the helper's", (name) => {
    expect(body(name)).toMatch(/pid == ownerPid \|\| pid == ownPid/);
  });

  it("mouse input is refused for an admin window and for the launcher's own windows alike", () => {
    const gate = body("PointRefuse");
    expect(gate).toContain('"blocked"');
    expect(gate).toContain('"elevated"');
  });

  it("stays pure ASCII", () => {
    // eslint-disable-next-line no-control-regex
    expect(/[^\x00-\x7f]/.test(script)).toBe(false);
  });
});
