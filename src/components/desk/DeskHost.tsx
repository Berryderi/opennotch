"use client";

// /desk/host: the Mac side of Desk. Open it in Chrome ON THE MAC at http://localhost:3000/desk/host (sessions can only
// be created from localhost). It (1) shares the screen as JPEG frames, at most 4 fps with one upload in flight, and
// (2) plays every voice clip from the phone out loud, where VoiceOS (Hands-Free) hears it, then marks it played.
// Chrome's autoplay rule: nothing plays before a click on this page, so the clip loop starts only after the
// "Enable audio / Test" click, and a clip whose play() is refused waits for Retry (it is never marked played).
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { Button, Stage } from "@/components/ui";
import { DESK_CODE_HEADER, DeskError, createSession, devices as getDevices, getLateJev, jevHealth, markPlayed, postReminder, nextSay, postFrame, postJev, postJevText, postReply, postReplyText, postScreens, removeAllDevices, removeDevice, status as getStatus } from "@/lib/desk/client";
import type { DeskClip, DeskDevice, DeskStatus } from "@/lib/desk/client";
import { JEV_WORKING_TEXT, jevFailureText, jevReply, jevStatusText, replyBody, type JevHealth, type ReplyCard } from "@/lib/desk/jev";
import { ClipQueue, NOT_SENT } from "@/lib/desk/clipQueue";
import { followLate } from "@/lib/desk/lateAnswer";
import { clipToWav16k } from "@/lib/desk/jevAudio";
import { clampScreen } from "@/lib/desk/screens";
import { captureDecision, newPhones, nextReminder, rememberedNumber } from "./deskLogic";
import { captureAppScreen, desktopApi, type DesktopApi } from "./desktopCapture";
import { ClaudeKeyRow } from "./ClaudeKeyRow";
import { autoOutput, parseHostParams, parsePredelay, playsAudio, showsScreen } from "./hostParams";
import { dbToAmplitude, noiseWav, parseNoiseDb } from "./noise";
import type { HostRole } from "./hostParams";
import { REPLY_RULES, noiseFloor, replyDecision, rms, soundThreshold } from "./replyRules";
import "./desk-host.css";

const FRAME_WIDTH = 1280;
const FRAME_WIDTH_SMALL = 960;
const JPEG_QUALITY = 0.6;
const JPEG_QUALITY_SMALL = 0.45;
const SHRINK_ABOVE_BYTES = 500 * 1024;
const MAX_FRAME_BYTES = 600 * 1024;
const MAX_FPS = 4;
const MIN_FRAME_GAP_MS = 1000 / MAX_FPS;
const STATUS_EVERY_MS = 1000;
const STALE_GRACE_MS = 2_000; // a clip sent up to 2 s before the loop started still plays
const RETRY_MS = 1000;
const FPS_WINDOW_MS = 3000;
const CLIPS_SHOWN = 6;
const PHONE_URL_KEY = "desk.phoneUrl";
const JEV_HEALTH_EVERY_MS = 3000;
const MAX_CLIP_WAIT_MS = 60_000; // a command that waited longer behind others is not run
/** What the phone is told about a clip that was not run. */
const DROPPED_TEXT = {
  stopped: "Stopped",
  full: "Skipped: too many commands were waiting.",
  late: "Skipped: that waited too long. Say it again.",
} as const;
const STOP_EXPECT = "stop"; // a tapped "stop" answers no particular question, but the route wants one named
const STOP_LATE_TEXT = "Too late to stop: a newer command had started.";
/** The last due reminder posted to the phone (or cleared by a removal), so a reload of this page does not post it again. */
const postedReminder = rememberedNumber("opennotch-posted-reminder", () => localStorage);
// "both" keeps the original subtitle word for word.
const ROLE_SUBTITLE: Record<HostRole, string> = {
  both: "Keep this tab open on the Mac. It shares the screen and plays the phone's voice for VoiceOS.",
  screen: "Screen only: keep this tab open. It shares this screen; the audio host plays the phone's voice.",
  audio: "Audio only: keep this tab open. It plays the phone's voice out loud and sends VoiceOS's answer back.",
};
// jev engine: the PC sends the phone's voice to jev instead of playing it for VoiceOS.
const JEV_SUBTITLE: Record<HostRole, string> = {
  both: "Keep this tab open on the PC. It shares the screen and sends the phone's voice to jev.",
  screen: "Screen only: keep this tab open. It shares this screen; the audio host sends the phone's voice to jev.",
  audio: "Audio only: keep this tab open. It sends the phone's voice to jev and jev's answer back.",
};
const DEVICES_EVERY_MS = 3000;
const REPLY_CHUNK_MS = 100;
const MAX_REPLY_BYTES = 3 * 1024 * 1024;

type ReplyOutcome = "sent" | "silent" | "failed" | "none";
type ReplyView =
  | { state: "idle" | "waiting" | "recording" | "sending" | "silent" }
  | { state: "sent"; at: number }
  | { state: "error"; text: string };
const REPLY_TEXT: Record<ReplyView["state"], string> = {
  idle: "",
  waiting: "Listening for VoiceOS to answer…",
  recording: "Recording VoiceOS reply…",
  sending: "Sending VoiceOS reply…",
  sent: "VoiceOS reply sent to the phone",
  silent: "VoiceOS said nothing within 6 s: no reply sent",
  error: "The reply could not be sent",
};

type Share = "ready" | "off" | "starting" | "on" | "stopped";
type ClipRow = { id: number; type: string; size: number; at: number; playedAt?: number; error?: string; reply?: ReplyOutcome };
type Output = { id: string; label: string };
type SinkAudio = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
type RetryChoice = "retry" | "skip";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const noSubscribe = () => () => {};
const toJpeg = (canvas: HTMLCanvasElement, q: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", q));
const ago = (at: number | null | undefined) => (at ? `${Math.max(0, Math.round((Date.now() - at) / 1000))} s ago` : "never");
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const day = (at: number) => new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

/** The phone address the server knows (GET /api/desk/config, no code needed), or null. Not in @/lib/desk/client. */
async function getConfig(code: string | null): Promise<string | null> {
  try {
    const res = await fetch("/api/desk/config", { headers: code ? { [DESK_CODE_HEADER]: code } : {}, cache: "no-store" });
    if (!res.ok) return null;
    const body = (await res.json()) as { phoneUrl?: unknown };
    return typeof body.phoneUrl === "string" && body.phoneUrl.trim() ? body.phoneUrl.trim() : null;
  } catch {
    return null;
  }
}

/** A short two-tone beep as a WAV blob, to test the chosen output (and unlock playback) without the phone. */
function beepWav(): Blob {
  const rate = 22050;
  const n = Math.floor(rate * 0.6);
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const f = i < n / 2 ? 660 : 880;
    const env = Math.min(1, i / 400, (n - i) / 400);
    v.setInt16(44 + i * 2, Math.sin((2 * Math.PI * f * i) / rate) * 0.4 * env * 32767, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

async function listScreens(app: DesktopApi, code: string) {
  const list = await app.screens();
  if (!list.length) throw new Error("The app found no monitors.");
  await postScreens(code, list.map(({ label, width, height }) => ({ label, width, height })));
  return list;
}

export default function DeskHost() {
  const [code, setCode] = useState<string | null>(null);
  // The code to type on the next phone. It changes after each pairing, while this page keeps its own `code`.
  const [rotated, setRotated] = useState<{ session: string; pairCode: string } | null>(null);
  const shownCode = rotated && rotated.session === code ? rotated.pairCode : code;
  const [codeError, setCodeError] = useState<string | null>(null);
  const [share, setShare] = useState<Share>("off");
  const [shareError, setShareError] = useState<string | null>(null);
  const [fps, setFps] = useState(0);
  const [stat, setStat] = useState<DeskStatus | null>(null);
  const [audioOn, setAudioOn] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<ClipRow | null>(null);
  const [clips, setClips] = useState<ClipRow[]>([]);
  const [outputs, setOutputs] = useState<Output[]>([]);
  const [sinkId, setSinkId] = useState("");
  const [serverPhoneUrl, setServerPhoneUrl] = useState<string | null>(null);
  const [typedPhoneUrl, setTypedPhoneUrl] = useState("");
  const [, tick] = useState(0);
  const [jevOn, setJevOn] = useState(false); // jev engine: the clip loop is running
  const [jevState, setJevState] = useState<JevHealth | null>(null); // jev bridge's /v1/health (null = not asked yet)
  const jevReady = jevState?.ok === true && jevState.speechReady !== false;

  const codeRef = useRef<string | null>(null);
  const sinkRef = useRef("");
  const predelayRef = useRef(0); // ?predelay=, read by the clip loop
  const streamRef = useRef<MediaStream | null>(null);
  const sharingRef = useRef(false);
  // Each stream gets a turn: an older stream's frame loop and 'ended' event then do nothing (switching monitors).
  const genRef = useRef(0);
  // The request itself identifies a switch: even a pause and resume on the same monitor invalidates it.
  const targetRef = useRef<{ index: number } | null>(null);
  const stoppedRef = useRef(false);
  const lastPhoneRef = useRef<number | null>(null);
  const failedAtRef = useRef<number | null>(null); // the last capture that failed or ended by itself, until one works
  const autoStarted = useRef(false);
  const [monitor, setMonitor] = useState<{ index: number; count: number } | null>(null);
  const listenAbort = useRef<AbortController | null>(null);
  const dropCommandsRef = useRef<() => void>(() => {}); // set by the jev loop: a phone was removed
  const retryRef = useRef<((choice: RetryChoice) => void) | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioRef = useRef<SinkAudio | null>(null);
  // Noise bed: a looping, very quiet noise on the clip output, so VoiceOS on BlackHole never hears ~1.1 s of digital
  // silence (its no-signal watchdog stops listening). Started by "Enable audio", follows the output dropdown.
  const noiseRef = useRef<SinkAudio | null>(null);
  const noiseUrlRef = useRef<string | null>(null);
  const [noiseState, setNoiseState] = useState<"idle" | "on" | "error">("idle");
  const noiseOnRef = useRef(false); // read by output changes, which can run from stale render closures
  const userPickedRef = useRef(false); // the person chose an output: never auto-select over it
  const [noiseError, setNoiseError] = useState<string | null>(null);
  const frameTimes = useRef<number[]>([]);
  const started = useRef(false);
  const micRef = useRef<MediaStream | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const [reply, setReply] = useState<ReplyView>({ state: "idle" });
  const [micError, setMicError] = useState<string | null>(null);

  // ?role=screen|audio|both and ?join=<code> (hostParams.ts). Without them the page works exactly as before.
  const searchParams = useSearchParams();
  const host = useMemo(() => parseHostParams(searchParams.toString()), [searchParams]);
  const noiseDb = useMemo(() => parseNoiseDb(searchParams.get("noise")), [searchParams]); // null = ?noise=off
  const predelay = useMemo(() => parsePredelay(searchParams.get("predelay")), [searchParams]);
  useEffect(() => {
    predelayRef.current = predelay;
  }, [predelay]);
  const [waitingClip, setWaitingClip] = useState<number | null>(null);
  const [wrongCode, setWrongCode] = useState(false);

  // ?engine=jev: the PC runs jev-launcher instead of Mac + VoiceOS. Clips go to jev's bridge, not to a speaker.
  const jev = searchParams.get("engine") === "jev";
  const releaseScreen = useCallback((state: "ready" | "stopped") => {
    targetRef.current = null;
    genRef.current++;
    sharingRef.current = false;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    frameTimes.current = [];
    setShare(state);
    setFps(0);
  }, []);

  function stopSharing() {
    stoppedRef.current = true;
    setShareError(null); // it may still say "Trying again"
    releaseScreen("stopped");
  }

  // A capture that ends by itself. In a browser that is Chrome's own "Stop sharing": the owner's choice. The desktop
  // app has no such button, so there it is the PC (locked, waking, a monitor gone): tried again, since whoever holds
  // the phone can't click anything here.
  const captureEnded = useCallback(() => {
    if (!desktopApi()) {
      stoppedRef.current = true;
      releaseScreen("stopped");
      return;
    }
    releaseScreen("ready");
    failedAtRef.current = Date.now();
    setShareError("The screen capture stopped. Trying again while a phone is connected.");
  }, [releaseScreen]);

  const newSession = useCallback(async () => {
    setCodeError(null);
    try {
      const { code: c } = await createSession(jev ? "jev" : undefined);
      if (desktopApi() && showsScreen(host.role)) {
        lastPhoneRef.current = null;
        if (!stoppedRef.current) releaseScreen("ready");
      }
      codeRef.current = c;
      setCode(c);
      setServerPhoneUrl(await getConfig(c));
    } catch (err) {
      setCodeError(message(err));
    }
  }, [jev, host.role, releaseScreen]);

  // One session per page load (the ref keeps React's dev double-mount from making two). A bad ?join= creates nothing.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (host.join) {
      // ?join=<code>: use the session the audio host made instead of creating one (state set in the callback).
      const joined = host.join;
      codeRef.current = joined;
      void getConfig(joined).then((phoneUrl) => {
        setCode(joined);
        setServerPhoneUrl(phoneUrl);
      });
    } else if (!host.joinError) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- same one-time async call as before ?role/?join existed (it was unconditional, which the rule accepted); its state updates land after the session request
      void newSession();
    }
    setTypedPhoneUrl(window.localStorage.getItem(PHONE_URL_KEY) ?? "");
  }, [newSession, host.join, host.joinError]);

  const phoneOnlineRef = useRef(false);
  useEffect(() => {
    phoneOnlineRef.current = stat?.phoneOnline === true;
  }, [stat]);

  // jev engine: "jev ready" comes from the bridge's /v1/health, through the server (the token never gets here).
  useEffect(() => {
    if (!jev) return;
    let stop = false;
    let sending = false;
    let kept: { text: string; at: number }[] = []; // the engine's due reminders, as of the last health answer
    const send = async () => {
      if (sending) return;
      sending = true;
      try {
        let next = nextReminder(kept, postedReminder.get());
        while (!stop && next && phoneOnlineRef.current && codeRef.current) {
          await postReminder(codeRef.current, next.text, next.at);
          postedReminder.set(next.at);
          next = nextReminder(kept, next.at);
        }
      } catch (err) {
        console.warn(JSON.stringify({ event: "desk.reminder_failed", error: message(err) }));
      } finally {
        sending = false;
      }
    };
    const poll = () =>
      jevHealth().then(
        (h) => {
          if (stop) return;
          setJevState(h);
          kept = h.notices ?? [];
          void send();
        },
        () => !stop && setJevState({ ok: false }),
      );
    void poll();
    const timer = setInterval(poll, JEV_HEALTH_EVERY_MS);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [jev]);

  const phoneUrl = (serverPhoneUrl ?? typedPhoneUrl).replace(/\/+$/, "");
  const phoneLink = phoneUrl ? (/\/desk$/.test(phoneUrl) ? phoneUrl : `${phoneUrl}/desk`) : "";

  // ---- audio outputs
  /** Store the outputs, and auto-select BlackHole (the virtual mic VoiceOS listens to) when it is there. */
  const applyOutputs = useCallback((all: MediaDeviceInfo[]) => {
    const outs = all.filter((d) => d.kind === "audiooutput");
    setOutputs(outs.map((d, i) => ({ id: d.deviceId, label: d.label || `Output ${i + 1}` })));
    // Real labels only (unnamed devices before the mic permission never match).
    const pick = autoOutput(outs.map((d) => ({ id: d.deviceId, label: d.label })), sinkRef.current, userPickedRef.current);
    if (pick) {
      sinkRef.current = pick;
      setSinkId(pick);
      const el = noiseRef.current;
      if (el && noiseOnRef.current) void routeTo(el, pick).catch((err: unknown) => setNoiseError(message(err)));
    }
  }, []);
  const loadOutputs = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    applyOutputs(await navigator.mediaDevices.enumerateDevices().catch(() => []));
  }, [applyOutputs]);
  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md?.enumerateDevices) return;
    md.enumerateDevices().then(applyOutputs, () => setOutputs([]));
    md.addEventListener?.("devicechange", loadOutputs);
    return () => md.removeEventListener?.("devicechange", loadOutputs);
  }, [loadOutputs, applyOutputs]);
  // Browser-only fact: false on the server render, so hydration matches, then the real value.
  const canPickOutput = useSyncExternalStore(noSubscribe, () => "setSinkId" in HTMLMediaElement.prototype, () => false);

  /** Chrome only names outputs after a microphone permission: ask once, stop the mic at once. */
  async function revealNames() {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
    } catch {
      // denied: the outputs stay unnamed, which still works
    }
    await loadOutputs();
  }

  // ---- playback: resolves on 'ended' only; rejects when play() is refused or the clip cannot be decoded.
  const play = useCallback(async (blob: Blob) => {
    const audio = audioRef.current;
    if (!audio) throw new Error("No audio element");
    const url = URL.createObjectURL(blob);
    try {
      // Only when the choice changed: the default ("") needs no call, and setSinkId can stall with no output device.
      const current = (audio as SinkAudio & { sinkId?: string }).sinkId ?? "";
      if (audio.setSinkId && current !== sinkRef.current) await audio.setSinkId(sinkRef.current);
      audio.src = url;
      const ended = new Promise<void>((resolve, reject) => {
        audio.onended = () => resolve();
        audio.onerror = () => reject(new Error("The clip could not be played (unsupported audio?)"));
      });
      ended.catch(() => undefined); // if play() itself fails, this promise is never awaited: no unhandled rejection
      await audio.play(); // refused without a click on this page (NotAllowedError)
      await ended;
    } finally {
      audio.onended = null;
      audio.onerror = null;
      URL.revokeObjectURL(url);
    }
  }, []);

  /**
   * Records the Mac mic from now until the reply rules say stop (replyRules.ts), then POSTs it as the reply to `sayId`.
   * Levels are checked on each 100 ms recorder chunk, not on a timer, because timers are throttled in a background tab.
   */
  const recordReply = useCallback(async (code: string, sayId: number): Promise<ReplyOutcome> => {
    const mic = micRef.current;
    const analyser = analyserRef.current;
    if (!mic || !analyser) return "none";
    if (audioCtxRef.current?.state === "suspended") await audioCtxRef.current.resume().catch(() => undefined);
    const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(mic, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    const samples = new Float32Array(analyser.fftSize);
    const startedAt = Date.now();
    let firstSoundAt: number | null = null;
    let lastSoundAt: number | null = null;
    let decision: "send" | "discard" = "discard";
    // Adaptive threshold (replyRules.ts): the noise floor is measured first, starting with one sample right now.
    analyser.getFloatTimeDomainData(samples);
    const floorLevels: number[] = [rms(samples)];
    let threshold: number | null = null;
    setReply({ state: "waiting" });

    await new Promise<void>((resolve) => {
      let stopping = false;
      const stop = (d: "send" | "discard") => {
        if (stopping) return;
        stopping = true;
        decision = d;
        if (rec.state !== "inactive") rec.stop();
        else resolve();
      };
      const safety = setTimeout(() => stop(firstSoundAt === null ? "discard" : "send"), REPLY_RULES.maxMs + RETRY_MS);
      rec.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
        if (stopping) return;
        analyser.getFloatTimeDomainData(samples);
        const now = Date.now();
        const level = rms(samples);
        // First 300 ms: measure the room (fan, hum) instead of listening for sound.
        if (threshold === null && now - startedAt < REPLY_RULES.calibrationMs) {
          floorLevels.push(level);
          return;
        }
        if (threshold === null) threshold = soundThreshold(noiseFloor(floorLevels));
        if (level > threshold) {
          if (firstSoundAt === null) {
            firstSoundAt = now;
            setReply({ state: "recording" });
          }
          lastSoundAt = now;
        }
        const d = replyDecision({ startedAt, now, firstSoundAt, lastSoundAt });
        if (d !== "continue") stop(d);
      };
      rec.onstop = () => {
        clearTimeout(safety);
        resolve();
      };
      rec.onerror = () => stop("discard");
      rec.start(REPLY_CHUNK_MS);
    });

    if (decision === "discard") {
      setReply({ state: "silent" });
      return "silent";
    }
    const blob = new Blob(chunks, { type: (rec.mimeType || mimeType || "audio/webm").split(";")[0] });
    if (blob.size > MAX_REPLY_BYTES) {
      setReply({ state: "error", text: "The reply was too long to send." });
      return "failed";
    }
    setReply({ state: "sending" });
    try {
      await postReply(code, blob, sayId);
      setReply({ state: "sent", at: Date.now() });
      return "sent";
    } catch (err) {
      setReply({ state: "error", text: message(err) });
      return "failed";
    }
  }, []);

  const listen = useCallback(async () => {
    listenAbort.current?.abort();
    const ctrl = new AbortController();
    listenAbort.current = ctrl;
    let after = 0;
    let forCode = codeRef.current;
    // A (re)started loop must not replay clips that arrived before it started (e.g. a second "Enable audio" click
    // would otherwise play every stored clip again and VoiceOS would act on stale commands). Same machine, same clock.
    const startedAt = Date.now() - STALE_GRACE_MS;
    while (!ctrl.signal.aborted) {
      const c = codeRef.current;
      if (!c) {
        await sleep(RETRY_MS);
        continue;
      }
      if (c !== forCode) {
        after = 0; // a new session numbers its clips again
        forCode = c;
      }
      let clip: DeskClip | null = null;
      try {
        clip = await nextSay(c, after, ctrl.signal);
      } catch (err) {
        if (ctrl.signal.aborted) break;
        setAudioError(message(err));
        await sleep(RETRY_MS);
        continue;
      }
      if (!clip) continue; // 204: poll again
      after = clip.id;
      if (clip.at != null && clip.at < startedAt) continue; // sent before this loop started: skip, don't replay
      if (!clip.type.startsWith("audio/")) continue; // a tapped card answer (#29) is for jev; VoiceOS only hears audio
      const row: ClipRow = { id: clip.id, type: clip.type, size: clip.blob.size, at: Date.now() };
      setClips((cs) => [row, ...cs].slice(0, CLIPS_SHOWN));
      let played = false;
      for (;;) {
        try {
          // Pre-delay: time for a helper on the Mac to press the VoiceOS agent hotkey before the clip is heard.
          // (The noise bed keeps this tab audible, so Chrome does not throttle this timer in the background.)
          if (predelayRef.current > 0) {
            setWaitingClip(clip.id);
            await sleep(predelayRef.current);
            setWaitingClip(null);
          }
          await play(clip.blob);
          await markPlayed(c, clip.id); // only after 'ended'
          setAudioError(null);
          setClips((cs) => cs.map((r) => (r.id === row.id ? { ...r, playedAt: Date.now(), error: undefined } : r)));
          played = true;
          break;
        } catch (err) {
          const msg = message(err);
          setAudioError(msg);
          setClips((cs) => cs.map((r) => (r.id === row.id ? { ...r, error: msg } : r)));
          setBlocked(row);
          const choice = await new Promise<RetryChoice>((resolve) => (retryRef.current = resolve));
          retryRef.current = null;
          setBlocked(null);
          if (choice === "skip" || ctrl.signal.aborted) break;
        }
      }
      // Turn-based: record VoiceOS answering, send it to the phone, then take the next clip.
      if (played && !ctrl.signal.aborted && micRef.current) {
        const outcome = await recordReply(c, clip.id);
        setClips((cs) => cs.map((r) => (r.id === row.id ? { ...r, reply: outcome } : r)));
      }
    }
  }, [play, recordReply]);

  /** jev engine: each phone clip -> 16 kHz mono WAV -> jev -> its answer as a text reply -> mark the clip played. */
  const listenJev = useCallback(async () => {
    listenAbort.current?.abort();
    const ctrl = new AbortController();
    listenAbort.current = ctrl;
    type Heard = DeskClip & { code: string; rowId: number; epoch: number };
    let epoch = 0; // goes up when a phone is removed: what was said before that is nobody's any more
    const stopRunning = async () => void (await postJevText("stop", STOP_EXPECT, true));
    const gone = (clip: Heard) => ctrl.signal.aborted || clip.code !== codeRef.current || clip.epoch !== epoch;
    // A tapped card answer (#29) goes in as the word itself; a voice clip is converted and transcribed by jev.
    // Converting a voice clip takes a moment: what returns is the sending, so a stop can be checked in between.
    const ready = async (clip: Heard, early: boolean) => {
      if (clip.text !== undefined) {
        // The Stop button answers no card: it goes in like the page's own stop.
        const { text, expect = clip.stops !== undefined ? STOP_EXPECT : "" } = clip;
        return () => postJevText(text, expect, early);
      }
      const wav = await clipToWav16k(clip.blob);
      return () => postJev(wav, early);
    };
    const send = async (clip: Heard, early: boolean) => (await ready(clip, early))();
    const queue = new ClipQueue<Heard, Awaited<ReturnType<typeof send>>>({
      run: async (clip, stopped) => {
        // First answer right away, so the phone says something while jev works (the result follows with the same x-say-id).
        try {
          await postReplyText(clip.code, JEV_WORKING_TEXT, clip.id, undefined, true);
        } catch (err) {
          console.warn(JSON.stringify({ event: "desk.jev_ack_failed", error: message(err) }));
        }
        const post = await ready(clip, false);
        if (stopped() || clip.epoch !== epoch) return NOT_SENT;
        const first = await post();
        const whole = await followLate(first, {
          interim: async (answer) => {
            try {
              await postReplyText(clip.code, replyBody(jevReply(answer).text).text, clip.id, undefined, true);
            } catch (err) {
              console.warn(JSON.stringify({ event: "desk.jev_interim_failed", error: message(err) }));
            }
          },
          poll: getLateJev,
          wait: sleep,
          stop: stopRunning,
          live: () => !gone(clip),
        });
        return whole ?? first;
      },
      early: (clip) => send(clip, true),
      stops: (answer) => answer.stop === "stopped",
      expired: (clip) => clip.at != null && Date.now() - clip.at > MAX_CLIP_WAIT_MS,
      isBusy: (err) => err instanceof DeskError && err.status === 409,
      id: (clip) => clip.id,
      stopFor: (clip) => clip.stops,
      done: async (clip, outcome) => {
        // A new pairing code, or the page stopped listening: the answer belongs to nobody who is here now.
        if (gone(clip)) return;
        let text: string;
        let card: ReplyCard | undefined;
        let error: string | undefined;
        if (outcome.dropped) {
          text = clip.stops !== undefined && outcome.dropped === "late" ? STOP_LATE_TEXT : DROPPED_TEXT[outcome.dropped];
        } else if (outcome.error !== undefined) {
          error = message(outcome.error);
          setAudioError(error);
          text = jevFailureText(outcome.error instanceof DeskError ? outcome.error.status : undefined, error);
        } else {
          ({ text, card } = jevReply(outcome.answer ?? null));
          setAudioError(null);
        }
        try {
          const body = replyBody(text, card);
          await postReplyText(clip.code, body.text, clip.id, body.card);
          await markPlayed(clip.code, clip.id);
        } catch (err) {
          error ??= message(err);
          setAudioError(error);
        }
        setClips((cs) => cs.map((r) => (r.id === clip.rowId ? { ...r, playedAt: error ? undefined : Date.now(), error } : r)));
      },
    });
    ctrl.signal.addEventListener("abort", () => queue.clear());
    // A phone was removed. Which clip was whose is not worked out: what runs and what waits is ended for every phone.
    dropCommandsRef.current = () => {
      epoch++;
      queue.clear();
      stopRunning().catch((err) => console.warn(JSON.stringify({ event: "desk.jev_stop_failed", error: message(err) })));
    };
    let after = 0;
    let forCode = codeRef.current;
    const startedAt = Date.now() - STALE_GRACE_MS; // same rule as listen(): never replay clips from before the loop
    while (!ctrl.signal.aborted) {
      const c = codeRef.current;
      if (!c) {
        await sleep(RETRY_MS);
        continue;
      }
      if (c !== forCode) {
        after = 0;
        forCode = c;
        queue.clear();
      }
      let clip: DeskClip | null = null;
      try {
        clip = await nextSay(c, after, ctrl.signal);
      } catch (err) {
        if (ctrl.signal.aborted) break;
        setAudioError(message(err));
        await sleep(RETRY_MS);
        continue;
      }
      if (!clip) continue;
      after = clip.id;
      if (clip.at != null && clip.at < startedAt) continue;
      const row: ClipRow = { id: clip.id, type: clip.type, size: clip.blob.size, at: Date.now() };
      setClips((cs) => [row, ...cs].slice(0, CLIPS_SHOWN));
      await queue.add({ ...clip, code: c, rowId: row.id, epoch });
    }
  }, []);

  function startJev() {
    if (jevOn) return;
    setJevOn(true);
    void listenJev();
  }

  useEffect(
    () => () => {
      listenAbort.current?.abort();
      retryRef.current?.("skip");
      micRef.current?.getTracks().forEach((t) => t.stop());
      noiseRef.current?.pause();
      if (noiseUrlRef.current) URL.revokeObjectURL(noiseUrlRef.current);
      void audioCtxRef.current?.close().catch(() => undefined);
      targetRef.current = null;
      genRef.current++;
      sharingRef.current = false;
      streamRef.current?.getTracks().forEach((t) => t.stop());
    },
    [],
  );

  /**
   * The required click: plays the test beep (unlocking playback for this page), asks for the Mac microphone (to send
   * VoiceOS's spoken answer back to the phone), then starts the clip loop. Without the mic, clips still play.
   */
  /** Route an audio element to the chosen output; only when it changed (setSinkId can stall with no device). */
  async function routeTo(el: SinkAudio, id: string) {
    const current = (el as SinkAudio & { sinkId?: string }).sinkId ?? "";
    if (el.setSinkId && current !== id) await el.setSinkId(id);
  }

  async function startNoise() {
    const el = noiseRef.current;
    if (noiseDb === null || !el || !playsAudio(host.role)) return;
    try {
      if (!noiseUrlRef.current) {
        const wav = noiseWav(dbToAmplitude(noiseDb));
        noiseUrlRef.current = URL.createObjectURL(new Blob([wav.buffer as ArrayBuffer], { type: "audio/wav" }));
      }
      if (el.src !== noiseUrlRef.current) el.src = noiseUrlRef.current;
      el.loop = true;
      await routeTo(el, sinkRef.current); // the SAME output as the clips
      await el.play();
      noiseOnRef.current = true;
      setNoiseState("on");
      setNoiseError(null);
    } catch (err) {
      setNoiseState("error");
      setNoiseError(message(err));
    }
  }

  /** The person picked an output in Details: from now on it is theirs (no more auto-select). */
  function chooseOutput(id: string) {
    userPickedRef.current = true;
    setSinkId(id);
    sinkRef.current = id;
    const el = noiseRef.current;
    if (el && noiseOnRef.current) void routeTo(el, id).catch((err: unknown) => setNoiseError(message(err)));
  }

  async function enableAudio() {
    // Created inside the click so it starts running (an AudioContext made later may start suspended).
    if (!audioCtxRef.current) audioCtxRef.current = new AudioContext();
    try {
      await play(beepWav());
      setAudioError(null);
    } catch (err) {
      setAudioError(`Sound is blocked: ${message(err)}. Click again.`);
      return;
    }
    if (!micRef.current) {
      try {
        // No echo cancellation or noise suppression: the point is to hear the Mac's own speakers (VoiceOS talking).
        const mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
        const ctx = audioCtxRef.current;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        ctx.createMediaStreamSource(mic).connect(analyser);
        micRef.current = mic;
        analyserRef.current = analyser;
        setMicError(null);
      } catch (err) {
        setMicError(`No microphone, so VoiceOS's answer is not sent to the phone (${message(err)}). Clips still play.`);
      }
    }
    await loadOutputs(); // with the mic allowed, outputs have names: BlackHole is auto-selected before the noise starts
    void startNoise();
    if (!audioOn) {
      setAudioOn(true);
      void listen();
    }
  }

  /**
   * The one Start click: asks to share the screen AND unlocks sound in the same gesture. getDisplayMedia is called
   * first and synchronously (it needs the click); the audio unlock then uses the page's activation from that click.
   * role=screen only shares; role=audio only turns sound on.
   */
  function startAll() {
    if (showsScreen(host.role) && share !== "on" && share !== "starting") startSharing();
    if (audioRole && !audioOn) void enableAudio();
    if (jevRole) startJev();
  }

  // Desktop app: start by itself (screen + jev) once the session exists; there is no picker to click through.
  useEffect(() => {
    if (!code || autoStarted.current || !desktopApi()) return;
    autoStarted.current = true;
    startAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per session; startAll reads the latest state itself
  }, [code]);

  function testSpeech() {
    if (!("speechSynthesis" in window)) return setAudioError("This browser cannot speak.");
    window.speechSynthesis.speak(new SpeechSynthesisUtterance("Open the calculator"));
  }

  // ---- screen frames: at most MAX_FPS, one upload in flight, drawn only once the video has a size.
  const frameLoop = useCallback(async (video: HTMLVideoElement, track: MediaStreamTrack, gen: number) => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      setShareError("Canvas is not available in this browser.");
      return;
    }
    const encode = async (width: number, quality: number) => {
      const scale = Math.min(1, width / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      return toJpeg(canvas, quality);
    };
    while (sharingRef.current && genRef.current === gen && track.readyState === "live") {
      const t0 = Date.now();
      const c = codeRef.current;
      try {
        if (!c || video.videoWidth === 0) {
          await sleep(100);
          continue;
        }
        let jpeg = await encode(FRAME_WIDTH, JPEG_QUALITY);
        if (jpeg && jpeg.size > SHRINK_ABOVE_BYTES) jpeg = await encode(FRAME_WIDTH_SMALL, JPEG_QUALITY_SMALL); // busy screen: downscale
        if (!jpeg || jpeg.size > MAX_FRAME_BYTES) throw new Error("A frame is too large to send");
        if (genRef.current !== gen) break;
        await postFrame(c, jpeg); // the next frame waits for this upload
        if (genRef.current !== gen) break;
        const now = Date.now();
        frameTimes.current = [...frameTimes.current.filter((t) => now - t < FPS_WINDOW_MS), now];
        const ft = frameTimes.current; // frames per second between the first and last upload in the window
        setFps(ft.length > 1 ? Math.round(((ft.length - 1) / ((ft[ft.length - 1] - ft[0]) / 1000)) * 10) / 10 : 0);
        if (failedAtRef.current === null) setShareError(null); // a failed monitor switch stays on screen while the old one still streams
      } catch (err) {
        if (!sharingRef.current || genRef.current !== gen || track.readyState !== "live") break;
        setShareError(message(err));
        await sleep(RETRY_MS);
        continue;
      }
      const wait = MIN_FRAME_GAP_MS - (Date.now() - t0);
      if (wait > 0) await sleep(wait);
    }
    // The track can end without an 'ended' event (stopped from code): show it as stopped either way.
    if (track.readyState !== "live" && sharingRef.current && genRef.current === gen) captureEnded();
  }, [captureEnded]);

  // A new stream (from the picker or the app): preview it and send its frames.
  const showStream = useCallback(
    async (stream: MediaStream) => {
      const gen = ++genRef.current;
      const video = videoRef.current;
      const [track] = stream.getVideoTracks();
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = stream;
      const ended = () => {
        if (genRef.current === gen) captureEnded();
      };
      if (!video || !track || track.readyState !== "live") return ended();
      track.addEventListener("ended", ended);
      video.srcObject = stream;
      await video.play().catch(() => undefined);
      if (genRef.current !== gen) return;
      if (track.readyState !== "live") return ended();
      sharingRef.current = true;
      setShare("on");
      void frameLoop(video, track, gen);
    },
    [frameLoop, captureEnded],
  );

  const shareAppScreen = useCallback(
    async (app: DesktopApi, code: string, index: number) => {
      const target = { index };
      targetRef.current = target;
      try {
        const list = await listScreens(app, code);
        if (targetRef.current !== target) return;
        const selected = clampScreen(index, list.length);
        const stream = await captureAppScreen(list[selected].id, MAX_FPS);
        if (targetRef.current !== target) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        target.index = selected;
        setMonitor({ index: selected, count: list.length });
        setShareError(null);
        failedAtRef.current = null;
        await showStream(stream);
      } catch (err) {
        if (targetRef.current !== target) return;
        targetRef.current = null;
        failedAtRef.current = Date.now(); // a later status poll tries again; the error stays until one works
        setShareError(message(err));
      }
    },
    [showStream],
  );

  function startSharing() {
    setShareError(null);
    const app = desktopApi();
    if (app) {
      stoppedRef.current = false;
      failedAtRef.current = null;
      setShare("ready");
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setShareError("This browser cannot share the screen. Use Chrome on the Mac.");
      return;
    }
    setShare("starting");
    // Called straight from the click (no await before it), so Chrome keeps the user gesture.
    navigator.mediaDevices.getDisplayMedia({ video: { frameRate: MAX_FPS }, audio: false }).then(
      (stream) => showStream(stream),
      (err: unknown) => {
        setShare("off");
        setShareError(err instanceof Error && err.name === "NotAllowedError" ? "Screen sharing was not allowed." : message(err));
      },
    );
  }

  // The phone needs the monitor buttons before it can ask for its first frame.
  useEffect(() => {
    const app = desktopApi();
    if (!app || !code || !showsScreen(host.role)) return;
    let active = true;
    void listScreens(app, code).catch((err) => {
      if (active) setShareError(message(err));
    });
    return () => { active = false; };
  }, [code, host.role]);

  // Status dots + server fps, and a re-render for the "x s ago" labels. A 401 means the code has no session.
  useEffect(() => {
    if (!code) return;
    const app = showsScreen(host.role) ? desktopApi() : null;
    let active = true;
    let poll = 0;
    let applied = 0;
    const timer = setInterval(() => {
      const id = ++poll;
      getStatus(code).then(
        (s) => {
          if (!active || codeRef.current !== code || id < applied) return;
          applied = id;
          if (app) {
            const now = Date.now();
            const elapsed = lastPhoneRef.current === null ? null : now - lastPhoneRef.current;
            const sinceFailure = failedAtRef.current === null ? null : now - failedAtRef.current;
            const decision = captureDecision(s.phoneOnline, elapsed, stoppedRef.current, sinceFailure);
            if (decision === "stream") {
              lastPhoneRef.current = now;
              const index = s.screen ?? 0;
              if (index !== targetRef.current?.index) void shareAppScreen(app, code, index);
            } else if (decision === "pause" && (targetRef.current || streamRef.current)) {
              releaseScreen("ready");
            }
          }
          setStat(s);
          setRotated(s.pairCode ? { session: code, pairCode: s.pairCode } : null);
          setWrongCode(false);
        },
        (err: unknown) => {
          if (!active || codeRef.current !== code || id < applied) return;
          applied = id;
          setStat(null);
          setWrongCode(err instanceof DeskError && err.status === 401);
        },
      );
      tick((n) => n + 1);
    }, STATUS_EVERY_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [code, host.role, releaseScreen, shareAppScreen]);

  function savePhoneUrl(value: string) {
    setTypedPhoneUrl(value);
    window.localStorage.setItem(PHONE_URL_KEY, value);
  }

  const status = stat?.hostOnline ? "live" : code ? "connecting" : "error";
  const screenRole = showsScreen(host.role);
  const audioRole = playsAudio(host.role) && !jev; // jev engine: no clip playback and no mic recording
  const jevRole = playsAudio(host.role) && jev;
  // "Started" from the moment the share is requested, so the preview <video> exists when the stream arrives.
  const isStarted = (screenRole && share !== "off") || (audioRole && audioOn) || (jevRole && jevOn);
  const startLabel = screenRole && (audioRole || jevRole) ? "Start" : screenRole ? "Start sharing" : jevRole ? "Start jev" : "Start sound";
  const startHint =
    jevRole
      ? screenRole
        ? "One click: Chrome asks which screen to share (pick Entire screen), and the phone's voice goes to jev on this PC."
        : "The phone's voice goes to jev on this PC."
      : screenRole && audioRole
      ? "One click: Chrome asks which screen to share (pick Entire screen), and sound turns on for the phone's voice."
      : screenRole
        ? "Chrome asks which screen to share: pick Entire screen."
        : "Turns on sound, so the phone's voice plays here for VoiceOS.";
  const outputLabel = sinkId ? (outputs.find((o) => o.id === sinkId)?.label ?? "the chosen output") : "the system output";
  const lastClip = clips[0];

  return (
    <Stage title={jev ? "OpenNotch on your PC" : "OpenNotch on your Mac"} subtitle={jev ? JEV_SUBTITLE[host.role] : ROLE_SUBTITLE[host.role]} status={status}>
      <div className="desk-host desk-host--v2" data-started={isStarted}>
        <section className="desk-hero" aria-label="Set up">
          {!isStarted ? (
            <div className="desk-hero__start">
              <Button className="desk-start" data-start onClick={startAll} disabled={!code}>
                {startLabel}
              </Button>
              <p className="desk-hero__hint">{startHint}</p>
              <p className="desk-muted">{code ? "Your phone code appears right after." : "Getting a code…"}</p>
            </div>
          ) : (
            <div className="desk-hero__paired" data-sharing={share}>
              <div className="desk-hero__code">
                <p className="desk-label">Code to pair a phone</p>
                <p className="desk-code" aria-live="polite">{shownCode ? shownCode.split("").join(" ") : "· · · · · ·"}</p>
                <p className="desk-label">On the phone, open</p>
                {phoneLink ? <p className="desk-link">{phoneLink}</p> : <p className="desk-muted">Set the phone address in Details below.</p>}
              </div>
              {screenRole ? (
                <video ref={videoRef} className="desk-preview" muted playsInline aria-label="Preview of the shared screen: what the phone sees" data-on={share === "on"} />
              ) : null}
            </div>
          )}

          {codeError ? <p className="desk-error" role="alert">{codeError}</p> : null}
          {host.joinError ? <p className="desk-error" role="alert">Can&apos;t join: {host.joinError}. Use ?join= with the 6-digit code from the audio host.</p> : null}
          {wrongCode ? (
            <p className="desk-error" role="alert">Wrong code: there is no session {code}. Check the code on the audio host and reload with the right ?join=.</p>
          ) : null}
          {shareError ? <p className="desk-error" role="alert">{shareError}</p> : null}
          {audioError ? <p className="desk-error" role="alert">{audioError}</p> : null}
          {micError ? <p className="desk-warn" role="alert">{micError}</p> : null}
        </section>

        {isStarted ? (
          <ul className="desk-status" aria-label="Status">
            {screenRole ? (
              <li data-on={share === "on"}>
                <span className="desk-dot" aria-hidden="true" />
                <span className="desk-share__state" data-state={share}>
                  {share === "on" ? `Screen: shared${monitor && monitor.count > 1 ? ` · monitor ${monitor.index + 1} of ${monitor.count}` : ""} · ${Math.round(fps)} fps` : share === "ready" ? "Screen: ready, shared when a phone connects" : share === "starting" ? "Screen: pick the screen to share" : share === "stopped" ? "Screen: sharing stopped" : "Screen: not shared"}
                </span>
                {share === "stopped" || share === "off" ? (
                  <Button variant="secondary" onClick={startSharing}>{share === "stopped" ? "Share again" : "Start sharing the screen"}</Button>
                ) : null}
              </li>
            ) : null}
            {audioRole ? (
              <li data-on={audioOn}>
                <span className="desk-dot" aria-hidden="true" />
                <span>{audioOn ? `Sound: on · plays through ${outputLabel}` : "Sound: off"}</span>
                {!audioOn ? <Button variant="secondary" onClick={() => void enableAudio()}>Enable audio / Test</Button> : null}
              </li>
            ) : null}
            {jev ? (
              <li data-on={jevReady}>
                <span className="desk-dot" aria-hidden="true" />
                <span data-jev={jevState === null ? "unknown" : jevReady ? "connected" : "off"}>{jevStatusText(jevState)}</span>
              </li>
            ) : null}
            {jev ? <DesktopKeyRow /> : null}
            <li data-on={!!stat?.phoneOnline}>
              <span className="desk-dot" aria-hidden="true" />
              <span>{stat?.phoneOnline ? "Phone: connected" : "Phone: waiting for the code"}</span>
            </li>
            {jevRole && lastClip ? (
              <li className="desk-status__activity" role="status">
                {`Clip ${lastClip.id}: ${lastClip.playedAt ? "Done on your PC" : lastClip.error ? "jev failed" : "jev is working…"}`}
              </li>
            ) : null}
            {audioRole && (waitingClip !== null || reply.state !== "idle" || lastClip) ? (
              <li className="desk-status__activity" role="status">
                {waitingClip !== null
                  ? `Clip ${waitingClip}: waiting ${predelay} ms for the VoiceOS hotkey…`
                  : reply.state !== "idle"
                    ? `${REPLY_TEXT[reply.state]}${reply.state === "error" ? `: ${reply.text}` : ""}`
                    : lastClip
                      ? `Clip ${lastClip.id}: ${lastClip.playedAt ? "Played on Mac" : lastClip.error ? "not played" : "playing…"}`
                      : ""}
              </li>
            ) : null}
          </ul>
        ) : null}

        {blocked ? (
          <div className="desk-row" role="alert">
            <Button onClick={() => retryRef.current?.("retry")}>Retry clip {blocked.id}</Button>
            <Button variant="ghost" onClick={() => retryRef.current?.("skip")}>Skip</Button>
          </div>
        ) : null}

        <PairedPhones
          onRemoved={() => {
            dropCommandsRef.current();
            postedReminder.set(Date.now()); // what came due before now is not for a phone paired later
          }}
        />

        <details className="desk-details">
          <summary>Details</summary>
          <div className="desk-details__body">
            <div className="desk-details__group">
              <p className="desk-label">Code</p>
              {host.join ? (
                <p className="desk-muted">Joined from the link (?join=), so this page does not make its own code.</p>
              ) : host.joinError ? null : (
                <Button variant="secondary" onClick={() => void newSession()}>New code</Button>
              )}
              {serverPhoneUrl ? (
                <p className="desk-muted">Phone address from the server&apos;s OpenNotch config.</p>
              ) : (
                <label className="desk-field">
                  <span className="desk-label">Phone address (remembered here)</span>
                  <input value={typedPhoneUrl} onChange={(e) => savePhoneUrl(e.target.value.trim())} placeholder="https://<pc-name>.<tailnet>.ts.net:8443" spellCheck={false} inputMode="url" />
                </label>
              )}
              {screenRole && (share === "on" || share === "ready") ? <Button variant="ghost" onClick={stopSharing}>Stop sharing</Button> : null}
            </div>

            <div className="desk-details__group">
              <p className="desk-label">Connection</p>
              <ul className="desk-dots">
                <li data-on={!!stat?.hostOnline}><span className="desk-dot" aria-hidden="true" />{jev ? "PC" : "Mac"} (this page) {stat?.hostOnline ? "online" : "offline"}</li>
                <li data-on={!!stat?.phoneOnline}><span className="desk-dot" aria-hidden="true" />Phone {stat?.phoneOnline ? "online" : "not connected"}</li>
              </ul>
              <p className="desk-muted">Server fps {stat ? stat.fps : "—"} · last frame {ago(stat?.lastFrameAt)} · last clip {ago(stat?.lastSayAt)}</p>
            </div>

            {/* role=screen: no clip playback and no reply recording (they only start from Start / Enable audio). */}
            {audioRole ? (
              <div className="desk-details__group">
                <label className="desk-field">
                  <span className="desk-label">Play through (BlackHole is picked automatically when it is there)</span>
                  <select value={sinkId} onChange={(e) => chooseOutput(e.target.value)} disabled={!canPickOutput}>
                    <option value="">System default output</option>
                    {outputs.filter((o) => o.id && o.id !== "default").map((o) => (
                      <option key={o.id} value={o.id}>{o.label}</option>
                    ))}
                  </select>
                </label>
                {!canPickOutput ? <p className="desk-muted">This browser plays through the system output only.</p> : null}
                {outputs.length && outputs.every((o) => o.label.startsWith("Output ")) ? (
                  <Button variant="ghost" onClick={() => void revealNames()}>Show device names</Button>
                ) : null}
                <div className="desk-row">
                  <Button variant="secondary" onClick={() => void enableAudio()}>Enable audio / Test</Button>
                  <Button variant="ghost" onClick={testSpeech}>Say “open the calculator”</Button>
                </div>
                <p className="desk-muted">The test beep uses the output above; the spoken test uses the system output.</p>
                <p className="desk-muted" data-noise={noiseState} role="status">
                  {noiseDb === null
                    ? "Noise bed: off (?noise=off)"
                    : noiseState === "on"
                      ? `Noise bed: on, ${noiseDb} dB`
                      : noiseState === "error"
                        ? `Noise bed: failed (${noiseError ?? "unknown"}). Click Enable audio again.`
                        : `Noise bed: starts with Start (${noiseDb} dB)`}
                </p>
                <p className="desk-muted" data-predelay={waitingClip !== null ? "waiting" : "idle"} role="status">
                  {waitingClip !== null
                    ? `Clip ${waitingClip}: waiting ${predelay} ms for the VoiceOS hotkey…`
                    : predelay > 0
                      ? `Pre-delay before each clip: ${predelay} ms (?predelay=)`
                      : "Pre-delay: off (?predelay=0)"}
                </p>
                {reply.state !== "idle" ? (
                  <p className="desk-reply" data-state={reply.state} role="status">
                    {REPLY_TEXT[reply.state]}
                    {reply.state === "error" ? `: ${reply.text}` : ""}
                  </p>
                ) : null}
                <ul className="desk-clips" aria-label="Last clips">
                  {clips.length ? clips.map((c) => (
                    <li key={`${c.id}-${c.at}`} data-state={c.playedAt ? "played" : c.error ? "error" : "playing"}>
                      <span>Clip {c.id}</span>
                      <span className="desk-muted">{(c.size / 1024).toFixed(0)} KB · {c.type.split(";")[0]}</span>
                      <span className="desk-clips__state">
                        {c.playedAt ? "Played on Mac" : c.error ? "Not played" : "Playing…"}
                        {c.reply === "sent" ? " · reply sent" : c.reply === "silent" ? " · no reply" : c.reply === "failed" ? " · reply failed" : ""}
                      </span>
                    </li>
                  )) : <li className="desk-muted">No clips yet.</li>}
                </ul>
              </div>
            ) : null}
          </div>
        </details>
        <audio ref={audioRef} hidden />
        <audio ref={noiseRef} loop hidden />
      </div>
    </Stage>
  );
}

/** The Claude key row, only inside the desktop app (a normal browser has no way to reach Jev's key store). */
function DesktopKeyRow() {
  const api = desktopApi();
  const claudeKey = api?.claudeKey;
  if (!api || !claudeKey) return null;
  return <ClaudeKeyRow api={{ claudeKey: claudeKey.bind(api) }} />;
}

/**
 * "Paired phones": every phone that paired once and reconnects without a code.
 * Remove / Remove all take effect at once. Only the PC itself can see this list (the server refuses anyone else).
 */
function PairedPhones({ onRemoved }: { onRemoved: () => void }) {
  const [list, setList] = useState<{ devices: DeskDevice[]; persistent: boolean; unsaved?: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<DeskDevice[]>([]); // paired in the last few minutes
  const refresh = useCallback(async () => {
    try {
      const next = await getDevices();
      setList(next);
      setFresh(newPhones(next.devices, Date.now()));
      setError(null);
    } catch (err) {
      setList(null);
      setError(err instanceof DeskError && err.status === 403 ? null : message(err)); // 403: not the PC itself, hide it
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a poll: its state updates land after each request
    void refresh();
    const timer = setInterval(() => void refresh(), DEVICES_EVERY_MS);
    return () => clearInterval(timer);
  }, [refresh]);
  const remove = async (run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (err) {
      setError(message(err));
    } finally {
      onRemoved(); // also when saving failed: the phone is removed for now all the same
    }
    await refresh();
  };
  if (!list && !error) return null;
  const phones = list?.devices ?? [];
  return (
    <section className="desk-details__group desk-phones" aria-label="Paired phones">
      <p className="desk-label">Paired phones</p>
      {list
        ? fresh.map((d) => (
            <p key={d.id} className="desk-warn" role="alert">
              New phone paired: {d.name}. Remove it if that wasn&apos;t you.
            </p>
          ))
        : null}
      {phones.length ? (
        <ul className="desk-dots desk-phones__list">
          {phones.map((d) => (
            <li key={d.id} data-on={d.online}>
              <span className="desk-dot" aria-hidden="true" />
              <span className="desk-phones__name">
                {d.name}
                <span className="desk-muted">
                  {" "}· paired {day(d.pairedAt)} · {d.online ? "online" : `last seen ${ago(d.lastSeenAt)}`}
                </span>
              </span>
              <Button variant="ghost" onClick={() => void remove(() => removeDevice(d.id))} aria-label={`Remove ${d.name}`}>
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="desk-muted">No phones yet. Enter the code on a phone once: it then reconnects by itself.</p>
      )}
      {phones.length ? (
        <div className="desk-row">
          <Button variant="secondary" onClick={() => void remove(removeAllDevices)}>Remove all</Button>
        </div>
      ) : null}
      {list?.unsaved ? (
        <p className="desk-error" role="alert">
          A removal isn&apos;t saved yet (devices.json can&apos;t be written): restarting OpenNotch now could bring that phone back.
        </p>
      ) : null}
      {list && !list.persistent ? <p className="desk-muted">Pairings are kept in memory only (no DESK_DATA_DIR): a server restart forgets them.</p> : null}
      {error ? <p className="desk-error" role="alert">Paired phones: {error}</p> : null}
    </section>
  );
}
