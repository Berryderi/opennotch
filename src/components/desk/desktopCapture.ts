// The PocketNotch desktop app (desktop/main.cjs) gives the host page its monitors through the preload script, so the
// page can stream any of them without Chrome's picker and switch when the phone asks. In a plain browser there is no
// such API and the page shares one screen through the picker, as before.

/** One monitor as the app lists it: left to right on the desk. `id` is Electron's capture source id (stays in the page). */
export type AppScreen = { id: string; label: string; width: number; height: number };

/** Whether Jev runs in the app and a Claude key is saved (never the key), plus the last save/remove's outcome. */
export type ClaudeKeyState = { jev: boolean; saved: boolean; result: string | null };

export type DesktopApi = {
  screens(): Promise<AppScreen[]>;
  /** Newer app builds only: the Claude key for Jev's cloud brain goes straight to the app, never to the server. */
  claudeKey?(action: "status" | "save" | "remove", pasted?: string): Promise<ClaudeKeyState>;
};

/** The app's API, or null in a normal browser. */
export function desktopApi(): DesktopApi | null {
  if (typeof window === "undefined") return null;
  const api = (window as unknown as { pocketnotchDesktop?: DesktopApi }).pocketnotchDesktop;
  return api && typeof api.screens === "function" ? api : null;
}

/** A live stream of one monitor (Electron's desktop source; no picker, no click needed). */
export function captureAppScreen(sourceId: string, maxFps: number): Promise<MediaStream> {
  // Electron's desktop-capture constraints (the standard type doesn't know "mandatory").
  const video = { mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: sourceId, maxFrameRate: maxFps } };
  return navigator.mediaDevices.getUserMedia({ audio: false, video } as unknown as MediaStreamConstraints);
}
