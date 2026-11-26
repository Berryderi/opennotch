import { describe, expect, it } from "vitest";
import { mayPaste, runLineAsk } from "../src/core/control/terminals";

const PS = { process: "powershell" };

describe("runLineAsk: only a line that can be shown whole in one pill is ever run", () => {
  it("shows a plain line", () => {
    expect(runLineAsk(PS, "dir")).toBe("Run this in PowerShell: dir? Say confirm, or no");
  });

  // Security review of e1cf33d: a line or paragraph separator could make the pill show two lines as one.
  for (const [name, sep] of [["line separator", " "], ["paragraph separator", " "], ["newline", "\n"], ["carriage return", "\r"], ["NEL", "\u0085"]]) {
    it(`refuses a line holding a ${name}`, () => {
      expect(runLineAsk(PS, `dir${sep}rm x`)).toBeNull();
    });
  }
});

describe("mayPaste: a terminal's free keys are an allowlist, so any other submit-like chord is never free", () => {
  for (const chord of ["ctrl+m", "ctrl+j", "shift+enter", "ctrl+enter", "alt+enter", "numpadenter", "return", "shift+insert", "ctrl+v"]) {
    it(`${chord} is not free`, () => {
      expect(mayPaste(chord)).toBe(true);
    });
  }
  it("Enter is not a paste (it has its own confirm)", () => {
    expect(mayPaste("enter")).toBe(false);
  });
});
