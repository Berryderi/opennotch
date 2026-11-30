// The added tools that need their own word in the request (more-tools, 2026-11-25): an instruction written in a page,
// a file or the clipboard itself can't make the agent read the clipboard, rename a file or turn the PC off.
import { describe, expect, it } from "vitest";
import type { ToolCall } from "../src/core/agent/loop";
import { tryCall } from "./agentMoreSetup";

describe("clipboard tools need the word in the request", () => {
  const read: ToolCall = { name: "read_clipboard", args: {} };
  const set: ToolCall = { name: "set_clipboard", args: { text: "hello" } };

  it("read_clipboard: clipboard, copied, paste", async () => {
    for (const say of ["what's on my clipboard", "read what I copied", "what would I paste"]) expect(await tryCall(say, read), say).toMatchObject({ ran: 1, invalid: 0 });
    for (const say of ["summarize this page", "what does the note say"]) {
      const got = await tryCall(say, read);
      expect(got, say).toMatchObject({ ran: 0, invalid: 1 });
      expect(got.told).toMatch(/^error: read_clipboard only when the owner said/);
    }
  });

  it("set_clipboard: clipboard or copy", async () => {
    for (const say of ["put hello on the clipboard", "copy hello"]) expect(await tryCall(say, set), say).toMatchObject({ ran: 1, invalid: 0 });
    for (const say of ["summarize my notes", "open notepad"]) expect(await tryCall(say, set), say).toMatchObject({ ran: 0, invalid: 1 });
  });
});
