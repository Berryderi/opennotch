import type { Command } from "../launch";

/** Dependencies injected for testing; openPath is Electron's shell.openPath contract. */
export interface OpenDeps {
  openPath: (p: string) => Promise<string>;
  run: (cmd: Command) => void;
}

/**
 * GUID pattern: 8-4-4-4-12 hex digits in braces.
 * Matches ::{ GUID } and can be repeated with \ separator.
 */
const GUID_SEGMENT = /^::\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}$/i;

function isVirtualItemPath(itemPath: string): boolean {
  return itemPath.startsWith("::");
}

function isValidVirtualPath(itemPath: string): boolean {
  // A virtual path is one or more GUID segments separated by \.
  // Examples: ::{GUID} or ::{GUID}\::{GUID}
  const segments = itemPath.split("\\");
  return segments.length > 0 && segments.every((seg) => GUID_SEGMENT.test(seg));
}

function isAbsolutePath(itemPath: string): boolean {
  // Windows paths: C:\... or UNC paths: \\server\share\...
  return /^[A-Z]:\\/i.test(itemPath) || /^\\\\/.test(itemPath);
}

/**
 * Opens a desktop item: file, shortcut, folder (via shell.openPath) or virtual item (via explorer.exe).
 * Returns ok:true on success, or ok:false with an error message on failure.
 * Does not log; keeps the function pure given deps.
 */
export async function openDesktopItem(
  itemPath: string,
  deps: OpenDeps,
): Promise<{ ok: true } | { ok: false; error: string }> {
  // Empty path
  if (itemPath === "") {
    return { ok: false, error: "Path is empty" };
  }

  // Virtual item (path starting with ::)
  if (isVirtualItemPath(itemPath)) {
    if (!isValidVirtualPath(itemPath)) {
      return { ok: false, error: "Invalid virtual path: unsupported format or malformed GUID" };
    }
    try {
      deps.run({ file: "explorer.exe", args: [`shell:${itemPath}`] });
      return { ok: true };
    } catch (err) {
      // Synchronous throw from run; spawnDetached reports async errors via callback (caller's concern).
      return { ok: false, error: String(err) };
    }
  }

  // Filesystem path: must be absolute
  if (!isAbsolutePath(itemPath)) {
    return { ok: false, error: "Path is not absolute (relative paths are not supported)" };
  }

  // Call openPath; resolve "" is success, non-empty string is error message.
  try {
    const result = await deps.openPath(itemPath);
    if (result !== "") {
      return { ok: false, error: result };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}
