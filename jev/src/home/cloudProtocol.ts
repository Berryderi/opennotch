/**
 * The home window's cloud brain section (brief cloud-brain, 2026-11-25): messages between the page and main, their
 * parsers, and the words the page shows. The key travels page → main once, on Save; main never sends it back, and
 * the state below has no field that could carry it.
 *
 * Pure and dependency-free, like homeProtocol.ts, so the page bundle imports it and tests run without Electron.
 */

export type CloudNotice = "saved" | "removed" | "invalid" | "unavailable" | "failed";

/** main → page, on every change. */
export interface CloudState {
  brain: "local" | "claude";
  hasKey: boolean;
  /** Whether this PC can encrypt a key (Electron safeStorage). */
  canStore: boolean;
  model: string;
  spentUsd: number;
  dailyUsd: number;
  /** The answer to the last Save or Remove, shown once. */
  notice: CloudNotice | null;
}

export interface CloudMainToPage {
  "home:cloud-state": CloudState;
}

export interface CloudPageToMain {
  "home:cloud-set": { enabled: boolean };
  "home:cloud-key-save": { key: string };
  "home:cloud-key-remove": Record<string, never>;
}

/** `window.jevCloud` in the page (src/home/preload.ts). */
export interface CloudBridge {
  setCloud(payload: { enabled: boolean }): void;
  saveKey(payload: { key: string }): void;
  removeKey(): void;
  onCloudState(callback: (state: CloudState) => void): void;
}

/** What is sent to Anthropic while Claude is on: shown beside the switch. */
export const CLOUD_LEAVES_TEXT =
  "When it is on, these go to Anthropic for each request the agent handles: what you said, the titles of your open windows, whatever the agent reads on screen or in files for that request, and a picture of the screen or the active window when the agent looks at it. Basic commands and everything else stay on this PC.";

/** Far longer than any key: anything longer is not one. Its shape is checked in main (cloudKey.ts). */
const MAX_KEY_CHARS = 1000;
const MAX_TEXT_CHARS = 200;
const NOTICES: readonly string[] = ["saved", "removed", "invalid", "unavailable", "failed"];

const record = (raw: unknown): Record<string, unknown> | null =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
const hasOnly = (obj: Record<string, unknown>, keys: readonly string[]): boolean =>
  Object.keys(obj).length === keys.length && keys.every((k) => k in obj);
const dollars = (v: unknown): v is number => typeof v === "number" && !Number.isNaN(v) && v >= 0;

export const CLOUD_PAGE_PARSERS = {
  "home:cloud-set": (raw: unknown) => {
    const obj = record(raw);
    return obj && hasOnly(obj, ["enabled"]) && typeof obj.enabled === "boolean" ? { enabled: obj.enabled } : null;
  },
  "home:cloud-key-save": (raw: unknown) => {
    const obj = record(raw);
    return obj && hasOnly(obj, ["key"]) && typeof obj.key === "string" && obj.key.length <= MAX_KEY_CHARS ? { key: obj.key } : null;
  },
  "home:cloud-key-remove": (raw: unknown) => {
    const obj = record(raw);
    return obj && Object.keys(obj).length === 0 ? {} : null;
  },
} as const satisfies { [K in keyof CloudPageToMain]: (raw: unknown) => CloudPageToMain[K] | null };

/** A well-formed CloudState, rebuilt field by field (anything extra dropped); null when anything is off. */
export function parseCloudState(raw: unknown): CloudState | null {
  const o = record(raw);
  if (!o) return null;
  if (o.brain !== "local" && o.brain !== "claude") return null;
  if (typeof o.hasKey !== "boolean" || typeof o.canStore !== "boolean") return null;
  if (typeof o.model !== "string" || o.model.length > MAX_TEXT_CHARS) return null;
  if (!dollars(o.spentUsd) || !dollars(o.dailyUsd)) return null;
  if (o.notice !== null && (typeof o.notice !== "string" || !NOTICES.includes(o.notice))) return null;
  return { brain: o.brain, hasKey: o.hasKey, canStore: o.canStore, model: o.model, spentUsd: o.spentUsd, dailyUsd: o.dailyUsd, notice: o.notice as CloudNotice | null };
}

export interface CloudView {
  /** Claude really answers: chosen and a key saved. */
  active: boolean;
  switchOn: boolean;
  switchEnabled: boolean;
  switchNote: string;
  saveEnabled: boolean;
  removeEnabled: boolean;
  status: string;
  spend: string;
}

const NOTICE_TEXT: Record<CloudNotice, string> = {
  saved: "Key saved.",
  removed: "Key removed.",
  invalid: "That doesn't look like a Claude API key (it starts with sk-ant-).",
  unavailable: "This PC can't store a key safely, so it was not saved.",
  failed: "The key couldn't be saved.",
};

const money = (usd: number): string => `$${usd.toFixed(2)}`;

export function cloudView(s: CloudState): CloudView {
  const active = s.brain === "claude" && s.hasKey;
  const saved = s.hasKey ? "A key is saved." : "No key saved.";
  const base = s.canStore ? saved : "This PC can't store a key safely (Windows encryption is not available), so Claude can't be used.";
  const status = s.notice ? `${NOTICE_TEXT[s.notice]} ${base}` : base;
  const used = Number.isFinite(s.spentUsd) && s.spentUsd < Number.MAX_VALUE ? `${money(s.spentUsd)} of ${money(s.dailyUsd)}` : "the limit is used up";
  return {
    active,
    switchOn: s.brain === "claude",
    switchEnabled: s.hasKey || s.brain === "claude",
    switchNote: active ? `On: Claude (${s.model}) picks the agent's steps.` : s.brain === "claude" ? "Save a key first: until then the local AI answers." : "Off: the local AI picks the agent's steps.",
    saveEnabled: s.canStore,
    removeEnabled: s.hasKey,
    status,
    spend: `Used today: ${used}. Past the limit, the local AI answers for the rest of the day (voiceAgentCloudDailyUsd in the settings file).`,
  };
}
