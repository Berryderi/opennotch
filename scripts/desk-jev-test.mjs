// Desk jev engine e2e, against a FAKE jev bridge (no real jev, no real apps, no desktop access):
//   npm run build && npm run desk:jev-test
// Starts `next start` on 127.0.0.1:<DESK_JEV_PORT, default 3201> with JEV_BRIDGE_FILE pointing at a temp bridge.json,
// plus a fake bridge (node http on 127.0.0.1) that checks the Bearer token. Stops both when done.
import { spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const port = Number(process.env.DESK_JEV_PORT ?? 3201);
const base = `http://localhost:${port}`;
const token = randomBytes(16).toString("hex");
const assert = (cond, msg) => { if (!cond) throw new Error(`FAIL: ${msg}`); console.log(`ok - ${msg}`); };
// The desktop app's key: its window's requests carry it (req). Another program on the PC has none (bare).
const hostKey = randomBytes(32).toString("hex");
const bare = (path, { code, ...init } = {}) => fetch(`${base}${path}`, { ...init, headers: { ...(code ? { "x-desk-code": code } : {}), ...(init.headers ?? {}) } });
const req = (path, init = {}) => bare(path, { ...init, headers: { "x-opennotch-host": hostKey, ...(init.headers ?? {}) } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A tiny valid 16 kHz mono PCM16 WAV (header + 0.1 s of silence). */
function wav(samples = 1600) {
  const out = Buffer.alloc(44 + samples * 2);
  out.write("RIFF", 0); out.writeUInt32LE(36 + samples * 2, 4); out.write("WAVEfmt ", 8); out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(16000, 24); out.writeUInt32LE(32000, 28);
  out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write("data", 36); out.writeUInt32LE(samples * 2, 40);
  return out;
}

// ---- the fake jev bridge
const seen = [];
const fakeAnswer = { heard: "open notepad", replies: ["Opening Notepad."], ok: true };
const fake = createServer((request, response) => {
  const chunks = [];
  request.on("data", (c) => chunks.push(c));
  request.on("end", () => {
    seen.push({ method: request.method, url: request.url, auth: request.headers.authorization, type: request.headers["content-type"], body: Buffer.concat(chunks) });
    const reply = (status, body) => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(body)); };
    if (request.headers.authorization !== `Bearer ${token}`) return reply(401, { error: "bad token" });
    if (request.method === "GET" && request.url === "/v1/health") return reply(200, { ok: true, voiceOn: true, speechReady: true });
    if (request.method === "POST" && (request.url === "/v1/utterance" || request.url === "/v1/utterance?early=1")) return reply(200, fakeAnswer);
    if (request.method === "GET" && request.url === `/v1/late/${"a".repeat(32)}`) return reply(200, fakeAnswer);
    return reply(404, { error: "nope" });
  });
});
await new Promise((resolve) => fake.listen(0, "127.0.0.1", resolve));
const fakePort = fake.address().port;

const dir = mkdtempSync(join(tmpdir(), "desk-jev-"));
const bridgeFile = join(dir, "bridge.json");
writeFileSync(bridgeFile, JSON.stringify({ port: fakePort, token }));

// ---- the app, started with the temp bridge file
const nextBin = join(process.cwd(), "node_modules", "next", "dist", "bin", "next");
const app = spawn(process.execPath, [nextBin, "start", "-p", String(port), "-H", "127.0.0.1"], {
  env: { ...process.env, JEV_BRIDGE_FILE: bridgeFile, OPENNOTCH_HOST_KEY: hostKey },
  stdio: ["ignore", "pipe", "pipe"],
});
let appLog = "";
app.stdout.on("data", (d) => (appLog += d));
app.stderr.on("data", (d) => (appLog += d));

async function cleanup() {
  app.kill();
  fake.close();
  rmSync(dir, { recursive: true, force: true });
}

try {
  for (let i = 0; ; i++) {
    if (app.exitCode !== null) throw new Error(`next start exited (${app.exitCode}). Run npm run build first.\n${appLog}`);
    try { if ((await req("/api/desk/config")).ok) break; } catch {}
    if (i > 100) throw new Error(`next start did not come up on ${base}\n${appLog}`);
    await sleep(200);
  }

  const sess = await req("/api/desk/session?engine=jev", { method: "POST" });
  const { code } = await sess.json();
  assert(sess.status === 200 && /^\d{6}$/.test(code), "host starts a jev session -> 6-digit code");
  assert((await (await req("/api/desk/status", { code })).json()).engine === "jev", "status tells the phone the engine is jev");
  const { code: macCode } = await (await req("/api/desk/session", { method: "POST" })).json();
  assert((await (await req("/api/desk/status", { code: macCode })).json()).engine === "mac", "a plain session is the mac engine");
  const { code: jevCode } = await (await req("/api/desk/session?engine=jev", { method: "POST" })).json();

  // host -> fake bridge
  const clip = wav();
  const posted = await req("/api/desk/jev", { method: "POST", headers: { "content-type": "audio/wav" }, body: clip });
  const postedText = await posted.text();
  const hit = seen.find((s) => s.url === "/v1/utterance");
  assert(posted.status === 200 && JSON.stringify(JSON.parse(postedText)) === JSON.stringify(fakeAnswer), "host POST /api/desk/jev -> jev's status and JSON");
  assert(hit && hit.method === "POST" && hit.auth === `Bearer ${token}` && hit.type === "audio/wav" && hit.body.equals(clip), "the fake bridge got the WAV bytes with the Bearer token");
  assert(!postedText.includes(token) && !JSON.stringify([...posted.headers]).includes(token), "the token is not in the response sent to the browser");
  const health = await req("/api/desk/jev");
  const healthText = await health.text();
  assert(health.status === 200 && JSON.parse(healthText).ok === true && !healthText.includes(token), "host GET /api/desk/jev -> health passthrough, no token");

  // "?early=1" is passed on, and nothing else in the address is
  const early = async (query) => {
    await req(`/api/desk/jev${query}`, { method: "POST", headers: { "content-type": "audio/wav" }, body: clip });
    return seen.at(-1).url;
  };
  assert((await early("?early=1&extra=2")) === "/v1/utterance?early=1", "?early=1 reaches jev, other parameters don't");
  assert((await early("?early=yes&extra=2")) === "/v1/utterance", "anything but early=1 is dropped");

  // the rest of a late answer: only a well-formed id goes to jev
  assert((await (await req(`/api/desk/jev?late=${"a".repeat(32)}`)).json()).ok === true, "GET ?late=<id> -> jev's late answer");
  const asked = seen.length;
  assert((await req("/api/desk/jev?late=../health")).status === 404 && seen.length === asked, "a made-up id never reaches jev");

  // not the host
  const before = seen.length;
  const away = { "x-forwarded-for": "100.64.0.7", "tailscale-user-login": "x@y" };
  assert((await req("/api/desk/jev", { method: "POST", headers: { "content-type": "audio/wav", ...away }, body: clip })).status === 403, "POST from the tailnet (forwarded headers) -> 403");
  assert((await req("/api/desk/jev", { headers: away })).status === 403, "GET from the tailnet -> 403");
  assert((await req("/api/desk/jev", { method: "POST", headers: { "content-type": "audio/wav", origin: "https://evil.example", "sec-fetch-site": "cross-site" }, body: clip })).status === 403, "POST from another site's page -> 403");
  // the server proves to the app that it has the key (the app loads its page only then)
  const nonce = randomBytes(32).toString("hex");
  const proved = await (await bare("/api/desk/config", { headers: { "x-opennotch-prove": nonce } })).json();
  assert(proved.proof === createHmac("sha256", hostKey).update(nonce).digest("hex"), "the server proves it has the app's key, without sending it");
  assert(!("proof" in (await (await bare("/api/desk/config")).json())), "no proof unless asked");
  // another program on the PC: no key, or a wrong one
  const tap = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "confirm", expect: "q" }) };
  assert((await bare("/api/desk/session", { method: "POST" })).status === 403, "a local program without the app's key can't start a session -> 403");
  const noKey = await bare("/api/desk/session", { method: "POST" });
  assert((await noKey.json()).error === "Start a session from the OpenNotch app window on the PC.", "the 403 names the app window, not the Mac");
  assert((await bare("/api/desk/jev", { method: "POST", headers: { "content-type": "audio/wav" }, body: clip })).status === 403, "a local program can't send Jev a clip -> 403");
  assert((await bare("/api/desk/jev", tap)).status === 403, "a local program can't tap confirm -> 403");
  assert((await bare("/api/desk/jev")).status === 403, "a local program can't read Jev's health -> 403");
  assert((await bare("/api/desk/jev", { ...tap, headers: { ...tap.headers, "x-opennotch-host": "0".repeat(64) } })).status === 403, "a wrong key -> 403");
  assert((await bare("/api/desk/screens", { method: "POST", code: jevCode, headers: { "content-type": "application/json" }, body: "{}" })).status === 403, "the pairing code alone can't name the monitors -> 403");
  assert((await req("/api/desk/jev", { headers: away })).status === 403, "the key doesn't help from the tailnet -> 403");
  assert((await bare("/api/desk/status", { code: jevCode })).status === 200, "the phone's routes still need only the code");
  // an old /desk/host tab in a browser on the PC (no key, a dead code) must not lock the phone out (PR #26)
  const dead = jevCode === "000000" ? "111111" : "000000";
  const tries = [];
  for (let i = 0; i < 6; i++) tries.push((await bare("/api/desk/status", { code: dead })).status);
  assert(tries.join() === "401,401,401,401,429,429", "a local program's wrong codes lock out local programs: no endless guessing");
  assert((await bare("/api/desk/status", { code: jevCode })).status === 429, "...also with the right code, for that minute");
  assert((await bare("/api/desk/status", { code: jevCode, headers: away })).status === 200, "...but never the phone");
  assert((await req("/api/desk/status", { code: jevCode })).status === 200, "...and never the app's own window");
  assert(seen.length === before, "a refused request never reaches the bridge");

  // body checks
  assert((await req("/api/desk/jev", { method: "POST", headers: { "content-type": "audio/wav" }, body: Buffer.alloc(2 * 1024 * 1024 + 1) })).status === 413, "WAV over 2 MB -> 413");
  assert((await req("/api/desk/jev", { method: "POST", headers: { "content-type": "audio/webm" }, body: clip })).status === 415, "not audio/wav -> 415");

  // bridge off
  const off = "Jev isn't running on the PC: restart the OpenNotch app.";
  writeFileSync(bridgeFile, JSON.stringify({ port: 1, token }));
  const refused = await req("/api/desk/jev", { method: "POST", headers: { "content-type": "audio/wav" }, body: clip });
  assert(refused.status === 503 && (await refused.json()).error === off, "connection refused -> 503 with the bridge-off message");
  unlinkSync(bridgeFile);
  const missing = await req("/api/desk/jev", { method: "POST", headers: { "content-type": "audio/wav" }, body: clip });
  assert(missing.status === 503 && (await missing.json()).error === off, "bridge file missing -> 503 with the bridge-off message");
  assert((await req("/api/desk/jev")).status === 503, "GET with the bridge file missing -> 503");
  writeFileSync(bridgeFile, JSON.stringify({ port: fakePort, token }));
  assert((await req("/api/desk/jev")).status === 200, "bridge file back -> 200 again (read on every request)");

  // text reply: host posts, phone long-polls and gets JSON with the same headers
  const clipRes = await req("/api/desk/say", { code: jevCode, method: "POST", headers: { "content-type": "audio/webm" }, body: Buffer.alloc(2000, 5) });
  const { id: sayId } = await clipRes.json();
  const phoneWait = req("/api/desk/reply?after=0", { code: jevCode });
  await sleep(300);
  const textReply = await req("/api/desk/reply", { code: jevCode, method: "POST", headers: { "content-type": "application/json", "x-say-id": String(sayId) }, body: JSON.stringify({ text: "Opening Notepad. éè" }) });
  const { id: replyId } = await textReply.json();
  const got = await phoneWait;
  const gotJson = await got.json();
  assert(textReply.status === 200 && replyId >= 1, `host posts a text reply -> {id: ${replyId}}`);
  assert(got.status === 200 && got.headers.get("content-type")?.startsWith("application/json") && got.headers.get("x-id") === String(replyId) && got.headers.get("x-say-id") === String(sayId) && got.headers.get("cache-control") === "no-store", "phone GET -> application/json with x-id, x-say-id, no-store");
  assert(gotJson.text === "Opening Notepad. éè", "phone got the text as {text}");
  const bad = (body, type = "application/json") => req("/api/desk/reply", { code: jevCode, method: "POST", headers: { "content-type": type }, body });
  assert((await bad(JSON.stringify({ text: "   " }))).status === 400, "empty text -> 400");
  assert((await bad("not json")).status === 400, "body that is not JSON -> 400");
  assert((await bad(JSON.stringify({ text: "x".repeat(4096) }))).status === 413, "reply over 4 KB -> 413");
  assert((await req("/api/desk/reply", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "hi" }) })).status === 401, "text reply without the code -> 401");
  const audio = await req("/api/desk/reply", { code: jevCode, method: "POST", headers: { "content-type": "audio/webm", "x-say-id": String(sayId) }, body: Buffer.alloc(900, 3) });
  const { id: audioId } = await audio.json();
  const audioGet = await req(`/api/desk/reply?after=${replyId}`, { code: jevCode });
  assert(audio.status === 200 && audioGet.headers.get("content-type") === "audio/webm" && audioGet.headers.get("x-id") === String(audioId) && (await audioGet.arrayBuffer()).byteLength === 900, "an audio reply still comes back as audio");
  console.log("ALL OK");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await cleanup();
}
