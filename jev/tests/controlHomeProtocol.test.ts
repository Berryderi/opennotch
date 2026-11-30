import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatHotkey,
  HOME_PAGE_PARSERS,
  parseEmpty,
  parseHomeState,
  parseSetAi,
  parseSetMode,
  SPEECH_MODEL_MB,
  statusRows,
  type HomeState,
} from "../src/core/control/homeProtocol";

const state = (patch: Omit<Partial<HomeState>, "ai"> & { ai?: Partial<HomeState["ai"]> } = {}): HomeState => ({
  mode: "voice",
  chosen: true,
  on: false,
  hotkey: "Control+Alt+G",
  speech: "ready",
  platformSupported: true,
  ...patch,
  ai: { enabled: true, status: "ready", model: "qwen3:8b", ...patch.ai },
});

describe("parseSetMode", () => {
  it("reads a known mode", () => {
    expect(parseSetMode({ mode: "voice" })).toEqual({ mode: "voice" });
    expect(parseSetMode({ mode: "head" })).toEqual({ mode: "head" });
  });
  it.each([
    ["an unknown mode", { mode: "eyes" }],
    ["a non-string mode", { mode: 1 }],
    ["no mode", {}],
    ["an extra field", { mode: "voice", save: true }],
    ["null", null],
    ["a string", "voice"],
    ["an array", ["voice"]],
    ["a prototype-ish key instead", { constructor: "voice" }],
  ])("refuses %s", (_what, raw) => {
    expect(parseSetMode(raw)).toBeNull();
  });
});

describe("parseSetAi", () => {
  it("reads a boolean", () => {
    expect(parseSetAi({ enabled: false })).toEqual({ enabled: false });
    expect(parseSetAi({ enabled: true })).toEqual({ enabled: true });
  });
  it.each([
    ["a string", { enabled: "true" }],
    ["a number", { enabled: 1 }],
    ["no field", {}],
    ["an extra field", { enabled: true, model: "x" }],
    ["null", null],
  ])("refuses %s", (_what, raw) => {
    expect(parseSetAi(raw)).toBeNull();
  });
});

describe("parseEmpty", () => {
  it("accepts an empty object only", () => {
    expect(parseEmpty({})).toEqual({});
    expect(parseEmpty({ anything: 1 })).toBeNull();
    expect(parseEmpty(null)).toBeNull();
    expect(parseEmpty("x")).toBeNull();
    expect(parseEmpty([])).toBeNull();
  });
});

describe("HOME_PAGE_PARSERS", () => {
  it("has a parser for exactly the five page messages", () => {
    expect(Object.keys(HOME_PAGE_PARSERS).sort()).toEqual(
      ["home:download-speech", "home:open-settings", "home:set-ai", "home:set-mode", "home:toggle"].sort(),
    );
  });
});

describe("parseHomeState", () => {
  it("rebuilds a valid state, dropping extra fields", () => {
    expect(parseHomeState({ ...state(), extra: 1 })).toEqual(state());
  });
  it.each([
    ["an unknown mode", { mode: "eyes" }],
    ["chosen not a boolean", { chosen: "yes" }],
    ["an empty hotkey", { hotkey: "  " }],
    ["an unknown speech status", { speech: "broken" }],
    ["an unknown AI status", { ai: { enabled: true, status: "great", model: "m" } }],
    ["a non-boolean AI switch", { ai: { enabled: "on", status: "ready", model: "m" } }],
    ["a missing AI object", { ai: null }],
  ])("refuses %s", (_what, patch) => {
    expect(parseHomeState({ ...state(), ...patch })).toBeNull();
  });
  it("refuses a non-object", () => {
    expect(parseHomeState(null)).toBeNull();
    expect(parseHomeState("state")).toBeNull();
  });
});

describe("formatHotkey", () => {
  it("shows Control as Ctrl and leaves the rest alone", () => {
    expect(formatHotkey("Control+Alt+G")).toBe("Ctrl+Alt+G");
    expect(formatHotkey("CommandOrControl+Shift+Space")).toBe("Ctrl+Shift+Space");
    expect(formatHotkey("F9")).toBe("F9");
  });
});

describe("statusRows", () => {
  const rowFor = (s: HomeState, id: "speech" | "ai") => statusRows(s).find((r) => r.id === id)!;

  it("reports everything ready with no action to take", () => {
    const rows = statusRows(state());
    expect(rows.map((r) => [r.id, r.tone, r.action])).toEqual([
      ["speech", "ok", null],
      ["ai", "ok", null],
    ]);
  });

  it("offers the download when the speech model is missing, and says its size", () => {
    const row = rowFor(state({ speech: "missing" }), "speech");
    expect(row.tone).toBe("warn");
    expect(row.action).toEqual({ id: "download-speech", label: "Download" });
    expect(row.text).toContain(`${SPEECH_MODEL_MB} MB`);
  });

  it("shows progress, with no second download button, while downloading", () => {
    const row = rowFor(state({ speech: "downloading" }), "speech");
    expect(row.tone).toBe("busy");
    expect(row.action).toBeNull();
  });

  it("tells the user Ollama is not running and that basic commands still work", () => {
    const row = rowFor(state({ ai: { status: "unreachable" } }), "ai");
    expect(row.tone).toBe("warn");
    expect(row.text).toContain("Ollama isn't running: basic commands still work");
  });

  it("names the model to install when it is missing, and offers the settings", () => {
    const row = rowFor(state({ ai: { status: "model_missing", model: "qwen3:8b" } }), "ai");
    expect(row.text).toContain("ollama pull qwen3:8b");
    expect(row.action?.id).toBe("open-settings");
  });

  it("explains a cloud model is refused", () => {
    const row = rowFor(state({ ai: { status: "not_local", model: "gpt-oss:120b-cloud" } }), "ai");
    expect(row.tone).toBe("warn");
    expect(row.text).toContain("cloud model");
    expect(row.action?.id).toBe("open-settings");
  });

  it("shows the AI as off, not as a problem, when the switch is off whatever Ollama says", () => {
    for (const status of ["ready", "unreachable", "model_missing", "not_local", "checking", "off"] as const) {
      const row = rowFor(state({ ai: { enabled: false, status } }), "ai");
      expect(row.tone).toBe("off");
      expect(row.action).toBeNull();
    }
  });

  it("shows a checking state while the AI is being asked", () => {
    expect(rowFor(state({ ai: { status: "checking" } }), "ai").tone).toBe("busy");
  });
});

describe("the home page markup", () => {
  const html = readFileSync(path.join(__dirname, "..", "src", "home", "home.html"), "utf8");

  it("teaches the two-word forms the speech model hears reliably", () => {
    for (const phrase of ["cancel that", "stop that", "undo that", "copy that", "paste that", "hide the numbers", "what can I say"]) {
      expect(html, phrase).toContain(phrase);
    }
  });

  it("has the help list at #help and a CSP that allows only its own files", () => {
    expect(html).toContain('id="help"');
    expect(html).toContain("default-src 'none'; script-src 'self'; style-src 'self'");
  });

  it("loads no remote files", () => {
    expect(html).not.toMatch(/(?:src|href)="https?:/);
  });

  it("marks head-only lines so head mode can show them", () => {
    expect(html).toContain("data-head-only");
  });
});
