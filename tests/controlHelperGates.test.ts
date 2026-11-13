import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_NAME_CHARS, MAX_TEXT_CHARS } from "../src/core/control/helper";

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

  it("the password gate fails closed: an unreadable or missing focused element blocks typing", () => {
    const text = body("InputBlock");
    // No empty catch that falls through to "allowed".
    expect(text).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}\s*return null;/);
    expect(text).toMatch(/return focused\.Current\.IsPassword \? "password" : null;/);
    // The only way out with "allowed" is the line that read the element and found it is not a password box.
    expect(text).not.toMatch(/return null;/);
    expect(text.trimEnd()).toMatch(/return "blocked";\s*\}$/);
  });

  it("scan tells the launcher when it cut an element's name, so a risky word past the cut is not missed", () => {
    expect(body("Scan")).toMatch(/\\"cut\\":" \+ Bool\(name != null && name\.Length > MAX_NAME\)/);
  });

  it("element names (scan and hit) are cut at MAX_NAME, the launcher's limit; titles and process names at MAX_TEXT", () => {
    expect(script).toMatch(new RegExp(`const int MAX_NAME = ${MAX_NAME_CHARS};`));
    expect(script).toMatch(new RegExp(`const int MAX_TEXT = ${MAX_TEXT_CHARS};`));
    expect(body("Scan")).toContain("Quote(name, MAX_NAME)");
    expect(body("Hit")).toContain("Quote(name, MAX_NAME)");
    expect(body("Hit")).toContain("if (name.Length > MAX_NAME) cut = true;");
  });

  it("a click is bound to the window the launcher chose: another window at the point is 'changed', before any input", () => {
    const text = body("Click");
    const bound = text.search(/if \(RootAt\(at\) != expect\) return Fail\(id, "changed"\);/);
    expect(bound, "Click does not check the window at the point").toBeGreaterThanOrEqual(0);
    expect(bound).toBeLessThan(text.search(ACTS));
  });

  it("the hit test only reads, refuses the launcher's own windows, and fails closed when it cannot read", () => {
    const text = body("Hit");
    expect(text).not.toMatch(ACTS);
    expect(text).toMatch(/Refuse\(root, true\)/);
    expect(text).toMatch(/info\.ProcessId == \(int\)ownerPid \|\| info\.ProcessId == \(int\)ownPid\) return Fail\(id, "blocked"\)/);
    expect(text).toMatch(/catch \(Exception\) \{[^}]*return Fail\(id, "blocked"\);/);
    // A walk that stopped early (too deep, too many names) says so, and the launcher treats that as risky.
    expect(text).toMatch(/if \(!ended\) cut = true;/);
  });

  it("a hit-test name not tied to the window at the point is untrusted (cut), so the click asks", () => {
    // UI Automation can answer for a window that RootAt skipped (a click-through window on top): its names may not
    // be what the click reaches. Checked on every element the walk reads, before any name is kept. Tied means the
    // root window's process, or (an app drawn by another process, like Calculator inside ApplicationFrameHost) the
    // element's own or nearest ancestor's window handle has the root window as its top-level window.
    const text = body("Hit");
    expect(text).toMatch(/GetWindowThreadProcessId\(root, out rootPid\);/);
    const check = text.search(/if \(info\.ProcessId != \(int\)rootPid && !InRoot\(e, root\)\) cut = true;/);
    expect(check, "Hit does not check the element is tied to the root window").toBeGreaterThanOrEqual(0);
    expect(check).toBeLessThan(text.search(/names\.Append\(Quote\(name, MAX_NAME\)\)/));
  });

  it("InRoot only reads, goes up to the nearest element with a window handle, and fails closed", () => {
    const text = body("InRoot");
    expect(text).not.toMatch(ACTS);
    expect(text).toMatch(/TreeWalker\.RawViewWalker/);
    expect(text).toMatch(/\.NativeWindowHandle/);
    // The first handle found decides: no looking further up for a better answer.
    expect(text).toMatch(/if \(handle != 0\) return GetAncestor\(new IntPtr\(handle\), GA_ROOT\) == root;/);
    // A bounded walk, and no handle found (or too deep) is not tied.
    expect(text).toMatch(/depth < MAX_HIT_DEPTH/);
    expect(text.trimEnd()).toMatch(/return false;\s*\}$/);
  });

  it("stays pure ASCII", () => {
    // eslint-disable-next-line no-control-regex
    expect(/[^\x00-\x7f]/.test(script)).toBe(false);
  });
});
