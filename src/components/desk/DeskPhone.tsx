"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { DeskError, chooseScreen, fetchSpeech, nextFrame, nextReply, postSay, status as getStatus } from "@/lib/desk/client";
import { swipeTo } from "@/lib/desk/screens";
import type { DeskStatus } from "@/lib/desk/client";
import { replacesSpeech } from "@/lib/desk/jev";
import { CODE_LEN, cleanCode, fmtTimer, fpsFrom, isOurReply, level as levelOf, linkState, macHeard, MAX_CLIP_MS, MIN_CLIP_MS, pickMime, silentWav } from "./deskLogic";
import "./desk.css";

const KEY = "desk-code";
const STATUS_MS = 1500;
const RETRY_MS = 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const noop = () => () => {};
/** 401: the code is wrong, or the Mac started a new session that replaced it. */
const isAuth = (e: unknown) => e instanceof DeskError && e.status === 401;

function MicIcon() {
  return (
    <svg viewBox="0 0 24 24" width="44" height="44" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="2.5" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3.5" />
    </svg>
  );
}

/* ---------------- Pair ---------------- */
function PairScreen({ onPaired, notice }: { onPaired: (code: string) => void; notice: string }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(notice);

  async function tryCode(code: string) {
    setBusy(true);
    setError("");
    try {
      await getStatus(code);
      sessionStorage.setItem(KEY, code);
      onPaired(code);
    } catch (e) {
      setError(
        isAuth(e)
          ? "That code didn't work. Check the number on your computer."
          : e instanceof DeskError && e.status === 429
            ? "Too many wrong codes. Wait a minute, then try again."
            : "Can't reach your computer. Is it online?",
      );
      setValue("");
    } finally {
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
        <h1 className="desk-pair__title">PocketNotch</h1>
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
          Enter the code on your computer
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
          {error || (busy ? "Connecting…" : "On the computer, open /desk/host and press Start.")}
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
function speak(text: string, replace: boolean) {
  if (typeof window === "undefined" || !("speechSynthesis" in window) || document.visibilityState !== "visible") return;
  try {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.onerror = (e) => console.warn(JSON.stringify({ event: "desk.speech_failed", error: e.error }));
    if (replace) window.speechSynthesis.cancel(); // a newer clip's answer replaces one still being spoken; the same clip's queues
    window.speechSynthesis.speak(utterance);
  } catch (error) {
    console.warn(JSON.stringify({ event: "desk.speech_failed", error: error instanceof Error ? error.message : String(error) }));
  }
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

function useTalk(code: string, statusRef: React.RefObject<DeskStatus | null>, onAuthFail: () => void) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [lvl, setLvl] = useState(0);
  const [error, setError] = useState("");
  const [sent, setSent] = useState<{ prevSayAt: number | null } | null>(null);
  const [micReady, setMicReady] = useState(false);
  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null); // the one element VoiceOS answers play through (unlocked in the tap)
  const sentIds = useRef<Set<number>>(new Set());
  const wantStop = useRef(false);
  const startAt = useRef(0);
  const raf = useRef(0);

  useEffect(
    () => () => {
      cancelAnimationFrame(raf.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      void ctxRef.current?.close();
    },
    [],
  );

  const send = useCallback(
    async (clip: Blob) => {
      setPhase("sending");
      const prevSayAt = statusRef.current?.lastSayAt ?? null;
      try {
        const { id } = await postSay(code, clip);
        sentIds.current.add(id);
        setSent({ prevSayAt });
        setPhase("idle");
      } catch (e) {
        if (isAuth(e)) return onAuthFail();
        setError("Couldn't send that. Try again.");
        setPhase("idle");
      }
    },
    [code, statusRef, onAuthFail],
  );

  const stop = useCallback(() => {
    wantStop.current = true;
    if (recRef.current && recRef.current.state === "recording") recRef.current.stop();
  }, []);

  /** One explicit tap asks for the mic and keeps the stream, so the first hold-to-talk is never eaten by iOS's permission prompt. */
  const enableMic = useCallback(async () => {
    setError("");
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("The mic needs the https:// link from your computer.");
      return;
    }
    setPhase("arming");
    try {
      streamRef.current ??= await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      ctxRef.current ??= new AudioContext(); // created inside the tap: iOS only allows audio contexts from a gesture
      unlockAudio(ctxRef.current, audioRef);
      setMicReady(true);
    } catch {
      setError("Allow the microphone to talk to your computer.");
    } finally {
      setPhase("idle");
    }
  }, []);

  const start = useCallback(async () => {
    const stream = streamRef.current;
    if (phase !== "idle" || !stream) return;
    audioRef.current?.pause(); // talking over VoiceOS cuts its answer short
    setError("");
    wantStop.current = false;
    try {
      ctxRef.current ??= new AudioContext();
      if (!analyserRef.current) {
        analyserRef.current = ctxRef.current.createAnalyser();
        analyserRef.current.fftSize = 256;
        ctxRef.current.createMediaStreamSource(stream).connect(analyserRef.current);
      }
      void ctxRef.current.resume();
    } catch {
      analyserRef.current = null; // the meter is a nicety: record without it
    }
    const mime = pickMime((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      cancelAnimationFrame(raf.current);
      setLvl(0);
      const dur = performance.now() - startAt.current;
      if (dur < MIN_CLIP_MS) {
        setError("Hold the button while you talk.");
        setPhase("idle");
        return;
      }
      // onstop fires after the final dataavailable; the recorder's own mimeType is what the bytes really are.
      void send(new Blob(chunks, { type: rec.mimeType || mime || "audio/mp4" }));
    };
    recRef.current = rec;
    rec.start();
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
  }, [phase, send, stop]);

  return { phase, elapsed, level: lvl, error, sent, micReady, enableMic, start, stop, audioRef, sentIds };
}

/* ---------------- Live ---------------- */
function LiveScreen({ code, onUnpair }: { code: string; onUnpair: (notice: string) => void }) {
  const [frame, setFrame] = useState<string | null>(null);
  const [status, setStatus] = useState<DeskStatus | null>(null);
  const [now, setNow] = useState(0);
  const [mode, setMode] = useState<"hold" | "tap">("hold");
  const [frameTimes, setFrameTimes] = useState<number[]>([]);
  const statusRef = useRef<DeskStatus | null>(null);
  const expired = useCallback(() => {
    sessionStorage.removeItem(KEY);
    onUnpair("Your computer started a new session. Enter the new code.");
  }, [onUnpair]);

  // Frame loop: long-poll the next frame, swap the object URL, free the old one.
  useEffect(() => {
    const ac = new AbortController();
    let after = 0;
    let shown: string | null = null;
    void (async () => {
      while (!ac.signal.aborted) {
        try {
          const f = await nextFrame(code, after, ac.signal);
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
          if (isAuth(e)) return expired();
          await sleep(RETRY_MS);
        }
      }
    })();
    return () => {
      ac.abort();
      if (shown) URL.revokeObjectURL(shown);
    };
  }, [code, expired]);

  // Status poll (online dots, "Played on Mac") + a clock for the live chip.
  useEffect(() => {
    let stop = false;
    const poll = async () => {
      try {
        const s = await getStatus(code);
        if (stop) return;
        statusRef.current = s;
        setStatus(s);
      } catch (e) {
        if (!stop && isAuth(e)) expired();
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
  }, [code, expired]);

  const talk = useTalk(code, statusRef, expired);
  const [picked, setPicked] = useState<{ index: number; at: number } | null>(null); // the monitor just tapped or swiped to
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const [answering, setAnswering] = useState(false);
  const [caption, setCaption] = useState<string | null>(null); // the latest text reply (jev)
  const { micReady, audioRef, sentIds } = talk;

  // VoiceOS answers: long-poll replies, play each one (in order) that answers a clip this phone sent.
  useEffect(() => {
    if (!micReady) return; // playback is only unlocked by the Enable mic tap
    const el = audioRef.current; // set in the same tap, before micReady
    const ac = new AbortController();
    let after = 0;
    let queue = Promise.resolve();
    let spokenSayId: number | null | undefined = null; // the clip whose text reply was spoken last
    let voiceTurn = 0; // goes up when a newer clip's answer arrives: older queued voices are then skipped
    void (async () => {
      while (!ac.signal.aborted) {
        try {
          const r = await nextReply(code, after, ac.signal);
          if (!r) continue;
          after = Number.isFinite(r.id) ? r.id : after + 1;
          const audio = audioRef.current;
          if (!audio || !isOurReply(r.sayId, sentIds.current)) continue;
          if (r.text !== undefined) {
            const text = r.text;
            setCaption(text);
            if (replacesSpeech(spokenSayId, r.sayId)) {
              // A newer clip's answer: drop what is still playing or waiting from the older one.
              voiceTurn++;
              audio.pause();
              if ("speechSynthesis" in window) window.speechSynthesis.cancel();
            }
            spokenSayId = r.sayId;
            const turn = voiceTurn;
            // The friendly voice is made on the computer while earlier replies play; without it, the phone's own voice.
            const voice = fetchSpeech(code, r.id, ac.signal);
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
          if (isAuth(e)) return expired();
          await sleep(RETRY_MS);
        }
      }
    })();
    return () => {
      ac.abort();
      el?.pause();
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    };
  }, [code, micReady, audioRef, sentIds, expired]);
  const lastFrameAt = frameTimes.at(-1) ?? 0;
  const link = linkState(status, lastFrameAt, now);
  const fps = fpsFrom(frameTimes, now);
  const heard = talk.sent !== null && macHeard(talk.sent.prevSayAt, status);
  const device = status?.engine === "jev" ? "PC" : "Mac"; // jev engine: the PC answers, not VoiceOS on the Mac
  const recording = talk.phase === "recording";

  // Several monitors (desktop app): one at a time. A pick shows at once; the status catches up within a few seconds.
  const screens = status?.screens ?? [];
  const shown = picked && now - picked.at < PICK_HOLD_MS ? picked.index : (status?.screen ?? 0);
  const pickScreen = (index: number) => {
    if (index === shown || index < 0 || index >= screens.length) return;
    setPicked({ index, at: now }); // the page clock (ticks with the status poll): close enough for a 4 s hold
    chooseScreen(code, index).catch(() => setPicked(null));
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
  const label =
    !talk.micReady ? (talk.phase === "arming" ? "Turning on the mic…" : talk.error ? "Tap to try again" : "Tap to start") : talk.phase === "arming" ? "Starting mic…" : recording ? fmtTimer(talk.elapsed) : talk.phase === "sending" ? "Sending…" : mode === "hold" ? "Hold to talk" : "Tap to talk";

  return (
    <main className="desk-live" data-recording={recording || undefined} data-answering={(answering && !recording) || undefined}>
      <header className="desk-bar">
        <span className="desk-bar__brand">PocketNotch</span>
        <span className="desk-chip" data-link={link} role="status">
          <span className="desk-chip__dot" aria-hidden="true" />
          {link === "live" ? `Live · ${fps} fps` : link === "offline" ? `${device} offline` : "Reconnecting"}
        </span>
        <button
          type="button"
          className="desk-bar__unpair"
          onClick={() => {
            sessionStorage.removeItem(KEY);
            onUnpair("");
          }}
        >
          Unpair
        </button>
      </header>

      {link === "offline" || (link === "reconnecting" && frame) ? (
        <p className="desk-banner" data-link={link} role="status">
          <span className="desk-banner__dot" aria-hidden="true" />
          {link === "offline" ? `Your ${device} stopped sharing. Open PocketNotch on the ${device} and press Start.` : `Reconnecting to your ${device}…`}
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
            <p className="desk-muted">On the {device}, press Start on the PocketNotch page and share the screen.</p>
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
        {/* Always in the layout (2 lines reserved): a caption appearing would otherwise shrink the screen area and move the picture. */}
        <p className="desk-talk__caption" aria-live="polite">{caption}</p>
        <p className="desk-talk__line" data-heard={heard || undefined} data-answering={(answering && !recording) || undefined} aria-live="polite">
          {talk.error ? (
            <span className="desk-talk__error">{talk.error}</span>
          ) : answering && !recording ? (
            <span className="desk-answer">
              <span className="desk-answer__bars" aria-hidden="true">
                <span />
                <span />
                <span />
                <span />
              </span>
              VoiceOS is answering
            </span>
          ) : recording ? (
            mode === "hold" ? "Listening… let go to send" : "Listening… tap again to send"
          ) : talk.phase === "sending" ? (
            `Sending to your ${device}…`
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
            aria-label={recording ? "Recording. Release to send." : mode === "hold" ? `Hold to talk to your ${device}` : `Tap to talk to your ${device}`}
            aria-pressed={mode === "tap" ? recording : undefined}
            disabled={talk.phase === "sending"}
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
            disabled={talk.phase === "arming"}
            aria-label="Enable the microphone, then hold to talk"
          >
            <span className="desk-talk__ring" aria-hidden="true" />
            <MicIcon />
          </button>
        )}
        <p className="desk-talk__label">{label}</p>
        <div className="desk-mode" role="group" aria-label="Talk mode">
          {(["hold", "tap"] as const).map((m) => (
            <button key={m} type="button" className="desk-mode__opt" aria-pressed={mode === m} onClick={() => setMode(m)} disabled={recording || !talk.micReady}>
              {m === "hold" ? "Hold" : "Tap"}
            </button>
          ))}
        </div>
      </footer>
    </main>
  );
}

/** /desk: the phone side of Desk. Pair with the Mac's 6-digit code, watch its screen live, hold to talk to VoiceOS. */
export default function DeskPhone() {
  // sessionStorage is read after hydration (server snapshot null) so the first paint matches the server.
  const stored = useSyncExternalStore(
    noop,
    () => sessionStorage.getItem(KEY),
    () => null,
  );
  const [override, setOverride] = useState<{ code: string | null; notice: string } | null>(null);
  const code = override ? override.code : stored && stored.length === CODE_LEN ? stored : null;
  const unpair = useCallback((notice: string) => setOverride({ code: null, notice }), []);

  return (
    <div className="desk">
      {code ? <LiveScreen key={code} code={code} onUnpair={unpair} /> : <PairScreen onPaired={(c) => setOverride({ code: c, notice: "" })} notice={override?.notice ?? ""} />}
    </div>
  );
}
