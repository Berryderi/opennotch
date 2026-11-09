import path from "node:path";
import { describe, expect, it } from "vitest";
import { gazeContentType, gazeFileFor, gazeMediaAllowed, gazeRequestAllowed, type GazeRoots } from "../src/core/gaze/overlayRules";

describe("gazeRequestAllowed", () => {
  it.each(["gaze://app/overlay.html", "gaze://app/wasm/vision_wasm_internal.wasm", "blob:gaze://app/0b7c5f1e-5b7e-4a0e-9d1c-3f2e1a0b9c8d", "data:text/plain;base64,aGk="])(
    "allows %s",
    (url) => expect(gazeRequestAllowed(url)).toBe(true),
  );

  it.each([
    "https://odml.pa.googleapis.com/v1/log",
    "http://127.0.0.1:1234/",
    "file:///C:/x",
    "devtools://devtools/bundled/inspector.html",
    "ws://127.0.0.1:9222/",
    "not a url",
    "",
  ])("refuses %s", (url) => expect(gazeRequestAllowed(url)).toBe(false));
});

describe("gazeFileFor", () => {
  const base = path.resolve("/jl");
  const roots: GazeRoots = {
    page: path.join(base, "dist", "gaze"),
    wasm: path.join(base, "node_modules", "@mediapipe", "tasks-vision", "wasm"),
    model: path.join(base, "appdata", "gaze", "face-landmarker"),
  };
  const MODEL_FILE = "face_landmarker.task";
  const fileFor = (url: string): string | null => gazeFileFor(url, roots, MODEL_FILE);

  it("maps the page's own files into the page root", () => {
    expect(fileFor("gaze://app/overlay.html")).toBe(path.join(roots.page, "overlay.html"));
    expect(fileFor("gaze://app/capture-worklet.js")).toBe(path.join(roots.page, "capture-worklet.js"));
  });

  it("serves the cursor page whatever its role query", () => {
    expect(fileFor("gaze://app/cursor.html?role=tracker")).toBe(path.join(roots.page, "cursor.html"));
    expect(fileFor("gaze://app/cursor.html?role=draw")).toBe(path.join(roots.page, "cursor.html"));
  });

  it("maps wasm/ into MediaPipe's wasm folder", () => {
    expect(fileFor("gaze://app/wasm/vision_wasm_internal.wasm")).toBe(path.join(roots.wasm, "vision_wasm_internal.wasm"));
  });

  it("maps model/ to the face model file only", () => {
    expect(fileFor("gaze://app/model/face_landmarker.task")).toBe(path.join(roots.model, MODEL_FILE));
    expect(fileFor("gaze://app/model/other.task")).toBeNull();
    expect(fileFor("gaze://app/model/")).toBeNull();
    expect(fileFor("gaze://app/model")).toBeNull();
  });

  it("ignores query strings and fragments", () => {
    expect(fileFor("gaze://app/overlay.html?v=2")).toBe(path.join(roots.page, "overlay.html"));
    expect(fileFor("gaze://app/overlay.html?next=../../secret#x")).toBe(path.join(roots.page, "overlay.html"));
    expect(fileFor("gaze://app/wasm/vision_wasm_internal.js#top")).toBe(path.join(roots.wasm, "vision_wasm_internal.js"));
  });

  it.each([
    "gaze://app/../secret.txt",
    "gaze://app/wasm/../../../secret.txt",
    "gaze://app/%2e%2e/secret.txt",
    "gaze://app/wasm/%2E%2E/%2E%2E/secret.txt",
    "gaze://app/..%5csecret.txt",
    "gaze://app/wasm/..\\..\\secret.txt",
    "gaze://app/%2F..%2Fsecret.txt",
    "gaze://app/./overlay.html",
    "gaze://app/.hidden",
  ])("refuses traversal: %s", (url) => expect(fileFor(url)).toBeNull());

  it.each(["gaze://app/C:/Windows/win.ini", "gaze://app/C:%5CWindows%5Cwin.ini", "gaze://app//etc/passwd", "gaze://app/wasm//etc/passwd"])(
    "refuses an absolute path in the URL: %s",
    (url) => expect(fileFor(url)).toBeNull(),
  );

  it.each(["gaze://evil/overlay.html", "gaze://app.evil/overlay.html", "gaze://user@app/overlay.html", "gaze://app:80/overlay.html", "https://app/overlay.html", "file:///C:/x"])(
    "refuses anything but the gaze://app host: %s",
    (url) => expect(fileFor(url)).toBeNull(),
  );

  it.each(["gaze://app/foo/bar.js", "gaze://app/wasm/sub/x.js", "gaze://app/model/sub/face_landmarker.task"])(
    "refuses a nested path (the served folders are flat): %s",
    (url) => expect(fileFor(url)).toBeNull(),
  );

  it("refuses the bare root and empty or unparseable input", () => {
    expect(fileFor("gaze://app/")).toBeNull();
    expect(fileFor("gaze://app")).toBeNull();
    expect(fileFor("gaze://app/wasm/")).toBeNull();
    expect(fileFor("gaze://app/wasm")).toBeNull();
    expect(fileFor("")).toBeNull();
    expect(fileFor("garbage")).toBeNull();
  });
});

describe("gazeMediaAllowed", () => {
  it("allows the overlay the camera, the microphone, or both", () => {
    expect(gazeMediaAllowed(true, "media", ["video"], true)).toBe(true);
    expect(gazeMediaAllowed(true, "media", ["audio"], true)).toBe(true);
    expect(gazeMediaAllowed(true, "media", ["video", "audio"], true)).toBe(true);
  });

  it("aim-test mode: the camera only, never the microphone", () => {
    expect(gazeMediaAllowed(true, "media", ["video"], false)).toBe(true);
    expect(gazeMediaAllowed(true, "media", ["audio"], false)).toBe(false);
    expect(gazeMediaAllowed(true, "media", ["video", "audio"], false)).toBe(false);
  });

  it("refuses any other webContents", () => {
    expect(gazeMediaAllowed(false, "media", ["video"], true)).toBe(false);
    expect(gazeMediaAllowed(false, "media", ["audio"], true)).toBe(false);
  });

  it("refuses every other permission", () => {
    expect(gazeMediaAllowed(true, "geolocation", [], true)).toBe(false);
    expect(gazeMediaAllowed(true, "notifications", [], true)).toBe(false);
    expect(gazeMediaAllowed(true, "display-capture", ["video"], true)).toBe(false);
  });

  it("refuses media with no type or an unknown one", () => {
    expect(gazeMediaAllowed(true, "media", [], true)).toBe(false);
    expect(gazeMediaAllowed(true, "media", ["unknown"], true)).toBe(false);
    expect(gazeMediaAllowed(true, "media", ["video", "unknown"], true)).toBe(false);
  });
});

describe("gazeContentType", () => {
  it.each([
    ["overlay.html", "text/html"],
    ["overlay.js", "text/javascript"],
    ["overlay.css", "text/css"],
    ["vision_wasm_internal.wasm", "application/wasm"],
    ["face_landmarker.task", "application/octet-stream"],
    ["OVERLAY.HTML", "text/html"],
    ["notes.txt", "application/octet-stream"],
    ["noextension", "application/octet-stream"],
  ])("%s → %s", (file, type) => expect(gazeContentType(path.join("x", file))).toBe(type));
});
