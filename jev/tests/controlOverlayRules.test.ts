import path from "node:path";
import { describe, expect, it } from "vitest";
import { controlFileFor, controlMediaAllowed } from "../src/core/gaze/overlayRules";

describe("controlFileFor", () => {
  const root = path.resolve("/jl/dist/gaze");

  it("maps the page's own files into the page folder, whatever the query", () => {
    expect(controlFileFor("gaze://app/voice.html?role=audio", root)).toBe(path.join(root, "voice.html"));
    expect(controlFileFor("gaze://app/voice.html?role=draw", root)).toBe(path.join(root, "voice.html"));
    expect(controlFileFor("gaze://app/voice.js", root)).toBe(path.join(root, "voice.js"));
    expect(controlFileFor("gaze://app/voice.css#top", root)).toBe(path.join(root, "voice.css"));
    expect(controlFileFor("gaze://app/capture-worklet.js", root)).toBe(path.join(root, "capture-worklet.js"));
  });

  it.each([
    "gaze://app/wasm/vision_wasm_internal.wasm",
    "gaze://app/model/face_landmarker.task",
    "gaze://app/sub/voice.js",
    "gaze://app/../secret.txt",
    "gaze://app/..%2Fsecret.txt",
    "gaze://app/%2e%2e",
    "gaze://app/..\\secret.txt",
    "gaze://app/C:/Windows/win.ini",
    "gaze://app/.hidden",
    "gaze://app/",
    "gaze://app",
    "gaze://evil/voice.js",
    "https://example.com/voice.js",
    "file:///C:/Windows/win.ini",
    "gaze:app/voice.js",
    "",
  ])("refuses %s", (url) => {
    expect(controlFileFor(url, root)).toBeNull();
  });
});

describe("controlMediaAllowed", () => {
  it("lets the audio page have the microphone", () => {
    expect(controlMediaAllowed(true, "media", ["audio"])).toBe(true);
  });

  it("never gives it a camera, alone or with the microphone", () => {
    expect(controlMediaAllowed(true, "media", ["video"])).toBe(false);
    expect(controlMediaAllowed(true, "media", ["audio", "video"])).toBe(false);
  });

  it("denies a page that is not the audio page", () => {
    expect(controlMediaAllowed(false, "media", ["audio"])).toBe(false);
  });

  it("denies every other permission and an unknown kind of media", () => {
    expect(controlMediaAllowed(true, "geolocation", ["audio"])).toBe(false);
    expect(controlMediaAllowed(true, "notifications", [])).toBe(false);
    expect(controlMediaAllowed(true, "media", [])).toBe(false);
    expect(controlMediaAllowed(true, "media", ["unknown"])).toBe(false);
  });
});
