import { describe, expect, it } from "vitest";
import { modelBytes } from "../src/core/voiceModel";
import { appendSpoken, escape, idleVoice, message, micErrorMessage, press, progress, recognised, voiceHint, type Voice } from "../src/renderer/voiceState";

const NOW = 1_000_000;
const BYTES_PER_MB = 1_000_000;

describe("press", () => {
  it("starts listening when the model is ready", () => {
    const { voice, effect } = press(idleVoice(), "ready", NOW);
    expect(voice).toMatchObject({ kind: "listening", startedAt: NOW });
    expect(effect).toBe("start");
  });

  it("offers the download first, and downloads on the second press", () => {
    const first = press(idleVoice(), "missing", NOW);
    expect(first).toEqual({ voice: { kind: "needsModel", attempt: 0 }, effect: "none" });
    const second = press(first.voice, "missing", NOW);
    expect(second).toEqual({ voice: { kind: "downloading", fraction: 0, attempt: 0 }, effect: "download" });
  });

  it("stops listening on the second press and waits for the text", () => {
    const listening = press(idleVoice(), "ready", NOW).voice;
    const { voice, effect } = press(listening, "ready", NOW + 3000);
    expect(voice).toMatchObject({ kind: "recognising", attempt: listening.attempt });
    expect(effect).toBe("stop");
  });

  it("does nothing while downloading or recognising", () => {
    const downloading: Voice = { kind: "downloading", fraction: 0.4, attempt: 0 };
    expect(press(downloading, "downloading", NOW)).toEqual({ voice: downloading, effect: "none" });
    const recognising: Voice = { kind: "recognising", attempt: 2 };
    expect(press(recognising, "ready", NOW)).toEqual({ voice: recognising, effect: "none" });
  });

  it("tries again from a message such as an error", () => {
    expect(press(message(idleVoice(), "No microphone found."), "ready", NOW).effect).toBe("start");
  });
});

describe("escape", () => {
  it("cancels listening or recognising instead of closing the bar", () => {
    const listening = press(idleVoice(), "ready", NOW).voice;
    expect(escape(listening)).toEqual({ voice: { kind: "idle", attempt: listening.attempt }, cancelled: true });
    expect(escape({ kind: "recognising", attempt: 1 }).cancelled).toBe(true);
  });

  it("leaves other states alone so Esc closes the bar", () => {
    expect(escape(idleVoice()).cancelled).toBe(false);
    expect(escape({ kind: "downloading", fraction: 0.1, attempt: 0 }).cancelled).toBe(false);
  });
});

describe("recognised", () => {
  it("accepts text only for the attempt still on screen", () => {
    const first = press(idleVoice(), "ready", NOW).voice;
    const waiting = press(first, "ready", NOW).voice;
    expect(recognised(waiting, first.attempt)).toEqual({ kind: "idle", attempt: first.attempt });
    // Cancelled and started again: the old attempt's text must not land in the box.
    const again = press(escape(waiting).voice, "ready", NOW).voice;
    expect(recognised(press(again, "ready", NOW).voice, first.attempt)).toBeNull();
  });
});

describe("progress", () => {
  it("updates the download fraction, and is ignored otherwise", () => {
    expect(progress({ kind: "downloading", fraction: 0, attempt: 0 }, 0.5)).toEqual({ kind: "downloading", fraction: 0.5, attempt: 0 });
    expect(progress(idleVoice(), 0.5)).toEqual(idleVoice());
  });
});

describe("voiceHint", () => {
  it("shows elapsed time while listening", () => {
    const listening = press(idleVoice(), "ready", NOW).voice;
    expect(voiceHint(listening, NOW + 4200)).toMatch(/^Listening… 0:04 · /);
  });

  it("shows the download size and progress", () => {
    // The bar cannot import the Node-side model list, so this keeps its size in step.
    const mb = Math.round(modelBytes() / BYTES_PER_MB);
    expect(voiceHint({ kind: "needsModel", attempt: 0 }, NOW)).toContain(`one-time ${mb} MB download`);
    expect(voiceHint({ kind: "downloading", fraction: 0.456, attempt: 0 }, NOW)).toBe("Downloading voice model… 46%");
  });

  it("has nothing to add when idle", () => {
    expect(voiceHint(idleVoice(), NOW)).toBeNull();
  });
});

describe("appendSpoken", () => {
  it("adds speech after typed text with a comma", () => {
    expect(appendSpoken("chrome on school", "spotify and discord")).toBe("chrome on school, spotify and discord");
    expect(appendSpoken("chrome on school,  ", "spotify")).toBe("chrome on school, spotify");
  });

  it("uses the speech alone when the box is empty, and changes nothing for silence", () => {
    expect(appendSpoken("  ", "spotify")).toBe("spotify");
    expect(appendSpoken("steam", "")).toBe("steam");
  });
});

describe("micErrorMessage", () => {
  it("names the privacy setting for the platform", () => {
    expect(micErrorMessage("NotAllowedError", true)).toMatch(/Windows Settings › Privacy/);
    expect(micErrorMessage("NotAllowedError", false)).toMatch(/Settings › Privacy › Microphone/);
    expect(micErrorMessage("NotFoundError", true)).toBe("No microphone found.");
    expect(micErrorMessage("Weird", true)).toMatch(/Couldn't start the microphone/);
  });
});
