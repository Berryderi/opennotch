export type EntryKind = "app" | "game" | "chrome" | "website" | "folder" | "page";

/** A profile a page was found in, and the page's URL there. */
export interface PageSource {
  profileDir: string;
  url: string;
}

export type LaunchSpec =
  | { type: "appsFolder"; appId: string }
  | { type: "desktopFile"; path: string }
  | { type: "uri"; uri: string }
  | { type: "chrome"; profileDir: string }
  | { type: "website"; url: string; defaultProfile?: string }
  | { type: "folder"; path: string }
  /** Sources are ordered best-used first. `saved`: bookmarked; without it the page is known from history only. */
  | { type: "page"; sources: PageSource[]; saved?: true };

/** One thing the launcher can open. `label` is what the judge matches and the chip shows. */
export interface Entry {
  id: string;
  kind: EntryKind;
  label: string;
  /** What the entry is, when its label alone does not say (pages: their site). */
  description?: string;
  launch: LaunchSpec;
}

export interface ChromeProfile {
  dir: string;
  label: string;
  /** Lower-case folder name, display name and nicknames, for matching references in config. */
  aliases?: string[];
}

export interface Catalog {
  entries: Entry[];
  profiles: ChromeProfile[];
  personalProfiles: string[];
  aliases: Record<string, string[]>;
}

/** An entry plus the Chrome profile to open it in (websites only). */
export interface Target {
  entry: Entry;
  profileDir?: string;
}

/** One selectable reading of an item: usually one target, several for a preset. */
export interface Option {
  label: string;
  targets: Target[];
}

export type Status = "green" | "amber" | "none";
export type Source = "memory" | "local" | "fuzzy";

export interface Resolution {
  item: string;
  /** options[0] is the pick; empty when status is "none". */
  options: Option[];
  source: Source;
  confidence: number;
  status: Status;
  /** Learned words that narrowed this item to their sites. */
  learned?: LearnedUse[];
}

/** A learned word used in a request, and the sites it stands for. */
export interface LearnedUse {
  word: string;
  sites: string[];
}

/** What crosses IPC: ids only, so main re-validates everything against its own catalog. */
export interface WireTarget {
  entryId: string;
  profileDir?: string;
}

export interface LaunchRequest {
  targets: WireTarget[];
  corrections: { item: string; targets: WireTarget[] }[];
}

export interface LaunchOutcome {
  label: string;
  ok: boolean;
  error?: string;
}

export interface ResolveReply {
  id: number;
  resolutions: Resolution[];
  /** The matching model was not ready, so spelling-only matching was used. */
  offline: boolean;
}

/** Whether the offline speech model is on this device. */
export type VoiceStatus = "missing" | "downloading" | "ready";

export interface JevBridge {
  resolve(id: number, text: string): Promise<ResolveReply>;
  launch(request: LaunchRequest): Promise<LaunchOutcome[]>;
  /** Forgets the remembered phrase and the given learned words. */
  forget(item: string, learnedWords?: string[]): Promise<void>;
  hide(): void;
  onShown(callback: () => void): void;
  onHidden(callback: () => void): void;
  voiceStatus(): Promise<VoiceStatus>;
  /** Resolves when the model is downloaded and verified. */
  voiceDownload(): Promise<void>;
  onVoiceProgress(callback: (fraction: number) => void): void;
  /** Listening started: load the model while the user speaks. */
  voiceWarm(): void;
  /** 16 kHz mono samples → cleaned-up text. */
  transcribe(samples: Float32Array): Promise<string>;
}

/** Reserved answers (no match, no profile); no catalog entry may use these labels. */
export const NONE = "none";
export const NOT_SPECIFIED = "not specified";
export const RESERVED_LABELS: readonly string[] = [NONE, NOT_SPECIFIED];
/** Starts every page label, so a page title can never collide with an app, site or folder. */
export const PAGE_PREFIX = "Page: ";
