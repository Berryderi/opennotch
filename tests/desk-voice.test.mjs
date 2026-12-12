import test from "node:test";
import assert from "node:assert/strict";
import { MAX_VOICE_CHARS, VOICE_MODEL_NAMES, VOICE_SPEAKER_ID, speak, voiceCache, voiceDirCandidates, voiceDisabled, voiceText } from "../src/lib/desk/voice.ts";

test("voice dir: OPENNOTCH_VOICE_DIR alone when set", () => {
  assert.deepEqual(voiceDirCandidates({ OPENNOTCH_VOICE_DIR: " D:\\v " }, "win32", "C:\\Users\\a"), ["D:\\v"]);
});

test("voice dir: full precision first, then int8, under LOCALAPPDATA on Windows", () => {
  assert.deepEqual(voiceDirCandidates({ LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" }, "win32", "C:\\Users\\a"), [
    "C:\\Users\\a\\AppData\\Local\\opennotch\\tts\\kokoro-multi-lang-v1_0",
    "C:\\Users\\a\\AppData\\Local\\opennotch\\tts\\kokoro-int8-multi-lang-v1_0",
    "C:\\Users\\a\\AppData\\Local\\pocketnotch\\tts\\kokoro-multi-lang-v1_0",
    "C:\\Users\\a\\AppData\\Local\\pocketnotch\\tts\\kokoro-int8-multi-lang-v1_0",
  ]);
  assert.equal(VOICE_MODEL_NAMES[0], "kokoro-multi-lang-v1_0");
});

test("voice dir: ~/.local/share elsewhere, XDG_DATA_HOME when set", () => {
  assert.equal(voiceDirCandidates({}, "linux", "/home/a")[0], "/home/a/.local/share/opennotch/tts/kokoro-multi-lang-v1_0");
  assert.equal(voiceDirCandidates({ XDG_DATA_HOME: "/x" }, "darwin", "/Users/a")[0], "/x/opennotch/tts/kokoro-multi-lang-v1_0");
});

test("voice dir: a model downloaded before the rename (pocketnotch folder) is still found, after the new folder", () => {
  const dirs = voiceDirCandidates({}, "linux", "/home/a");
  assert.equal(dirs.length, 4);
  assert.equal(dirs[2], "/home/a/.local/share/pocketnotch/tts/kokoro-multi-lang-v1_0");
});

test("voice off only for OPENNOTCH_VOICE=off", () => {
  assert.equal(voiceDisabled({ OPENNOTCH_VOICE: " OFF " }), true);
  assert.equal(voiceDisabled({ OPENNOTCH_VOICE: "on" }), false);
  assert.equal(voiceDisabled({}), false);
});

test("voice text: spaces collapsed; a long answer is cut at a word with an ellipsis", () => {
  assert.equal(voiceText("  Calculator\n is   open. "), "Calculator is open.");
  const long = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
  const cut = voiceText(long);
  assert.ok(cut.length <= MAX_VOICE_CHARS + 1, `${cut.length}`);
  assert.ok(cut.endsWith("…"));
  assert.match(cut.slice(0, -1), /word\d+$/); // ends on a whole word
});

test("voice cache: one synthesis per text, shared by every caller", async () => {
  const calls = [];
  const speak = voiceCache(async (t) => (calls.push(t), `wav:${t}`));
  const [a, b] = await Promise.all([speak("Working on it…"), speak(" Working on it… ")]);
  assert.equal(a, "wav:Working on it…");
  assert.equal(b, a);
  assert.deepEqual(calls, ["Working on it…"]);
});

test("voice cache: a failed synthesis is forgotten, so the next request tries again", async () => {
  let n = 0;
  const speak = voiceCache(async () => {
    if (++n === 1) throw new Error("busy");
    return "ok";
  });
  await assert.rejects(speak("hi"));
  assert.equal(await speak("hi"), "ok");
  assert.equal(n, 2);
});

test("voice cache: keeps at most `max` texts, the least recently used goes first", async () => {
  const calls = [];
  const speak = voiceCache(async (t) => (calls.push(t), t), 2);
  await speak("a");
  await speak("b");
  await speak("a"); // a is now the most recent
  await speak("c"); // b goes
  await speak("a");
  await speak("b");
  assert.deepEqual(calls, ["a", "b", "c", "b"]);
});

test("speak: asks for no external buffers, which Electron's V8 refuses (the cause of \"TTS settlement failed\")", async () => {
  const seen = [];
  const voice = {
    async generateAsync(request) {
      seen.push(request);
      if (request.enableExternalBuffer !== false) throw new Error("TTS settlement failed");
      return { samples: new Float32Array(3), sampleRate: 24000 };
    },
  };
  const audio = await speak(voice, "Working on it.");
  assert.equal(audio.samples.length, 3);
  assert.deepEqual(seen, [{ text: "Working on it.", sid: VOICE_SPEAKER_ID, speed: 1, enableExternalBuffer: false }]);
});
