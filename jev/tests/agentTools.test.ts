import { describe, expect, it } from "vitest";
import { needsConfirm, toolByName, TOOLS } from "../src/core/agent/tools";

describe("PC agent tool list", () => {
  it("has unique names and closed parameter schemas", () => {
    const names = TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of TOOLS) {
      expect(t.params.additionalProperties, t.name).toBe(false);
      for (const r of t.params.required) expect(Object.keys(t.params.properties), t.name).toContain(r);
    }
  });

  it("makes every permanent action wait for confirm, and only those", () => {
    for (const name of ["close_window", "delete_to_recycle_bin", "move_file", "run_command"]) expect(needsConfirm(name), name).toBe(true);
    for (const name of ["system_info", "read_file", "open", "type_text", "set_volume", "answer"]) expect(needsConfirm(name), name).toBe(false);
  });

  it("says close_window and focus_window need a title, and that \"this window\" and tabs are not theirs", () => {
    for (const name of ["close_window", "focus_window"]) {
      const t = toolByName(name)!;
      expect(t.params.required, name).toContain("window");
      expect(t.params.properties.window, name).toMatchObject({ type: "string", minLength: 1 });
    }
    expect(toolByName("close_window")!.description).toMatch(/this window/i);
    expect(toolByName("close_window")!.description).toMatch(/tab/i);
  });

  it("lets window_action name its window (optional, never empty), and stays undoable", () => {
    const t = toolByName("window_action")!;
    expect(t.params.properties.window).toMatchObject({ type: "string", minLength: 1 });
    expect(t.params.required).toEqual(["action"]);
    expect(t.risk).toBe("undoable");
  });

  it("treats a tool it does not know as needing confirm", () => {
    expect(toolByName("format_disk")).toBeUndefined();
    expect(needsConfirm("format_disk")).toBe(true);
  });
});
