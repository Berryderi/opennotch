// Desk end-to-end check on one machine: the Mac page shares a (fake) screen, the phone page pairs, a frame reaches the
// phone, a (fake-mic) voice clip goes phone -> server -> Mac, the Mac plays it and marks it played, the phone says so.
// Then the reply (extension 14:21): the host records the Mac mic after playback and posts it; the phone can fetch it.
// Plus the two security rules: session only from localhost, every call needs the code.
// With the fake-device flag Chrome hands getDisplayMedia its green test pattern, not the real screen: this proves the
// frame pipeline, not real screen capture (that is checked on the Mac, docs/DESK.md step 5).
//
// Needs Playwright installed locally, NOT committed (it is deliberately not in package.json):
//   npm i --no-save playwright
//   npm run build && OPENNOTCH_DEV_NO_HOST_KEY=1 npx next start -p 3104 -H 127.0.0.1      # or npm run dev -- -p 3104
//   (without the desktop app, the PC page only works with that variable set)
//   BASE_URL=http://localhost:3104 CHROME_PATH=/usr/bin/google-chrome node scripts/desk-e2e.mjs
// (Or PLAYWRIGHT_MODULE=/path/to/node_modules/playwright to use a copy installed elsewhere.)
//
// It sends 2 requests without the code on purpose (they must get 401). The API locks every code check for 60 s after
// 5 bad codes in a minute (429), so wait a minute between runs, or after running scripts/desk-test.mjs.
// CHROME_PATH=/path/to/chrome uses an installed Chrome instead of Playwright's own browser download (e.g. on the Mac:
// "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"; on Linux: /usr/bin/google-chrome).
// HEADLESS=1 to run without a window (screen capture is more reliable headed). Screenshots go to OUT_DIR (default: tmp).
import http from "node:http";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const BASE = (process.env.BASE_URL || "http://localhost:3104").replace(/\/$/, "");
const OUT = process.env.OUT_DIR || join(tmpdir(), "desk-e2e");
const STEP_TIMEOUT_MS = 20_000;
// The fake mic beeps without pause, so the host never hears 1.5 s of silence: its reply runs to the 15 s cap.
const REPLY_TIMEOUT_MS = 30_000;
const MAX_CLIP_BYTES = 3 * 1024 * 1024;
const HOLD_TALK_MS = 1_500; // long enough for MediaRecorder to produce a real clip

// The only page details this script relies on. If a page labels things differently, change them here.
const SEL = {
  hostEnableAudio: { role: "button", name: /enable audio/i }, // older host pages: sound needs its own click
  hostStart: { role: "button", name: /^start\b|start sharing|share again/i }, // "Start" shares the screen and turns on sound
  hostCode: /\b\d(?: ?\d){5}\b/, // the host shows the code spaced out: "1 2 3 4 5 6"
  phoneCodeInput: "input",
  phoneEnableMic: { role: "button", name: /enable the microphone/i },
  phoneTalk: { role: "button", name: /hold to talk/i },
  phoneFrame: 'img[src^="blob:"]',
  phoneHeard: /played on (your )?mac|mac heard you/i, // the phone now says "Played on your Mac"
};

let failed = 0;
const ok = (msg) => console.log(`  ok  ${msg}`);
const bad = (msg) => { failed++; console.log(`  FAIL ${msg}`); };
const check = (cond, msg) => (cond ? ok(msg) : bad(msg));

// Node's fetch will not let us fake the Host header; plain http can.
function post(path, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(path, BASE);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: "POST", headers }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

async function status(code) {
  const res = await fetch(`${BASE}/api/desk/status`, { headers: code ? { "x-desk-code": code } : {} });
  return { http: res.status, body: res.ok ? await res.json() : null };
}

async function waitFor(fn, label, timeoutMs = STEP_TIMEOUT_MS) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timed out: ${label}`);
}

async function loadPlaywright() {
  const spec = process.env.PLAYWRIGHT_MODULE ? pathToFileURL(join(process.env.PLAYWRIGHT_MODULE.replace(/^~/, process.env.HOME), "index.mjs")).href : "playwright";
  try {
    return await import(spec);
  } catch {
    console.error(`desk-e2e: cannot load Playwright from "${spec}". Run "npm i --no-save playwright" first (see the top of this file).`);
    process.exit(2);
  }
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  console.log(`desk-e2e against ${BASE} (screenshots: ${OUT})`);

  console.log("security");
  const remote = await post("/api/desk/session", { host: "mac.tailnet-example.ts.net" });
  check(remote.status === 403, `session from a non-local Host is refused (got ${remote.status}, want 403)`);
  const noCode = await status(null);
  check(noCode.http === 401, `status without the code is refused (got ${noCode.http}, want 401)`);

  const { chromium } = await loadPlaywright();
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROME_PATH || undefined,
      headless: process.env.HEADLESS === "1",
      args: [
        "--use-fake-ui-for-media-stream", // accept mic and screen prompts
        "--use-fake-device-for-media-stream", // a synthetic mic (beeps) instead of a real one
        "--auto-select-desktop-capture-source=Entire screen",
        "--autoplay-policy=no-user-gesture-required",
      ],
    });
  } catch (e) {
    bad(`cannot start the browser (set CHROME_PATH to an installed Chrome): ${String(e instanceof Error ? e.message : e).split("\n")[0]}`);
    console.log(`desk-e2e: ${failed} FAILED`);
    process.exit(1);
  }
  try {
    console.log("host (Mac) page");
    const hostCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await hostCtx.grantPermissions(["microphone"], { origin: BASE });
    const host = await hostCtx.newPage();
    host.on("pageerror", (e) => bad(`host page error: ${e.message}`));
    await host.goto(`${BASE}/desk/host`);
    await host.getByRole(SEL.hostStart.role, { name: SEL.hostStart.name }).first().click();
    const enableAudio = host.getByRole(SEL.hostEnableAudio.role, { name: SEL.hostEnableAudio.name });
    if (await enableAudio.count()) await enableAudio.first().click(); // the revamped host hides it in closed Details
    const code = await waitFor(async () => (await host.locator("body").innerText()).match(SEL.hostCode)?.[0].replace(/ /g, ""), "6-digit code on the host page");
    ok(`pairing code shown: ${code}`);
    const framed = await waitFor(async () => {
      const s = await status(code);
      return s.body?.lastFrameAt ? s.body : null;
    }, "first frame uploaded");
    ok(`frames uploading (fps ${framed.fps}, hostOnline ${framed.hostOnline})`);

    console.log("phone page (390x844)");
    const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await phoneCtx.grantPermissions(["microphone"], { origin: BASE });
    const phone = await phoneCtx.newPage();
    phone.on("pageerror", (e) => bad(`phone page error: ${e.message}`));
    await phone.goto(`${BASE}/desk`);
    await phone.locator(SEL.phoneCodeInput).first().fill(code);
    await phone.keyboard.press("Enter");
    await waitFor(async () => (await phone.locator(SEL.phoneFrame).count()) > 0, "live frame on the phone");
    ok("phone shows the Mac's screen");
    await phone.screenshot({ path: join(OUT, "phone-live.png") });

    console.log("talk: phone -> Mac");
    const before = (await status(code)).body;
    const enableMic = phone.getByRole(SEL.phoneEnableMic.role, { name: SEL.phoneEnableMic.name });
    if (await enableMic.count()) await enableMic.first().click();
    const talk = phone.getByRole(SEL.phoneTalk.role, { name: SEL.phoneTalk.name }).first();
    await talk.waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
    const box = await talk.boundingBox();
    if (!box) throw new Error("Talk button not visible");
    await phone.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await phone.mouse.down();
    await phone.waitForTimeout(HOLD_TALK_MS);
    await phone.mouse.up();
    const said = await waitFor(async () => {
      const s = (await status(code)).body;
      return s?.lastSayAt && s.lastSayAt !== before?.lastSayAt ? s : null;
    }, "clip received by the server");
    ok("clip uploaded");
    const played = await waitFor(async () => {
      const s = (await status(code)).body;
      return s?.lastPlayedAt && s.lastPlayedAt >= said.lastSayAt ? s : null;
    }, "Mac played the clip");
    ok(`Mac played it ${played.lastPlayedAt - said.lastSayAt} ms after upload`);
    await waitFor(async () => SEL.phoneHeard.test(await phone.locator("body").innerText()), '"Played on Mac" on the phone');
    ok('phone says "Played on Mac"');
    check(played.phoneOnline === true && played.hostOnline === true, "status shows host and phone online");
    await phone.screenshot({ path: join(OUT, "phone-heard.png") });

    console.log("reply: Mac mic -> phone");
    const replied = await waitFor(async () => {
      const s = (await status(code)).body;
      return s?.lastReplyAt && s.lastReplyAt >= played.lastPlayedAt ? s : null;
    }, "host posted a reply after playback", REPLY_TIMEOUT_MS);
    ok(`reply posted ${replied.lastReplyAt - played.lastPlayedAt} ms after playback ended`);
    const clipRes = await fetch(`${BASE}/api/desk/say?after=0`, { headers: { "x-desk-code": code } });
    const sayId = clipRes.headers.get("x-id");
    await clipRes.arrayBuffer();
    const reply = await fetch(`${BASE}/api/desk/reply?after=0`, { headers: { "x-desk-code": code } });
    const replyBytes = (await reply.arrayBuffer()).byteLength;
    check(reply.status === 200, `GET /api/desk/reply returns the clip (got ${reply.status})`);
    check(/^audio\//.test(reply.headers.get("content-type") || ""), `reply is audio (${reply.headers.get("content-type")})`);
    check(replyBytes > 0 && replyBytes <= MAX_CLIP_BYTES, `reply size ${replyBytes} bytes (1 B to 3 MB)`);
    check(Number(reply.headers.get("x-id")) > 0, `reply has x-id ${reply.headers.get("x-id")}`);
    check(reply.headers.get("x-say-id") === sayId, `reply answers the clip it followed (x-say-id ${reply.headers.get("x-say-id")}, clip ${sayId})`);
    const noCodeReply = await fetch(`${BASE}/api/desk/reply?after=0`);
    await noCodeReply.arrayBuffer();
    check(noCodeReply.status === 401, `reply without the code is refused (got ${noCodeReply.status})`);
    await phone.screenshot({ path: join(OUT, "phone-reply.png") });
    await host.screenshot({ path: join(OUT, "host.png") });
  } catch (e) {
    bad(e instanceof Error ? e.message : String(e));
  } finally {
    await browser.close();
  }

  console.log(failed ? `desk-e2e: ${failed} FAILED` : "desk-e2e: all passed");
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  // e.g. ECONNREFUSED: the app is not running on BASE_URL
  console.log(`  FAIL ${e instanceof Error ? e.message : String(e)} (is the app running on ${BASE}?)`);
  console.log("desk-e2e: FAILED");
  process.exit(1);
});
