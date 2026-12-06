// The sentence under the Claude key field (src/components/desk/ClaudeKeyRow.tsx) says how many window titles go to
// Anthropic. The number must stay the engine's own limit, so the page can't promise less than is sent (security row 8).
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_CONTEXT_WINDOWS } from "../src/core/agent/context";

const source = readFileSync(path.join(__dirname, "..", "..", "src", "components", "desk", "ClaudeKeyRow.tsx"), "utf8");

describe("the key field's note on what goes to Anthropic", () => {
  it("names the engine's window limit, the request, file or window text and the screen picture", () => {
    const sentence = /CLAUDE_KEY_SENDS =\s*"([^"]+)"/.exec(source)?.[1] ?? "";
    expect(sentence).toContain(`up to ${MAX_CONTEXT_WINDOWS} open windows`);
    expect(sentence).toMatch(/what you ask/);
    expect(sentence).toMatch(/text of a file or a window/);
    expect(sentence).toMatch(/picture of your screen/);
    expect(sentence).toMatch(/sent to Anthropic/);
    expect(sentence).toContain("the clipboard");
    expect(sentence).toContain("all of them when it checks what is open");
  });

  it("is shown under the paste field", () => {
    expect(source).toMatch(/<small className="desk-key__note">\{CLAUDE_KEY_SENDS\}<\/small>/);
  });
});
