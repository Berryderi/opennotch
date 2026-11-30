export type Platform = "win32" | "linux";

/** Windows, or Linux for everything else (XDG paths, xdg-open). */
export function currentPlatform(): Platform {
  return process.platform === "win32" ? "win32" : "linux";
}
