import path from "node:path";

/** The overlay page's own scheme; served by `protocol.handle` on the gaze session only. */
export const GAZE_SCHEME = "gaze";
/** The one host the scheme serves; the overlay loads `gaze://app/overlay.html`. */
export const GAZE_HOST = "app";

/** Schemes the overlay may load: its own files and in-memory URLs. Nothing else, so MediaPipe's metrics POST is cancelled. */
const ALLOWED_SCHEMES = new Set([`${GAZE_SCHEME}:`, "blob:", "data:"]);
const APP_PREFIX = `${GAZE_SCHEME}://${GAZE_HOST}/`;
const WASM_DIR = "wasm";
const MODEL_DIR = "model";
/**
 * Every file the scheme serves has a plain name (overlay.js, vision_wasm_internal.wasm, ...). Anything
 * else — "..", a leading dot, "%" escapes, "\", ":" (a drive letter), an empty segment — is refused
 * outright rather than decoded and checked.
 */
const SAFE_SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".task": "application/octet-stream",
};
const DEFAULT_CONTENT_TYPE = "application/octet-stream";

/** Folders the scheme serves from: the built page, MediaPipe's wasm, and the downloaded face model. */
export interface GazeRoots {
  page: string;
  wasm: string;
  model: string;
}

/** The overlay session's request filter: its own scheme, `blob:` and `data:` only. */
export function gazeRequestAllowed(url: string): boolean {
  try {
    return ALLOWED_SCHEMES.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

function inside(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * `gaze://app/<file>` → page root, `gaze://app/wasm/<file>` → wasm root,
 * `gaze://app/model/<modelFile>` → model root; anything else → null (served as 404). All three
 * folders are flat, so any deeper path is refused.
 * Works on the raw text: URL parsing would fold "a/../b" into "b" and hide a traversal attempt
 * instead of refusing it. Chromium hands the handler canonical URLs, so real requests are unaffected.
 */
export function gazeFileFor(url: string, roots: GazeRoots, modelFile: string): string | null {
  if (!url.startsWith(APP_PREFIX)) return null;
  const segments = url.slice(APP_PREFIX.length).split(/[?#]/, 1)[0].split("/");
  if (!segments.every((s) => SAFE_SEGMENT.test(s))) return null;

  let root: string;
  let name: string;
  if (segments.length === 1 && segments[0] !== WASM_DIR && segments[0] !== MODEL_DIR) {
    [root, name] = [roots.page, segments[0]];
  } else if (segments.length === 2 && segments[0] === WASM_DIR) {
    [root, name] = [roots.wasm, segments[1]];
  } else if (segments.length === 2 && segments[0] === MODEL_DIR && segments[1] === modelFile) {
    [root, name] = [roots.model, segments[1]];
  } else {
    return null;
  }
  const file = path.join(root, name);
  // Unreachable with SAFE_SEGMENT; kept so a later loosening of the pattern cannot open an escape.
  return inside(root, file) ? file : null;
}

/**
 * Camera and/or microphone for the overlay's own webContents; every other request is denied.
 * `audio` false (the aim test, which listens for Space instead of "open"): the camera only.
 */
export function gazeMediaAllowed(isOverlay: boolean, permission: string, mediaTypes: readonly string[], audio: boolean): boolean {
  return isOverlay && permission === "media" && mediaTypes.length > 0 && mediaTypes.every((t) => t === "video" || (audio && t === "audio"));
}

/**
 * Voice control's overlay pages share this scheme but have their own session (partition "control"), which serves
 * the built page folder and nothing else: no wasm, no model, no subfolders. `gaze://app/<file>` -> `<pageRoot>/<file>`.
 */
export function controlFileFor(url: string, pageRoot: string): string | null {
  if (!url.startsWith(APP_PREFIX)) return null;
  const name = url.slice(APP_PREFIX.length).split(/[?#]/, 1)[0];
  // SAFE_SEGMENT has no "/", so a nested path is refused too.
  if (!SAFE_SEGMENT.test(name)) return null;
  const file = path.join(pageRoot, name);
  return inside(pageRoot, file) ? file : null;
}

/**
 * The microphone for the audio page's own webContents; every other request is denied, the camera included
 * (voice control has no use for one, and head mode's camera belongs to the cursor session).
 */
export function controlMediaAllowed(isAudioPage: boolean, permission: string, mediaTypes: readonly string[]): boolean {
  return isAudioPage && permission === "media" && mediaTypes.length > 0 && mediaTypes.every((t) => t === "audio");
}

export function gazeContentType(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? DEFAULT_CONTENT_TYPE;
}
