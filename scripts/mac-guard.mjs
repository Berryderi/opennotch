// Opt-in check of the Mac + VoiceOS golden path (NOT part of npm test: it needs a Mac with BlackHole and VoiceOS).
//
//   npm run mac:guard -- --static          static checks only (non-interactive, safe in scripts)
//   MAC_GUARD_CODE=123456 npm run mac:guard
//                                          static checks + a live round trip: a person holds Talk on the phone
//                                          and the check waits for VoiceOS's log to show the clip reached its agent.
// Env: MAC_GUARD_CODE (6-digit pairing code), MAC_GUARD_BASE_URL (default http://127.0.0.1:3001),
//      MAC_GUARD_TIMEOUT (seconds to wait for the clip, default 90), MAC_GUARD_STATIC=1 (same as --static).
//
// This check only reads: it never presses keys or changes VoiceOS settings. Run tools/mac/pttwatch yourself
// (see tools/mac/README.md) so Ctrl+Opt is held while the clip plays.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, openSync, readSync, closeSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const staticOnly = process.argv.includes("--static") || process.env.MAC_GUARD_STATIC === "1";
const code = process.env.MAC_GUARD_CODE ?? "";
const base = (process.env.MAC_GUARD_BASE_URL ?? "http://127.0.0.1:3001").replace(/\/+$/, "");
const timeoutS = Number(process.env.MAC_GUARD_TIMEOUT ?? 90);
const LOG = join(homedir(), "Library/Logs/VoiceOS/main.log");
const APP_PATHS = ["/Applications/VoiceOS.app", join(homedir(), "Applications/VoiceOS.app")];

let failed = 0;
const pass = (m) => console.log(`PASS  ${m}`);
const fail = (m, fix) => { failed++; console.log(`FAIL  ${m}${fix ? `\n      fix: ${fix}` : ""}`); };
const info = (m) => console.log(`INFO  ${m}`);
const warn = (m, fix) => console.log(`WARN  ${m}${fix ? `\n      fix: ${fix}` : ""}`);
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });

if (process.platform !== "darwin") {
  console.log(`SKIP  mac:guard only runs on macOS (this is ${process.platform}). Nothing checked.`);
  process.exit(0);
}

// 1. BlackHole 2ch (the virtual mic the host page plays clips into).
try {
  const audio = run("system_profiler", ["SPAudioDataType"], { timeout: 30_000 });
  if (/BlackHole 2ch/.test(audio)) pass("BlackHole 2ch audio device is installed");
  else fail("BlackHole 2ch audio device not found", "brew install --cask blackhole-2ch, then restart the Mac (docs/DESK.md step 6)");
} catch (e) {
  fail(`could not list audio devices (${e.message.split("\n")[0]})`);
}

// 2. VoiceOS installed and running.
const app = APP_PATHS.find((p) => existsSync(p));
if (app) pass(`VoiceOS is installed (${app.replace(homedir(), "~")})`);
else fail("VoiceOS is not installed in /Applications or ~/Applications");
let running = false;
try { running = run("pgrep", ["-x", "VoiceOS"]).trim() !== ""; } catch { running = false; }
if (running) pass("VoiceOS is running");
else fail("VoiceOS is not running", "open VoiceOS");

// 3. VoiceOS's log (the live check reads it), plus which mic VoiceOS used last.
const logExists = existsSync(LOG);
if (logExists) {
  pass("VoiceOS log found (~/Library/Logs/VoiceOS/main.log)");
  const tail = readTail(LOG, 2 * 1024 * 1024);
  const devices = [...tail.matchAll(/Recording started on device: (.+)/g)].map((m) => m[1].trim());
  const last = devices.at(-1);
  if (!last) info("VoiceOS has not recorded recently, so its input device is unknown");
  else if (last === "BlackHole 2ch") pass("VoiceOS's last recording used BlackHole 2ch");
  // A warning, not a failure: it only shows the last recording, and the input may have been switched since.
  else warn(`VoiceOS's last recording used "${last}", not BlackHole 2ch`, "for PocketNotch, VoiceOS settings -> microphone/input = BlackHole 2ch");
} else {
  fail("VoiceOS log not found at ~/Library/Logs/VoiceOS/main.log", "start VoiceOS once so it creates its log");
}

// 4. The hotkey helper compiles.
const tmp = mkdtempSync(join(tmpdir(), "mac-guard-"));
try {
  run("swiftc", ["-O", "-o", join(tmp, "pttwatch"), join(root, "tools/mac/pttwatch.swift")], { timeout: 300_000 });
  pass("tools/mac/pttwatch.swift compiles (swiftc)");
} catch (e) {
  const msg = e.code === "ENOENT" ? "swiftc not found" : (e.stderr || e.message).toString().trim().split("\n").slice(0, 5).join("\n      ");
  fail(`pttwatch helper does not compile: ${msg}`, e.code === "ENOENT" ? "xcode-select --install" : undefined);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// 5. Live round trip (only with a code, and not in --static mode).
if (staticOnly) info("static mode: live round trip not run");
else if (!code) info("no MAC_GUARD_CODE: live round trip not run (static checks only)");
else if (!/^\d{6}$/.test(code)) fail("MAC_GUARD_CODE must be the 6-digit pairing code");
else if (!logExists) fail("live round trip needs the VoiceOS log");
else await live();

console.log(failed ? `\n${failed} check(s) failed.` : "\nAll checks passed.");
process.exit(failed ? 1 : 0);

async function live() {
  const st = await getStatus();
  if (!st.ok) { fail(`server ${base}: ${st.error}`, st.status === 401 ? undefined : "start the app (npm run demo) and set MAC_GUARD_BASE_URL to its address"); return; }
  pass(`server ${base} answers /api/desk/status with this code (host ${st.body.hostOnline ? "online" : "OFFLINE"}, phone ${st.body.phoneOnline ? "online" : "offline"})`);
  if (!st.body.hostOnline) info("the host page (/desk/host) looks offline: open it in Chrome on this Mac or no clip will play");

  let offset = statSync(LOG).size; // only lines written from now on count
  const startSay = st.body.lastSayAt;
  let clipSeen = false, playedSeen = false, recording = false, transcriptLen = null, noSignal = 0, buf = "";
  console.log(`\nNow: hold Talk on the phone and say "open the calculator" (pttwatch must be running). Waiting up to ${timeoutS} s...`);
  const deadline = Date.now() + timeoutS * 1000;

  while (Date.now() < deadline) {
    const s = await getStatus();
    if (s.ok) {
      const { lastSayAt, lastPlayedAt } = s.body;
      if (!clipSeen && lastSayAt != null && lastSayAt !== startSay) { clipSeen = true; info("server got a clip from the phone"); }
      if (clipSeen && !playedSeen && lastPlayedAt != null && lastPlayedAt >= lastSayAt) { playedSeen = true; info("host page reports the clip played"); }
    }

    const size = statSync(LOG).size;
    if (size < offset) offset = 0; // log was rotated or truncated
    if (size > offset) {
      buf += readRange(LOG, offset, size);
      offset = size;
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const line of lines) {
        if (/Recording started on device: BlackHole 2ch/.test(line)) { if (!recording) info("VoiceOS started recording on BlackHole 2ch"); recording = true; }
        else if (/Recording started on device: (.+)/.test(line)) info(`VoiceOS recorded on another device: ${line.match(/device: (.+)/)[1].trim()}`);
        if (/Agent push-to-talk activated/.test(line)) info("VoiceOS agent push-to-talk activated");
        if (/Capture failure classified as "no-signal"/.test(line)) { noSignal++; info("VoiceOS heard silence on its input (no-signal)"); }
        const t = line.match(/AGENT streaming ASR completed \{ transcriptLength: (\d+)/);
        if (t && recording) { transcriptLen = Number(t[1]); info(`VoiceOS agent transcript: ${transcriptLen} characters`); }
        const ti = line.match(/\[AgentInputService\] Text input: "(.{0,80})/);
        if (ti && recording) info(`VoiceOS agent text: "${ti[1]}..."`);
        if (/Executing custom MCP tool: (\S+)/.test(line)) info(`VoiceOS ran tool ${line.match(/Executing custom MCP tool: (\S+)/)[1]}`);
      }
    }
    if (recording && transcriptLen > 0) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  if (recording && transcriptLen > 0) { pass(`live round trip: phone clip -> BlackHole 2ch -> VoiceOS agent transcript (${transcriptLen} chars)`); return; }
  const why = !clipSeen ? "the server never got a clip from the phone (hold Talk, check the phone is paired with this code)"
    : !playedSeen ? "the host page never reported playing the clip (is /desk/host open with Play through = BlackHole 2ch?)"
    : !recording ? "VoiceOS never started recording on BlackHole 2ch (is pttwatch running with Accessibility allowed? VoiceOS input = BlackHole 2ch?)"
    : noSignal ? "VoiceOS recorded but heard silence (no-signal): check the host page's output is BlackHole 2ch and its noise bed is on"
    : "VoiceOS recorded but produced no agent transcript";
  fail(`live round trip timed out after ${timeoutS} s: ${why}`);
}

async function getStatus() {
  try {
    const res = await fetch(`${base}/api/desk/status`, { headers: { "x-desk-code": code }, signal: AbortSignal.timeout(2000) });
    if (res.status === 401) return { ok: false, status: 401, error: "the code was refused (401): use the code shown on /desk/host" };
    if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status}` };
    return { ok: true, body: await res.json() };
  } catch (e) {
    return { ok: false, error: `not reachable (${e.cause?.code ?? e.name})` };
  }
}

function readRange(path, start, end) {
  const fd = openSync(path, "r");
  try {
    const b = Buffer.alloc(end - start);
    const n = readSync(fd, b, 0, b.length, start);
    return b.subarray(0, n).toString("utf8");
  } finally { closeSync(fd); }
}

function readTail(path, bytes) {
  const size = statSync(path).size;
  return readRange(path, Math.max(0, size - bytes), size);
}
