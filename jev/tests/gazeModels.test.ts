import path from "node:path";
import { describe, expect, it } from "vitest";
import { FACE_MODEL, faceModelDir, KWS_MODEL, kwsModelDir } from "../src/core/gaze/models";
import { modelBytes } from "../src/core/voiceModel";

describe("FACE_MODEL", () => {
  it("is a single file pinned by url, size and hash", () => {
    expect(FACE_MODEL.files).toHaveLength(1);
    expect(FACE_MODEL.files[0]!.url).toMatch(/^https:\/\/storage\.googleapis\.com\/.+\?generation=\d+$/);
    expect(FACE_MODEL.files[0]!.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(modelBytes(FACE_MODEL)).toBe(FACE_MODEL.files[0]!.bytes);
  });

  it("lives in its own folder under the app's gaze data", () => {
    expect(faceModelDir("data")).toBe(path.join("data", "gaze", FACE_MODEL.id));
  });
});

describe("KWS_MODEL", () => {
  it("pins four files to one Hugging Face revision", () => {
    expect(KWS_MODEL.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(KWS_MODEL.files).toHaveLength(4);
    for (const f of KWS_MODEL.files) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(modelBytes(KWS_MODEL)).toBe(KWS_MODEL.files.reduce((sum, f) => sum + f.bytes, 0));
  });

  it("lives in its own folder under the app's gaze data", () => {
    expect(kwsModelDir("data")).toBe(path.join("data", "gaze", KWS_MODEL.id));
  });
});
