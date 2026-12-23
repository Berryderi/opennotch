"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { DeskError, PAIRED, chooseScreen, fetchSpeech, forgetThisPc, nextFrame, nextReply, pair, postSay, postSayText, postStop, status as getStatus } from "@/lib/desk/client";
import { swipeTo } from "@/lib/desk/screens";
import type { DeskStatus } from "@/lib/desk/client";
import { choicesQuestion, replacesSpeech } from "@/lib/desk/jev";
import { answered, type Asked, clipFate, stopShown, CODE_LEN, cleanCode, fmtTimer, fpsFrom, goesQuiet, endReminder, isNewReminder, isOurReply, REMINDER_SHOWN_MS, rememberedNumber, reminderSaid, showReply, type Shown, level as levelOf, linkState, macHeard, MAX_CLIP_MS, MIC_KEY, micAllowed, micKeeper, nextBackoff, pickMime, refusedNotice, silentWav, startOrRelease, tapOutcome, type TapOutcome } from "./deskLogic";
import "./desk.css";

const STATUS_MS = 1500;
/** When the last due reminder shown here came due, so a reload does not show it again. */
const lastReminder = rememberedNumber("opennotch-last-reminder", () => localStorage);
/** Speech that never reports its end does not hold the reminder line for ever. */
const SPEECH_WAIT_MS = 30_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 401: the code is wrong, or this phone's pairing was removed (or expired) on the PC. */
const isAuth = (e: unknown) => e instanceof DeskError && e.status === 401;
/** The notice for the pair screen after a 401 (DeskError.reason says removed / expired / unknown). */
const noticeFor = (e: unknown) => refusedNotice(e instanceof DeskError ? e.reason : undefined);
const MIC_CONSTRAINTS: MediaStreamConstraints = { audio: { echoCancellation: true, noiseSuppression: true } };

/* The "Mic on/off" switch, remembered on this phone (localStorage). Other tabs hear a change through the "storage"
   event. The memo is only used where storage throws (then the switch works for this tab alone). */
const micListeners = new Set<() => void>();
let micMemo: string | null | undefined;
const onMicStorage = (e: StorageEvent) => {
  if (e.key !== MIC_KEY && e.key !== null) return; // null: storage was cleared
  micMemo = undefined;
  micListeners.forEach((fn) => fn());
};
const readMicSetting = () => {
  if (micMemo !== undefined) return micMemo;
  try {
    return localStorage.getItem(MIC_KEY);
  } catch {
    return null;
  }
};
const subscribeMicSetting = (fn: () => void) => {
  if (micListeners.size === 0) window.addEventListener("storage", onMicStorage);
  micListeners.add(fn);
  return () => {
    micListeners.delete(fn);
    if (micListeners.size === 0) window.removeEventListener("storage", onMicStorage);
  };
};
function saveMicSetting(on: boolean) {
  const value = on ? "on" : "off";
  try {
    localStorage.setItem(MIC_KEY, value);
    micMemo = undefined; // storage is the one truth, shared with the other tabs
  } catch {
    micMemo = value; // no storage: this tab alone remembers it, for this visit
  }
  micListeners.forEach((fn) => fn());
}

function MicIcon() {
  return (
    <svg viewBox="0 0 24 24" width="44" height="44" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="2.5" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3.5" />
    </svg>
  );
}

/* ---------------- Pair ---------------- */
function PairScreen({ onPaired, notice }: { onPaired: (pcName: string) => void; notice: string }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(notice);
  const inFlight = useRef(false); // the 6th digit and Enter can both submit before `busy` re-renders: pair only once

  async function tryCode(code: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      // The server sets this phone's pairing cookie (HttpOnly: this page never sees it). One time only.
      const paired = await pair(code);
      onPaired(paired.pcName);
    } catch (e) {
      setError(
        isAuth(e)
          ? "That code didn't work. Check the number on your computer."
          : e instanceof DeskError && e.status === 429
            ? "Too many wrong codes. Wait a minute, then try again."
            : e instanceof DeskError && e.status === 409
              ? "Your PC already has 10 phones. Remove one on the PC first."
              : e instanceof DeskError && e.status === 500
                ? e.message // the PC couldn't save the pairing
                : "Can't reach your computer. Is it online?",
      );
      setValue("");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  function change(v: string) {
    const c = cleanCode(v);
    setValue(c);
    if (c) setError("");
    if (c.length === CODE_LEN && !busy) void tryCode(c);
  }

  return (
    <main className="desk-pair">
      <div className="desk-pair__brand">
        <span className="desk-logo" aria-hidden="true">
          <MicIcon />
        </span>
        <h1 className="desk-pair__title">OpenNotch</h1>
        <p className="desk-pair__tag">Your computer, in your pocket.</p>
      </div>
      <form
        className="desk-pair__form"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.length === CODE_LEN) void tryCode(value);
        }}
      >
        <label htmlFor="desk-code" className="desk-pair__label">
          Enter the code from your PC
        </label>
        <div className="desk-code" data-busy={busy || undefined}>
          <input
            id="desk-code"
            className="desk-code__input"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]*"
            maxLength={CODE_LEN + 2}
            autoFocus
            value={value}
            onChange={(e) => change(e.target.value)}
            readOnly={busy} /* not disabled: disabling drops focus, and the next digits typed would go nowhere */
            aria-describedby="desk-pair-help"
          />
          {Array.from({ length: CODE_LEN }, (_, i) => (
            <span key={i} className="desk-code__slot" data-filled={i < value.length || undefined} data-active={i === value.length || undefined} aria-hidden="true">
              {value[i] ?? ""}
            </span>
          ))}
        </div>
        <p id="desk-pair-help" className={error ? "desk-pair__error" : "desk-pair__help"} role={error ? "alert" : undefined}>
          {error || (busy ? "Connecting…" : "Open OpenNotch on your PC to see the 6-digit code.")}
        </p>
      </form>
    </main>
  );
}

/** A monitor the phone just picked is shown this long before the status must agree (the PC switches in about a second). */
const PICK_HOLD_MS = 4_000;

/* ---------------- Talk ---------------- */
/** Inside the "Enable mic" tap: play a silent buffer through the AudioContext and a silent WAV through the reply
 *  element. iOS then lets that element play VoiceOS's answers later without another tap. */
function unlockAudio(ctx: AudioContext, audioRef: React.RefObject<HTMLAudioElement | null>) {
  try {
    const src = ctx.createBufferSource();
    src.buffer = ctx.createBuffer(1, 1, 22050);
    src.connect(ctx.destination);
    src.start();
    void ctx.resume();
  } catch {
    /* the element unlock below is the one replies need */
  }
  // iOS Safari ignores speechSynthesis.speak() until one utterance has started inside a tap: start a silent one here,
  // so jev's spoken text replies (sent later from the reply loop) are heard.
  try {
    if ("speechSynthesis" in window) {
      const u = new SpeechSynthesisUtterance(" ");
      u.volume = 0;
      window.speechSynthesis.speak(u);
    }
  } catch {
    /* text replies still show as captions */
  }
  const audio = (audioRef.current ??= new Audio());
  audio.setAttribute("playsinline", "");
  const url = URL.createObjectURL(new Blob([silentWav() as BlobPart], { type: "audio/wav" }));
  audio.src = url;
  audio.play().catch(() => {}).finally(() => URL.revokeObjectURL(url));
}

/** Speaks a text reply (jev). Only on a visible tab: a hidden tab would speak over whatever the person is doing. */
function speak(text: string, replace: boolean): Promise<void> {
  if (typeof window === "undefined" || !("speechSynthesis" in window) || document.visibilityState !== "visible") return Promise.resolve();
  return new Promise((done) => {
    try {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.onend = () => done();
      utterance.onerror = (e) => {
        console.warn(JSON.stringify({ event: "desk.speech_failed", error: e.error }));
        done();
      };
      if (replace) window.speechSynthesis.cancel(); // a newer clip's answer replaces one still being spoken; the same clip's queues
      window.speechSynthesis.speak(utterance);
      setTimeout(done, SPEECH_WAIT_MS);
    } catch (error) {
      console.warn(JSON.stringify({ event: "desk.speech_failed", error: error instanceof Error ? error.message : String(error) }));
      done();
    }
  });
}

/** Plays one answer and resolves when it ends, fails or is paused (the user started talking). */
function playReply(audio: HTMLAudioElement, blob: Blob): Promise<void> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const done = () => {
      audio.removeEventListener("ended", done);
      audio.removeEventListener("error", done);
      audio.removeEventListener("pause", done);
      URL.revokeObjectURL(url);
      resolve();
    };
    audio.addEventListener("ended", done);
    audio.addEventListener("error", done);
    audio.addEventListener("pause", done);
    audio.src = url;
    audio.play().catch(done);
  });
}
type Phase = "idle" | "arming" | "recording" | "sending";

function useTalk(statusRef: React.RefObject<DeskStatus | null>, onAuthFail: (e: unknown) => void, micOn: boolean) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [lvl, setLvl] = useState(0);
  const [error, setError] = useState("");
  const [sent, setSent] = useState<{ prevSayAt: number | null } | null>(null);
  const [micReady, setMicReady] = useState(false);
  // The mic stream: opened on each press, closed MIC_WARM_MS after the recording, at once when the page is left (#28).
  const keeperRef = useRef<ReturnType<typeof micKeeper<MediaStream>> | null>(null);
  const mic = useCallback(() => (keeperRef.current ??= micKeeper(() => navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS))), []);
  const ctxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sourceRef = useRef<{ node: MediaStreamAudioSourceNode; stream: MediaStream } | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null); // the one element VoiceOS answers play through (unlocked in the tap)
  const sentIds = useRef<Set<number>>(new Set());
  const [asked, setAsked] = useState<Asked>(null);
  const [stoppedFor, setStoppedFor] = useState<number | null>(null); // the Stop button was pressed for this clip
  const wantStop = useRef(false);
  const discard = useRef(false); // the page was left mid-recording: drop the clip, send nothing
  const stopPending = useRef(false); // a recorder started and its onstop has not run yet (it may already be stopping)
  const startAt = useRef(0);
  const raf = useRef(0);

  /** Mic off now: stops a recording in progress (its clip is dropped) and every mic track. The pairing is untouched. */
  const quiet = useCallback(() => {
    wantStop.current = true;
    const rec = recRef.current;
    // Also after the button was let go: the recorder is then inactive but its onstop (which sends) is still queued.
    if (stopPending.current) discard.current = true;
    if (rec && rec.state === "recording") rec.stop();
    mic().off();
  }, [mic]);

  useEffect(
    () => () => {
      cancelAnimationFrame(raf.current);
      mic().off();
      void ctxRef.current?.close();
    },
    [mic],
  );

  // The switch: off means no mic at all, and an open one closes now.
  useEffect(() => {
    mic().setEnabled(micOn);
    if (!micOn) quiet();
  }, [micOn, mic, quiet]);

  // Leaving the page (other app, screen off, tab closed) turns the mic off. Coming back needs no re-pair.
  useEffect(() => {
    const onLeave = (e: Event) => {
      if (goesQuiet(e.type, document.visibilityState)) quiet();
    };
    document.addEventListener("visibilitychange", onLeave);
    window.addEventListener("pagehide", onLeave);
    return () => {
      document.removeEventListener("visibilitychange", onLeave);
      window.removeEventListener("pagehide", onLeave);
    };
  }, [quiet]);

  /** Sends a voice clip, or a tapped card answer: resolves to the tap's outcome (sent / stale card / try again). */
  const send = useCallback(
    async (clip: Blob | { word: string; replyId: number }): Promise<TapOutcome> => {
      setPhase("sending");
      const prevSayAt = statusRef.current?.lastSayAt ?? null;
      try {
        const { id } = clip instanceof Blob ? await postSay(PAIRED, clip) : await postSayText(PAIRED, clip.word, clip.replyId);
        sentIds.current.add(id);
        setAsked({ id, open: true });
        setSent({ prevSayAt });
        setPhase("idle");
        return tapOutcome(null);
      } catch (e) {
        if (isAuth(e)) {
          onAuthFail(e);
          return "stale";
        }
        const outcome = tapOutcome(e instanceof DeskError ? e.status : 0);
        setError(outcome === "stale" ? "That question has changed. Say your answer instead." : "Couldn't send that. Try again.");
        setPhase("idle");
        return outcome;
      }
    },
    [statusRef, onAuthFail],
  );

  const stop = useCallback(() => {
    wantStop.current = true;
    if (recRef.current && recRef.current.state === "recording") recRef.current.stop();
  }, []);

  /** One explicit tap asks for the mic permission (so the first hold-to-talk is never eaten by iOS's prompt) and unlocks
   *  playback. The stream it opens closes after the warm period: the mic itself only runs while the button is held. */
  const enableMic = useCallback(async () => {
    setError("");
    if (!mic().enabled) return;
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("The mic needs the https:// link from your computer.");
      return;
    }
    setPhase("arming");
    try {
      if (!(await mic().get())) return; // switched off or page left meanwhile
      ctxRef.current ??= new AudioContext(); // created inside the tap: iOS only allows audio contexts from a gesture
      unlockAudio(ctxRef.current, audioRef);
      setMicReady(true);
      mic().done();
    } catch {
      setError("Allow the microphone to talk to your computer.");
    } finally {
      setPhase("idle");
    }
  }, [mic]);

  const start = useCallback(async () => {
    if (phase !== "idle" || !micReady || !mic().enabled) return;
    audioRef.current?.pause(); // talking over VoiceOS cuts its answer short
    setError("");
    wantStop.current = false;
    discard.current = false;
    try {
      ctxRef.current ??= new AudioContext();
      void ctxRef.current.resume(); // still inside the press: iOS only resumes audio from a gesture
    } catch {
      /* the meter is a nicety */
    }
    // The mic opens on the press (instant if still warm from the last clip). The timer only starts once it is
    // recording, so the person waits for it instead of losing the first word.
    setPhase("arming");
    let stream: MediaStream | null;
    try {
      stream = await mic().get();
    } catch {
      setError("Allow the microphone to talk to your computer.");
      setPhase("idle");
      return;
    }
    if (!stream || wantStop.current) {
      // Let go (or left the page / switched the mic off) before the mic was ready.
      mic().done();
      if (stream) setError("Hold the button while you talk.");
      setPhase("idle");
      return;
    }
    try {
      const ctx = ctxRef.current!;
      if (!analyserRef.current) {
        analyserRef.current = ctx.createAnalyser();
        analyserRef.current.fftSize = 256;
      }
      if (sourceRef.current?.stream !== stream) {
        sourceRef.current?.node.disconnect();
        const node = ctx.createMediaStreamSource(stream);
        node.connect(analyserRef.current);
        sourceRef.current = { node, stream };
      }
    } catch {
      analyserRef.current = null; // the meter is a nicety: record without it
    }
    const mime = pickMime((t) => MediaRecorder.isTypeSupported(t));
    const chunks: Blob[] = [];
    const onstop = (rec: MediaRecorder) => () => {
      stopPending.current = false;
      cancelAnimationFrame(raf.current);
      setLvl(0);
      mic().done(); // the mic closes MIC_WARM_MS from now unless the next press comes first
      const fate = clipFate({ discarded: discard.current, hidden: document.visibilityState === "hidden", micOn: mic().enabled, ms: performance.now() - startAt.current });
      discard.current = false;
      if (fate !== "send") {
        if (fate === "short") setError("Hold the button while you talk.");
        setPhase("idle");
        return;
      }
      // onstop fires after the final dataavailable; the recorder's own mimeType is what the bytes really are.
      void send(new Blob(chunks, { type: rec.mimeType || mime || "audio/mp4" }));
    };
    // A recorder that can't be made or started would leave a warm stream open with no onstop to close it: close it now.
    const started = startOrRelease(mic(), () => {
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = onstop(rec);
      recRef.current = rec;
      rec.start();
      stopPending.current = true;
    });
    if (!started) {
      recRef.current = null;
      setError("Couldn't start the mic. Try again.");
      setPhase("idle");
      return;
    }
    startAt.current = performance.now();
    setElapsed(0);
    setSent(null);
    setPhase("recording");
    const buf = new Uint8Array(analyserRef.current?.fftSize ?? 0);
    const tick = () => {
      const ms = performance.now() - startAt.current;
      setElapsed(ms);
      if (analyserRef.current) {
        analyserRef.current.getByteTimeDomainData(buf);
        setLvl(levelOf(buf));
      }
      if (ms >= MAX_CLIP_MS) return stop();
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  }, [phase, micReady, mic, send, stop]);

  /** A tap on a card's Yes / No / choice: cuts the answer being spoken short, like talking over it does. */
  const answer = useCallback(
    async (word: string, replyId: number): Promise<TapOutcome> => {
      if (phase !== "idle") return "retry";
      audioRef.current?.pause();
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      setError("");
      return send({ word, replyId });
    },
    [phase, send],
  );

  /** The Stop button: what saying "stop" does, without recording. */
  const stopCommand = useCallback(
    async (stops: number) => {
      setStoppedFor(stops);
      audioRef.current?.pause();
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      setError("");
      try {
        const { id } = await postStop(PAIRED, stops);
        sentIds.current.add(id); // so that its reply is shown
      } catch (e) {
        if (isAuth(e)) return onAuthFail(e);
        setStoppedFor(null);
        setError("Couldn't send that. Try again.");
      }
    },
    [onAuthFail],
  );
  const closeAsked = useCallback((sayId: number) => setAsked((a) => answered(a, sayId)), []);

  return { phase, elapsed, level: lvl, error, sent, micReady, enableMic, start, stop, answer, audioRef, sentIds, asked, stoppedFor, stopCommand, closeAsked };
}

/* ---------------- Live ---------------- */
function LiveScreen({ pcName, onUnpair, onDisconnect }: { pcName: string; onUnpair: (notice: string) => void; onDisconnect: () => void }) {
  const [frame, setFrame] = useState<string | null>(null);
  const [status, setStatus] = useState<DeskStatus | null>(null);
  const [now, setNow] = useState(0);
  const [mode, setMode] = useState<"hold" | "tap">("hold");
  const [frameTimes, setFrameTimes] = useState<number[]>([]);
  const statusRef = useRef<DeskStatus | null>(null);
  // A 401 means this phone's pairing is gone (removed or expired on the PC): back to the pair screen, saying why.
  const expired = useCallback((e: unknown) => onUnpair(noticeFor(e)), [onUnpair]);

  // Frame loop: long-poll the next frame, swap the object URL, free the old one.
  useEffect(() => {
    const ac = new AbortController();
    let after = 0;
    let shown: string | null = null;
    let backoff = 0;
    void (async () => {
      while (!ac.signal.aborted) {
        try {
          const f = await nextFrame(PAIRED, after, ac.signal);
          backoff = 0;
          if (!f) continue;
          after = Number.isFinite(f.seq) ? f.seq : after + 1;
          const url = URL.createObjectURL(f.blob);
          setFrame(url);
          if (shown) URL.revokeObjectURL(shown);
          shown = url;
          const t = Date.now();
          setFrameTimes((ts) => [...ts.filter((x) => t - x <= 2000), t]);
        } catch (e) {
          if (ac.signal.aborted) return;
          if (isAuth(e)) return expired(e);
          // The PC or the app is restarting (or the network dropped): try again, 2 s doubling up to 30 s.
          backoff = nextBackoff(backoff);
          await sleep(backoff);
        }
      }
    })();
    return () => {
      ac.abort();
      if (shown) URL.revokeObjectURL(shown);
    };
  }, [expired]);

  // Status poll (online dots, "Played on Mac") + a clock for the live chip.
  useEffect(() => {
    let stop = false;
    const poll = async () => {
      try {
        const s = await getStatus(PAIRED);
        if (stop) return;
        statusRef.current = s;
        setStatus(s);
      } catch (e) {
        if (!stop && isAuth(e)) expired(e);
      }
    };
    void poll();
    const id = setInterval(poll, STATUS_MS);
    const clock = setInterval(() => setNow(Date.now()), 500);
    return () => {
      stop = true;
      clearInterval(id);
      clearInterval(clock);
    };
  }, [expired]);

  const micOn = micAllowed(useSyncExternalStore(subscribeMicSetting, readMicSetting, () => null));
  const talk = useTalk(statusRef, expired, micOn);
  const [picked, setPicked] = useState<{ index: number; at: number } | null>(null); // the monitor just tapped or swiped to
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const [answering, setAnswering] = useState(false);
  // The latest text reply (jev), how to show it (#29; card null = plain text), and a due reminder on its own line.
  const [{ caption, card, reminder }, setShown] = useState<Shown>({ caption: null, card: null, reminder: null });
  const [answeredId, setAnsweredId] = useState<number | null>(null); // the card already answered with a tap
  const { micReady, audioRef, sentIds, closeAsked } = talk;
  const reminderId = reminder?.id;
  useEffect(() => {
    if (reminderId === undefined) return;
    const timer = setTimeout(() => setShown((now) => ({ ...now, reminder: endReminder(now.reminder) })), REMINDER_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [reminderId]);

  // VoiceOS answers: long-poll replies, play each one (in order) that answers a clip this phone sent.
  useEffect(() => {
    if (!micReady) return; // playback is only unlocked by the Enable mic tap
    const el = audioRef.current; // set in the same tap, before micReady
    const ac = new AbortController();
    let after = 0;
    let queue = Promise.resolve();
    let spokenSayId: number | null | undefined = null; // the clip whose text reply was spoken last
    let voiceTurn = 0; // goes up when a newer clip's answer arrives: older queued voices are then skipped
    let backoff = 0;
    void (async () => {
      while (!ac.signal.aborted) {
        try {
          const r = await nextReply(PAIRED, after, ac.signal);
          backoff = 0;
          if (!r) continue;
          after = Number.isFinite(r.id) ? r.id : after + 1;
          const audio = audioRef.current;
          if (!audio) continue;
          if (r.reminder !== undefined) {
            const text = r.text;
            if (text === undefined || !isNewReminder(r.reminder, lastReminder.get())) continue;
            lastReminder.set(r.reminder);
            const newestSent = Math.max(0, ...sentIds.current);
            setShown((now) => showReply(now, { id: r.id, text, reminder: r.reminder }, newestSent)); // said after what is being said
            const turn = voiceTurn;
            queue = queue.then(async () => {
              if (!ac.signal.aborted && turn === voiceTurn && document.visibilityState === "visible") await speak(text, false);
              setShown((now) => ({ ...now, reminder: reminderSaid(now.reminder, r.id) }));
            });
            continue;
          }
          if (!isOurReply(r.sayId, sentIds.current)) continue;
          if (!r.more && r.sayId !== null) closeAsked(r.sayId);
          if (r.text !== undefined) {
            const text = r.text;
            setShown((now) => showReply(now, { id: r.id, sayId: r.sayId, text, card: r.card }));
            if (replacesSpeech(spokenSayId, r.sayId)) {
              // A newer clip's answer: drop what is still playing or waiting from the older one.
              voiceTurn++;
              audio.pause();
              if ("speechSynthesis" in window) window.speechSynthesis.cancel();
            }
            spokenSayId = r.sayId;
            const turn = voiceTurn;
            // The friendly voice is made on the computer while earlier replies play; without it, the phone's own voice.
            const voice = fetchSpeech(PAIRED, r.id, ac.signal);
            queue = queue.then(async () => {
              const blob = await voice;
              if (ac.signal.aborted || turn !== voiceTurn || document.visibilityState !== "visible") return;
              if (blob) await playReply(audio, blob);
              else speak(text, false);
            });
            continue;
          }
          queue = queue.then(async () => {
            if (ac.signal.aborted) return;
            setAnswering(true);
            await playReply(audio, r.blob);
            setAnswering(false);
          });
        } catch (e) {
          if (ac.signal.aborted) return;
          if (isAuth(e)) return expired(e);
          backoff = nextBackoff(backoff);
          await sleep(backoff);
        }
      }
    })();
    return () => {
      ac.abort();
      el?.pause();
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    };
  }, [micReady, audioRef, sentIds, expired, closeAsked]);
  const lastFrameAt = frameTimes.at(-1) ?? 0;
  const link = linkState(status, lastFrameAt, now);
  const fps = fpsFrom(frameTimes, now);
  const heard = talk.sent !== null && macHeard(talk.sent.prevSayAt, status);
  const device = status?.engine === "mac" ? "Mac" : "PC";
  const offlineHelp = device === "PC"
    ? "Your PC stopped sharing. Check that OpenNotch is running on your PC."
    : "Your Mac stopped sharing. Open OpenNotch on the Mac and press Start.";
  const recording = talk.phase === "recording";
  const shownCard = card?.card ?? null;
  // The tap names the card (its reply id): the server and jev act on it only while that is still the open question.
  // The buttons lock while it is sent and stay locked once it went (or the card turned out stale); a failed send
  // (no network) unlocks them again.
  const tap = (word: string) => {
    if (!card) return;
    const id = card.id;
    setAnsweredId(id);
    void talk.answer(word, id).then((outcome) => {
      if (outcome === "retry") setAnsweredId((a) => (a === id ? null : a));
    });
  };
  const tapsOff = answeredId === card?.id || talk.phase !== "idle";

  // Several monitors (desktop app): one at a time. A pick shows at once; the status catches up within a few seconds.
  const screens = status?.screens ?? [];
  const shown = picked && now - picked.at < PICK_HOLD_MS ? picked.index : (status?.screen ?? 0);
  const pickScreen = (index: number) => {
    if (index === shown || index < 0 || index >= screens.length) return;
    setPicked({ index, at: now }); // the page clock (ticks with the status poll): close enough for a 4 s hold
    chooseScreen(PAIRED, index).catch(() => setPicked(null));
  };
  const swipeProps =
    screens.length > 1
      ? {
          onPointerDown: (e: React.PointerEvent) => {
            swipeStart.current = { x: e.clientX, y: e.clientY };
          },
          onPointerUp: (e: React.PointerEvent) => {
            const start = swipeStart.current;
            swipeStart.current = null;
            if (start) pickScreen(swipeTo(shown, screens.length, e.clientX - start.x, e.clientY - start.y));
          },
          onPointerCancel: () => {
            swipeStart.current = null;
          },
        }
      : {};

  const holdProps =
    mode === "hold"
      ? {
          onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            void talk.start();
          },
          onPointerUp: talk.stop,
          onPointerCancel: talk.stop,
          onPointerLeave: talk.stop,
          onKeyDown: (e: React.KeyboardEvent) => {
            if ((e.key === " " || e.key === "Enter") && !e.repeat) {
              e.preventDefault();
              void talk.start();
            }
          },
          onKeyUp: (e: React.KeyboardEvent) => {
            if (e.key === " " || e.key === "Enter") talk.stop();
          },
        }
      : { onClick: () => (recording ? talk.stop() : void talk.start()) };

  // The first press of the big button turns the mic on (one time); after that the same button talks.
  const label = !micOn
    ? "Mic off"
    : !talk.micReady ? (talk.phase === "arming" ? "Turning on the mic…" : talk.error ? "Tap to try again" : "Tap to start") : talk.phase === "arming" ? "Starting mic…" : recording ? fmtTimer(talk.elapsed) : talk.phase === "sending" ? "Sending…" : mode === "hold" ? "Hold to talk" : "Tap to talk";

  return (
    <main className="desk-live" data-recording={recording || undefined} data-answering={(answering && !recording) || undefined}>
      <header className="desk-bar">
        <span className="desk-bar__brand">{`Connected to ${status?.pcName || pcName || "your computer"}`}</span>
        <span className="desk-chip" data-link={link} role="status">
          <span className="desk-chip__dot" aria-hidden="true" />
          {link === "live" ? `Live · ${fps} fps` : link === "offline" ? `${device} offline` : "Reconnecting"}
        </span>
        <button type="button" className="desk-bar__unpair" onClick={onDisconnect}>
          Disconnect
        </button>
      </header>

      {link === "offline" || (link === "reconnecting" && frame) ? (
        <p className="desk-banner" data-link={link} role="status">
          <span className="desk-banner__dot" aria-hidden="true" />
          {link === "offline" ? offlineHelp : `Reconnecting to your ${device}…`}
        </p>
      ) : null}
      <section className="desk-screen" aria-label={`Your ${device}'s screen, live`} {...swipeProps}>
        {frame ? (
          <div className="desk-frame">
            {/* eslint-disable-next-line @next/next/no-img-element -- a live object URL, not a static asset */}
            <img className="desk-screen__img" src={frame} alt={`Your ${device}'s screen`} draggable={false} />
          </div>
        ) : (
          <div className="desk-screen__empty">
            <p className="desk-screen__wait">Waiting for your {device}&apos;s screen…</p>
            <p className="desk-muted">
              {device === "PC"
                ? "If sharing stopped, select Share again in OpenNotch on your PC."
                : "On the Mac, press Start on the OpenNotch page and share the screen."}
            </p>
          </div>
        )}
        {screens.length > 1 ? (
          <nav className="desk-monitors" aria-label="Monitors">
            {screens.map((s, i) => (
              <button
                key={i}
                type="button"
                className="desk-monitors__pick"
                aria-pressed={i === shown}
                aria-label={`Monitor ${i + 1} of ${screens.length} (${s.width} × ${s.height})`}
                onClick={() => pickScreen(i)}
              >
                {i + 1}
              </button>
            ))}
          </nav>
        ) : null}
      </section>

      <footer className="desk-talk">
        {reminder ? (
          <p className="desk-talk__caption" role="status">
            {reminder.text}
          </p>
        ) : null}
        {/* Always in the layout (2 lines reserved): a caption appearing would otherwise shrink the screen area and move the picture. */}
        {shownCard?.kind === "confirm" ? (
          <section className="desk-card" aria-label="Your PC asks" aria-live="polite">
            <p className="desk-card__title">{shownCard.title}</p>
            {/* The exact action, word for word (Andrei: a confirm always shows what would run). */}
            <p className="desk-card__action">{card?.text}</p>
            <div className="desk-card__answers">
              <button type="button" className="desk-card__yes" disabled={tapsOff} onClick={() => tap("confirm")}>
                Yes
              </button>
              <button type="button" className="desk-card__no" disabled={tapsOff} onClick={() => tap(shownCard.no)}>
                No
              </button>
            </div>
          </section>
        ) : shownCard?.kind === "choices" ? (
          <section className="desk-card" aria-label="Your PC asks" aria-live="polite">
            <p className="desk-card__title">{choicesQuestion(card?.text ?? "")}</p>
            <ol className="desk-card__choices">
              {shownCard.choices.map((label, i) => (
                <li key={i}>
                  <button type="button" className="desk-card__choice" disabled={tapsOff} onClick={() => tap(String(i + 1))}>
                    <span className="desk-card__num" aria-hidden="true">
                      {i + 1}
                    </span>
                    <span>{label}</span>
                  </button>
                </li>
              ))}
            </ol>
          </section>
        ) : (
          <p className="desk-talk__caption" data-done={shownCard?.kind === "done" || undefined} aria-live="polite">
            {shownCard?.kind === "done" ? `✓ ${caption}` : caption}
          </p>
        )}
        <p className="desk-talk__line" data-heard={heard || undefined} data-answering={(answering && !recording) || undefined} aria-live="polite">
          {talk.error ? (
            <span className="desk-talk__error">{talk.error}</span>
          ) : !micOn ? (
            "The mic is off. Turn it on below to talk." /* a card can still be answered with a tap */
          ) : answering && !recording ? (
            <span className="desk-answer">
              <span className="desk-answer__bars" aria-hidden="true">
                <span />
                <span />
                <span />
                <span />
              </span>
              {device === "PC" ? "Jev is answering" : "VoiceOS is answering"}
            </span>
          ) : recording ? (
            mode === "hold" ? "Listening… let go to send" : "Listening… tap again to send"
          ) : talk.phase === "sending" ? (
            `Sending to your ${device}…`
          ) : heard && shownCard?.kind === "done" ? (
            "" /* the caption already says what ran, once */
          ) : heard && shownCard && answeredId !== card?.id ? (
            "Tap an answer, or say it."
          ) : heard ? (
            device === "PC" ? "✓ Done on your PC" : "✓ Played on your Mac"
          ) : talk.sent ? (
            `Sent · waiting for your ${device}…`
          ) : !talk.micReady ? (
            "Tap the button once to turn on the mic."
          ) : mode === "hold" ? (
            "Now hold the button and speak."
          ) : (
            "Now tap the button and speak."
          )}
        </p>
        {talk.micReady ? (
          <button
            type="button"
            className="desk-talk__button"
            data-phase={talk.phase}
            style={{ "--level": talk.level } as React.CSSProperties}
            aria-label={!micOn ? "Microphone is off" : recording ? "Recording. Release to send." : mode === "hold" ? `Hold to talk to your ${device}` : `Tap to talk to your ${device}`}
            aria-pressed={mode === "tap" ? recording : undefined}
            disabled={talk.phase === "sending" || !micOn}
            onContextMenu={(e) => e.preventDefault()}
            {...holdProps}
          >
            <span className="desk-talk__ring" aria-hidden="true" />
            <MicIcon />
          </button>
        ) : (
          <button
            type="button"
            className="desk-talk__button"
            data-phase="enable"
            onClick={() => void talk.enableMic()}
            disabled={talk.phase === "arming" || !micOn}
            aria-label={micOn ? "Enable the microphone, then hold to talk" : "Microphone is off"}
          >
            <span className="desk-talk__ring" aria-hidden="true" />
            <MicIcon />
          </button>
        )}
        <p className="desk-talk__label">{label}</p>
        <div className="desk-talk__opts">
          {device === "PC" && talk.asked && stopShown(talk.asked, shownCard) ? (
            <button type="button" className="desk-stop" disabled={talk.stoppedFor === talk.asked.id} onClick={() => void talk.stopCommand(talk.asked!.id)}>
              Stop
            </button>
          ) : null}
          <div className="desk-mode" role="group" aria-label="Talk mode">
            {(["hold", "tap"] as const).map((m) => (
              <button key={m} type="button" className="desk-mode__opt" aria-pressed={mode === m} onClick={() => setMode(m)} disabled={recording || !talk.micReady || !micOn}>
                {m === "hold" ? "Hold" : "Tap"}
              </button>
            ))}
          </div>
          {/* #28: off = no mic at all; remembered on this phone; the pairing stays. */}
          <button type="button" role="switch" aria-checked={micOn} className="desk-micswitch" onClick={() => saveMicSetting(!micOn)}>
            <span className="desk-micswitch__track" aria-hidden="true">
              <span className="desk-micswitch__thumb" />
            </span>
            {micOn ? "Mic on" : "Mic off"}
          </button>
        </div>
      </footer>
    </main>
  );
}

/* ---------------- Disconnected / reconnecting ---------------- */
/** The phone is paired but not connected: Disconnect was pressed, or the PC can't be reached right now. */
function OffScreen({ pcName, reconnecting, onConnect, onForget }: { pcName: string; reconnecting: boolean; onConnect: () => void; onForget: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <main className="desk-pair">
      <div className="desk-pair__brand">
        <span className="desk-logo" aria-hidden="true">
          <MicIcon />
        </span>
        <h1 className="desk-pair__title">OpenNotch</h1>
        <p className="desk-pair__tag" role="status">
          {reconnecting ? `Reconnecting to ${pcName || "your computer"}…` : `Disconnected from ${pcName || "your computer"}. This phone stays paired.`}
        </p>
      </div>
      <div className="desk-pair__form">
        {reconnecting ? (
          <p className="desk-pair__help">Is the computer on, with OpenNotch running? This page keeps trying by itself.</p>
        ) : (
          <button type="button" className="ui-button ui-button--primary" onClick={onConnect}>
            Connect
          </button>
        )}
        <button
          type="button"
          className="desk-bar__unpair"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError("");
            try {
              await forgetThisPc();
              onForget();
            } catch (e) {
              if (isAuth(e)) onForget(); // already gone on the PC
              else if (e instanceof DeskError && e.status === 500) {
                setError(e.message); // forgotten here and refused by the PC, but not saved there: say so
                setTimeout(onForget, 4000);
              } else setError("Can't reach your computer to forget it. Remove this phone on the PC instead.");
            } finally {
              setBusy(false);
            }
          }}
        >
          Forget this PC
        </button>
        {error ? <p className="desk-pair__error" role="alert">{error}</p> : null}
      </div>
    </main>
  );
}

type View = { at: "checking" } | { at: "pair"; notice: string } | { at: "live"; pcName: string } | { at: "off"; pcName: string; reconnecting: boolean };

/** /desk: the phone side of Desk. Pair once with the PC's 6-digit code, then it reconnects by itself (a cookie the
 *  server set), watch its screen live, hold to talk. */
export default function DeskPhone() {
  const [view, setView] = useState<View>({ at: "checking" });
  const [tries, setTries] = useState(0); // bumps to ask the server again (Connect, or a retry while reconnecting)
  const pcName = view.at === "live" || view.at === "off" ? view.pcName : "";

  // Am I paired? Only the server knows (the cookie is HttpOnly): 200 -> connected, 401 -> pair screen, else retry.
  const checking = view.at === "checking" || (view.at === "off" && view.reconnecting);
  useEffect(() => {
    if (!checking) return;
    let stop = false;
    let backoff = 0;
    void (async () => {
      while (!stop) {
        try {
          const s = await getStatus(PAIRED);
          if (!stop) setView({ at: "live", pcName: s.pcName ?? "" });
          return;
        } catch (e) {
          if (stop) return;
          if (isAuth(e)) {
            setView({ at: "pair", notice: e instanceof DeskError && e.reason && e.reason !== "unknown" ? noticeFor(e) : "" });
            return;
          }
          setView((v) => (v.at === "off" ? v : { at: "off", pcName: "", reconnecting: true }));
          backoff = nextBackoff(backoff);
          await sleep(backoff);
        }
      }
    })();
    return () => {
      stop = true;
    };
  }, [checking, tries]);

  const unpair = useCallback((notice: string) => setView({ at: "pair", notice }), []);

  return (
    <div className="desk">
      {view.at === "live" ? (
        <LiveScreen pcName={view.pcName} onUnpair={unpair} onDisconnect={() => setView({ at: "off", pcName: view.pcName, reconnecting: false })} />
      ) : view.at === "pair" ? (
        <PairScreen onPaired={(name) => setView({ at: "live", pcName: name })} notice={view.notice} />
      ) : view.at === "off" ? (
        <OffScreen
          pcName={pcName}
          reconnecting={view.reconnecting}
          onConnect={() => {
            setView({ at: "off", pcName: view.pcName, reconnecting: true });
            setTries((n) => n + 1);
          }}
          onForget={() => unpair("")}
        />
      ) : (
        <main className="desk-pair" aria-busy="true">
          <p className="desk-pair__help">Connecting…</p>
        </main>
      )}
    </div>
  );
}
