import { describe, expect, it } from "vitest";
import { modelBytes } from "../src/core/voiceModel";
import { appendSpoken, closed, enter, failed, heard, idleVoice, message, micErrorMessage, opened, press, progress, recognised, settle, typed, voiceHint, type Voice } from "../src/renderer/voiceState";

const BYTES_PER_MB = 1_000_000;

const listeningVoice = (pending = 0, attempt = 1): Voice => ({ kind: "listening", attempt, pending });

describe("opened", () => {
  it("starts listening as the bar opens when the model is ready", () => {
    expect(opened(idleVoice(), "ready")).toEqual({ voice: listeningVoice(0, 1), effect: "start" });
  });

  it("points at the download when the model is missing, without starting it", () => {
    expect(opened(idleVoice(), "missing")).toEqual({ voice: { kind: "needsModel", attempt: 0 }, effect: "none" });
  });

  it("keeps showing a download that carried on while the bar was closed", () => {
    const downloading: Voice = { kind: "downloading", fraction: 0.4, attempt: 0 };
    expect(opened(downloading, "downloading")).toEqual({ voice: downloading, effect: "none" });
  });
});

describe("press", () => {
  it("turns the microphone back on", () => {
    expect(press(idleVoice(), "ready")).toEqual({ voice: listeningVoice(0, 1), effect: "start" });
  });

  it("offers the download first, and downloads on the second press", () => {
    const first = press(idleVoice(), "missing");
    expect(first).toEqual({ voice: { kind: "needsModel", attempt: 0 }, effect: "none" });
    const second = press(first.voice, "missing");
    expect(second).toEqual({ voice: { kind: "downloading", fraction: 0, attempt: 0 }, effect: "download" });
  });

  it("turns the microphone off, keeping what was said so far", () => {
    expect(press(listeningVoice(1), "ready")).toEqual({
      voice: { kind: "recognising", attempt: 1, pending: 1, thenOpen: false },
      effect: "stop",
    });
  });

  it("does nothing while downloading or recognising", () => {
    const downloading: Voice = { kind: "downloading", fraction: 0.4, attempt: 0 };
    expect(press(downloading, "downloading")).toEqual({ voice: downloading, effect: "none" });
    const recognising: Voice = { kind: "recognising", attempt: 2, pending: 1, thenOpen: false };
    expect(press(recognising, "ready")).toEqual({ voice: recognising, effect: "none" });
  });

  it("tries again from a message such as an error", () => {
    expect(press(message(idleVoice(), "No microphone found."), "ready").effect).toBe("start");
  });
});

describe("enter", () => {
  it("opens straight away when the microphone is off", () => {
    expect(enter(idleVoice())).toEqual({ voice: idleVoice(), effect: "open" });
  });

  it("stops listening and opens once the last words are in", () => {
    const { voice, effect } = enter(listeningVoice(0));
    expect(voice).toEqual({ kind: "recognising", attempt: 1, pending: 0, thenOpen: true });
    expect(effect).toBe("stop");
    expect(settle(voice, 1)).toEqual({ voice: { kind: "idle", attempt: 1 }, open: true });
  });

  it("waits for words still being recognised", () => {
    const waiting = enter({ kind: "recognising", attempt: 1, pending: 2, thenOpen: false });
    expect(waiting).toEqual({ voice: { kind: "recognising", attempt: 1, pending: 2, thenOpen: true }, effect: "none" });
    const one = recognised(waiting.voice, 1)!;
    expect(one).toEqual({ voice: { kind: "recognising", attempt: 1, pending: 1, thenOpen: true }, open: false });
    expect(recognised(one.voice, 1)).toEqual({ voice: { kind: "idle", attempt: 1 }, open: true });
  });
});

describe("typed", () => {
  it("turns the microphone off, dropping only the phrase in progress", () => {
    expect(typed(listeningVoice(0))).toEqual({ voice: { kind: "idle", attempt: 1 }, effect: "cancel" });
    expect(typed(listeningVoice(1))).toEqual({
      voice: { kind: "recognising", attempt: 1, pending: 1, thenOpen: false },
      effect: "cancel",
    });
  });

  it("clears a message, and leaves other states alone", () => {
    expect(typed(message(idleVoice(), "No microphone found."))).toEqual({ voice: idleVoice(), effect: "none" });
    const downloading: Voice = { kind: "downloading", fraction: 0.4, attempt: 0 };
    expect(typed(downloading)).toEqual({ voice: downloading, effect: "none" });
  });
});

describe("heard and recognised", () => {
  it("counts phrases being recognised while listening goes on", () => {
    const two = heard(heard(listeningVoice(0), 1)!, 1)!;
    expect(two).toEqual(listeningVoice(2));
    expect(recognised(two, 1)).toEqual({ voice: listeningVoice(1), open: false });
  });

  it("returns to idle when the microphone is off and the last phrase is in", () => {
    const last: Voice = { kind: "recognising", attempt: 1, pending: 1, thenOpen: false };
    expect(recognised(last, 1)).toEqual({ voice: { kind: "idle", attempt: 1 }, open: false });
  });

  it("drops words from an earlier opening of the bar", () => {
    const now = listeningVoice(0, 3);
    expect(heard(now, 2)).toBeNull();
    expect(recognised(now, 2)).toBeNull();
    expect(recognised(idleVoice(), 0)).toBeNull();
  });
});

describe("failed", () => {
  it("still opens what is in the box when Enter was waiting for the words", () => {
    const waiting: Voice = { kind: "recognising", attempt: 1, pending: 2, thenOpen: true };
    expect(failed(waiting, 1, "Couldn't turn that into text.")).toEqual({ voice: { kind: "idle", attempt: 1 }, open: true });
  });

  it("otherwise stops listening and says what went wrong", () => {
    expect(failed(listeningVoice(1), 1, "Couldn't turn that into text.")).toEqual({
      voice: { kind: "message", text: "Couldn't turn that into text.", attempt: 1 },
      open: false,
    });
  });

  it("ignores a failure from an earlier opening of the bar", () => {
    expect(failed(listeningVoice(0, 3), 2, "x")).toBeNull();
  });
});

describe("closed", () => {
  it("stops voice when the bar hides, except a download", () => {
    expect(closed(listeningVoice(2, 4))).toEqual({ kind: "idle", attempt: 4 });
    const downloading: Voice = { kind: "downloading", fraction: 0.4, attempt: 0 };
    expect(closed(downloading)).toBe(downloading);
  });
});

describe("progress", () => {
  it("updates the download fraction, and is ignored otherwise", () => {
    expect(progress({ kind: "downloading", fraction: 0, attempt: 0 }, 0.5)).toEqual({ kind: "downloading", fraction: 0.5, attempt: 0 });
    expect(progress(idleVoice(), 0.5)).toEqual(idleVoice());
  });
});

describe("voiceHint", () => {
  it("says how to switch listening off", () => {
    expect(voiceHint(listeningVoice(0))).toMatch(/^Listening… say "and" between things · type or Ctrl\+M to stop/);
  });

  it("shows the download size and progress", () => {
    // The bar cannot import the Node-side model list, so this keeps its size in step.
    const mb = Math.round(modelBytes() / BYTES_PER_MB);
    expect(voiceHint({ kind: "needsModel", attempt: 0 })).toContain(`one-time ${mb} MB download`);
    expect(voiceHint({ kind: "downloading", fraction: 0.456, attempt: 0 })).toBe("Downloading voice model… 46%");
  });

  it("has nothing to add when idle", () => {
    expect(voiceHint(idleVoice())).toBeNull();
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
