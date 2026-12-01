import { describe, expect, it } from "vitest";
import { describeCall, workingText } from "../src/core/agent/describe";
import { routeTools } from "../src/core/agent/router";
import { toolByName } from "../src/core/agent/tools";
import type { MediaKey } from "../src/core/control/helper";
import { moreSetup, NO_RADIO_OR_MEDIA } from "./agentMoreSetup";

function media(reply: { ok: true } | { ok: false; reason: "blocked" } = { ok: true }) {
  const pressed: MediaKey[] = [];
  const setup = moreSetup({ helper: { ...NO_RADIO_OR_MEDIA, windows: async () => [], move: async () => ({ ok: false, reason: "blocked" }), media: async (key) => (pressed.push(key), reply), power: async () => ({ ok: true }) } });
  return { ...setup, pressed };
}

describe("media_key (undoable)", () => {
  it("is undoable, worded and routed", () => {
    expect(toolByName("media_key")?.risk).toBe("undoable");
    expect(describeCall({ name: "media_key", args: { key: "play_pause" } })).toBe("Press play/pause");
    expect(describeCall({ name: "media_key", args: { key: "next" } })).toBe("Skip to the next track");
    expect(describeCall({ name: "media_key", args: { key: "previous" } })).toBe("Go back a track");
    expect(describeCall({ name: "media_key", args: { key: "mute" } })).toBe("Press mute");
    expect(workingText("media_key")).toBe("Pressing a media key…");
    for (const say of ["pause the music", "next song", "skip this track", "play the previous song", "resume playback"]) expect(routeTools(say), say).toContain("media_key");
  });

  it("presses the one key asked, through the helper", async () => {
    const { run, pressed } = media();
    expect(await run("media_key", { key: "next" })).toEqual({ ok: true, text: "Pressed the next-track key: whatever is playing skips ahead." });
    expect(await run("media_key", { key: "play_pause" })).toEqual({ ok: true, text: "Pressed play/pause: whatever is playing pauses or plays." });
    expect(pressed).toEqual(["next", "play_pause"]);
  });

  it("refuses any other key without pressing anything", async () => {
    const { run, pressed } = media();
    expect((await run("media_key", { key: "volume_up" })).ok).toBe(false);
    expect((await run("media_key", { key: "ctrl+alt+delete" })).ok).toBe(false);
    expect(pressed).toEqual([]);
  });

  it("says so when Windows refuses the key", async () => {
    const { run } = media({ ok: false, reason: "blocked" });
    expect(await run("media_key", { key: "mute" })).toEqual({ ok: false, reason: "Windows refused the key press." });
  });
});
