// Desk API test (contract: notes/briefs/desk-lock.md), against a running Next server:
//   npm run build && OPENNOTCH_DEV_NO_HOST_KEY=1 npx next start -p 3101 -H 127.0.0.1   then   BASE_URL=http://localhost:3101 node scripts/desk-test.mjs
// (the variable lets a server without the desktop app's key treat this script as the PC)
// Runs the wrong-code lockout LAST (it locks code checks for 60 s; a new session clears it).
const base = process.env.BASE_URL ?? "http://localhost:3101";
const assert = (cond, msg) => { if (!cond) throw new Error(`FAIL: ${msg}`); console.log(`ok - ${msg}`); };
const req = (path, { code, ...init } = {}) => fetch(`${base}${path}`, { ...init, headers: { ...(code ? { "x-desk-code": code } : {}), ...(init.headers ?? {}) } });
const jpeg = (n) => new Uint8Array(n).fill(0xff);

const sess = await req("/api/desk/session", { method: "POST" });
assert(sess.status === 200 && /^\d{6}$/.test((await sess.json()).code), "session from localhost (no browser headers) -> 6-digit code");
assert((await req("/api/desk/session", { method: "POST", headers: { "x-forwarded-for": "100.64.0.7", "tailscale-user-login": "x@y" } })).status === 403, "session over the tailnet (forwarded headers) -> 403");
assert((await req("/api/desk/session", { method: "POST", headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" } })).status === 403, "session from another site's page (CSRF) -> 403");
assert((await req("/api/desk/session", { method: "POST", headers: { origin: "https://evil.example" } })).status === 403, "session with a foreign Origin -> 403");
const own = await req("/api/desk/session", { method: "POST", headers: { origin: new URL(base).origin, "sec-fetch-site": "same-origin" } });
const { code } = await own.json();
assert(own.status === 200 && /^\d{6}$/.test(code), "session from the app's own page (same-origin) -> 200");

assert((await req("/api/desk/status")).status === 401, "no code -> 401");
assert((await req("/api/desk/status", { code: "000000" === code ? "111111" : "000000" })).status === 401, "wrong code -> 401");
assert((await req(`/api/desk/status?code=${code}`)).status === 401, "a valid pairing code in ?code= is refused");
const cfg = await (await req("/api/desk/config")).json();
assert("phoneUrl" in cfg, `config needs no code -> {phoneUrl: ${JSON.stringify(cfg.phoneUrl)}}`);

// Frames: a waiting phone gets the frame the moment the host posts it.
const t0 = Date.now();
const waiting = req("/api/desk/frame?after=0", { code });
await new Promise((r) => setTimeout(r, 300));
const posted = await req("/api/desk/frame", { code, method: "POST", headers: { "content-type": "image/jpeg" }, body: jpeg(50_000) });
const { seq } = await posted.json();
const got = await waiting;
const gotBytes = new Uint8Array(await got.arrayBuffer());
assert(posted.status === 200 && seq >= 1, `post frame -> {seq: ${seq}}`);
assert(got.status === 200 && got.headers.get("x-seq") === String(seq) && got.headers.get("content-type") === "image/jpeg" && got.headers.get("cache-control") === "no-store" && gotBytes.length === 50_000, `long-poll frame woke with it (${Date.now() - t0} ms), x-seq, image/jpeg, no-store`);
const t1 = Date.now();
const none = await req(`/api/desk/frame?after=${seq}`, { code });
const waited = Date.now() - t1;
assert(none.status === 204 && waited >= 4500 && waited < 7000, `no newer frame -> 204 after ${waited} ms (<= 5 s)`);
assert((await req("/api/desk/frame", { code, method: "POST", headers: { "content-type": "image/jpeg" }, body: jpeg(600 * 1024 + 1) })).status === 413, "frame over 600 KB -> 413");
assert((await req("/api/desk/frame", { code, method: "POST", headers: { "content-type": "image/png" }, body: jpeg(10) })).status === 415, "frame that is not image/jpeg -> 415");

// The desktop app pauses capture with no phone, so its cached frame can be hours old: never sent as if it were live.
const screens = [{ label: "Monitor 1", width: 1920, height: 1080 }];
await req("/api/desk/screens", { code, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ screens }) });
const putFrame = async () => String((await (await req("/api/desk/frame", { code, method: "POST", headers: { "content-type": "image/jpeg" }, body: jpeg(1000) })).json()).seq);
const cachedSeq = await putFrame();
const fresh = await req("/api/desk/frame?after=0", { code });
assert(fresh.headers.get("x-seq") === cachedSeq, "a frame just sent is served at once");
await new Promise((r) => setTimeout(r, 3500));
const joining = req("/api/desk/frame?after=0", { code });
const returning = req(`/api/desk/frame?after=${Number(cachedSeq) - 1}`, { code });
const watching = req(`/api/desk/frame?after=${cachedSeq}`, { code });
await new Promise((r) => setTimeout(r, 300));
const nextSeq = await putFrame();
assert((await joining).headers.get("x-seq") === nextSeq, "a joining phone skips the old cached frame");
assert((await returning).headers.get("x-seq") === nextSeq, "a returning phone with an older `after` skips it too");
assert((await watching).headers.get("x-seq") === nextSeq, "a watching phone's long-poll gets the next frame at once");

// Say: a waiting host gets the phone's clip with its original type; played -> status.
const hostWait = req("/api/desk/say?after=0", { code });
await new Promise((r) => setTimeout(r, 300));
const said = await req("/api/desk/say", { code, method: "POST", headers: { "content-type": "audio/mp4" }, body: new Uint8Array(20_000).fill(7) });
const { id } = await said.json();
const clip = await hostWait;
const clipBytes = new Uint8Array(await clip.arrayBuffer());
assert(said.status === 200 && id >= 1, `post say clip -> {id: ${id}}`);
assert(clip.status === 200 && clip.headers.get("x-id") === String(id) && clip.headers.get("content-type") === "audio/mp4" && clipBytes.length === 20_000, "host long-poll got the clip, x-id, original audio/mp4");
assert((await req("/api/desk/say", { code, method: "POST", headers: { "content-type": "audio/webm" }, body: new Uint8Array(3 * 1024 * 1024 + 1) })).status === 413, "clip over 3 MB -> 413");
const before = await (await req("/api/desk/status", { code })).json();
assert(before.lastPlayedAt === null && before.lastSayAt !== null, "status before playback: lastSayAt set, lastPlayedAt null");
const played = await req("/api/desk/played", { code, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id }) });
assert(played.status === 200 && (await played.json()).ok === true, "played {id} -> {ok:true}");
const st = await (await req("/api/desk/status", { code })).json();
assert(st.lastPlayedAt >= st.lastSayAt && st.hostOnline && st.phoneOnline && st.lastFrameAt !== null, `status: played, host+phone online, fps ${st.fps}`);
assert((await req("/api/desk/played", { code, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: 9999 }) })).status === 404, "played for an unknown clip -> 404");

// Reply (extension 14:21): the host sends VoiceOS's answer for clip `id`; a waiting phone gets it with x-say-id.
assert(st.lastReplyAt === null, "status before any reply: lastReplyAt null");
const phoneWait = req("/api/desk/reply?after=0", { code });
await new Promise((r) => setTimeout(r, 300));
const rep = await req("/api/desk/reply", { code, method: "POST", headers: { "content-type": "audio/webm", "x-say-id": String(id) }, body: new Uint8Array(15_000).fill(3) });
const { id: replyId } = await rep.json();
const heard = await phoneWait;
const heardBytes = new Uint8Array(await heard.arrayBuffer());
assert(rep.status === 200 && replyId >= 1, `post reply for clip ${id} -> {id: ${replyId}}`);
assert(heard.status === 200 && heard.headers.get("x-id") === String(replyId) && heard.headers.get("x-say-id") === String(id) && heard.headers.get("content-type") === "audio/webm" && heardBytes.length === 15_000, "phone long-poll got the reply: x-id, x-say-id, original audio/webm");
const rep2 = await (await req("/api/desk/reply", { code, method: "POST", headers: { "content-type": "audio/mp4" }, body: new Uint8Array(10).fill(1) })).json();
const latest = await req(`/api/desk/reply?after=${replyId}`, { code });
await latest.arrayBuffer();
assert(latest.headers.get("x-id") === String(rep2.id) && latest.headers.get("x-say-id") === String(id), "reply without x-say-id answers the clip that played last");
const t2 = Date.now();
const noReply = await req(`/api/desk/reply?after=${rep2.id}`, { code });
assert(noReply.status === 204 && Date.now() - t2 >= 24_000, `no newer reply -> 204 after ${Date.now() - t2} ms (<= 25 s)`);
assert((await req("/api/desk/reply", { code, method: "POST", headers: { "content-type": "audio/webm", "x-say-id": "abc" }, body: new Uint8Array(10) })).status === 400, "bad x-say-id -> 400");
assert((await req("/api/desk/reply", { code, method: "POST", headers: { "content-type": "audio/webm" }, body: new Uint8Array(3 * 1024 * 1024 + 1) })).status === 413, "reply over 3 MB -> 413");
assert((await req("/api/desk/reply?after=0")).status === 401, "reply without the code -> 401");

// #29: a tapped card answer names the card's reply id; the server takes it only if the word answers that card, and
// hands the host {text, expect: that card's exact question}. A text reply may carry a card, kept only when valid.
const ask = "Close the window of the Store app “Calculator”. Say confirm, or no";
const carded = await req("/api/desk/reply", { code, method: "POST", headers: { "content-type": "application/json", "x-say-id": String(id) }, body: JSON.stringify({ text: ask, card: { kind: "confirm", title: "Close Calculator?", no: "no" } }) });
const cardId = (await carded.json()).id;
const cardGot = await (await req(`/api/desk/reply?after=${cardId - 1}`, { code })).json();
assert(cardGot.text === ask && cardGot.card?.kind === "confirm" && cardGot.card.title === "Close Calculator?" && cardGot.card.no === "no", "text reply keeps a valid card");
const tapJson = (body) => ({ code, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const tapped = await req("/api/desk/say", tapJson({ text: "confirm", replyId: cardId }));
const tapId = (await tapped.json()).id;
assert(tapped.status === 200 && tapId > id, `tapped "confirm" on card ${cardId} -> {id: ${tapId}}`);
const tapClip = await req(`/api/desk/say?after=${tapId - 1}`, { code });
const tapBody = await tapClip.json();
assert(tapClip.headers.get("content-type") === "application/json" && tapBody.text === "confirm" && tapBody.expect === ask, "host gets {text: confirm, expect: the card's exact question}");
for (const bad of ["delete everything", "yes", "10", ""]) assert((await req("/api/desk/say", tapJson({ text: bad, replyId: cardId }))).status === 400, `tapped answer ${JSON.stringify(bad)} -> 400`);
assert((await req("/api/desk/say", tapJson({ text: "confirm" }))).status === 400, "tap without the card's reply id -> 400");
const pressed = await req("/api/desk/say", tapJson({ text: "stop", stops: tapId }));
assert(pressed.status === 200, "the Stop button needs no card -> 200");
const pressedId = (await pressed.json()).id;
const pressedBody = await (await req(`/api/desk/say?after=${pressedId - 1}`, { code })).json();
assert(pressedBody.text === "stop" && pressedBody.stops === tapId, "the host gets {text: stop, stops}");
for (const bad of [{ text: "stop" }, { text: "stop", stops: 0 }, { text: "stop", stops: "1" }, { text: "confirm", stops: tapId }, { text: "no", stops: tapId }]) assert((await req("/api/desk/say", tapJson(bad))).status === 400, `no card, not the Stop button: ${JSON.stringify(bad)} -> 400`);
assert((await req("/api/desk/say", tapJson({ text: "stop", replyId: cardId }))).status === 409, "a word that doesn't answer that card -> 409");
assert((await req("/api/desk/say", tapJson({ text: "confirm", replyId: 9999 }))).status === 409, "a card that isn't there -> 409");
assert((await req("/api/desk/say", tapJson({ text: "confirm", replyId: 1 }))).status === 409, "a reply without a card -> 409");
const junkCard = await req("/api/desk/reply", { code, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "hi", card: { kind: "html", body: "<b>" } }) });
const junkId = (await junkCard.json()).id;
const junkGot = await (await req(`/api/desk/reply?after=${junkId - 1}`, { code })).json();
assert(junkCard.status === 200 && junkGot.text === "hi" && !("card" in junkGot), "an invalid card is dropped, the text still goes");
const st2 = await (await req("/api/desk/status", { code })).json();
assert(st2.lastReplyAt >= st2.lastPlayedAt, "status: lastReplyAt set after the reply");

// A new session replaces the old one: the old code stops working.
const { code: code2 } = await (await req("/api/desk/session", { method: "POST" })).json();
assert((await req("/api/desk/status", { code })).status === 401 && (await req("/api/desk/status", { code: code2 })).status === 200, "new session -> old code 401, new code 200");

// fps: frames posted in the last 2 s.
for (let i = 0; i < 4; i++) await req("/api/desk/frame", { code: code2, method: "POST", headers: { "content-type": "image/jpeg" }, body: jpeg(1000) });
const fps = (await (await req("/api/desk/status", { code: code2 })).json()).fps;
assert(fps >= 1.5, `4 quick frames -> fps ${fps}`);

// Lockout: 5 wrong codes in a minute from the tailnet -> 429 for every tailnet request (even the right code) for 60 s.
// A fresh session starts the count at zero. Wrong codes from the PC itself (a stale OpenNotch window still polling
// with a replaced code) never count and the PC is never locked out: anyone at the PC can make a new code anyway.
const tailnet = { "x-forwarded-for": "100.64.0.9" };
const { code: code2b } = await (await req("/api/desk/session", { method: "POST" })).json();
const wrong = code2b === "000000" ? "111111" : "000000";
const local = [];
for (let i = 0; i < 12; i++) local.push((await req("/api/desk/status", { code: wrong })).status);
assert(local.every((s) => s === 401), `12 wrong codes from the PC -> ${local.join(",")} (never 429)`);
assert((await req("/api/desk/status", { code: code2b, headers: tailnet })).status === 200, "after the PC's wrong codes, the phone's right code still works");
const codes = [];
for (let i = 0; i < 5; i++) codes.push((await req("/api/desk/status", { code: wrong, headers: tailnet })).status);
assert(codes.slice(0, 4).every((s) => s === 401) && codes[4] === 429, `5 wrong codes from the tailnet -> ${codes.join(",")}`);
assert((await req("/api/desk/status", { code: code2b, headers: tailnet })).status === 429, "locked: even the right code from the tailnet -> 429");
assert((await req("/api/desk/status", { code: code2b })).status === 200, "locked by a tailnet guesser: the PC's own right code still works");
const { code: code3 } = await (await req("/api/desk/session", { method: "POST" })).json();
assert((await req("/api/desk/status", { code: code3, headers: tailnet })).status === 200, "a new session on the Mac clears the lockout");

// Anything but six ASCII digits is a wrong try like any other: refused, counted, never an error.
const odd = ["١٢٣٤٥٦", "１２３４５６", "ééé123", "12345", "1234567"];
const oddStatus = [];
// Fetch headers take byte strings. Send the UTF-8 bytes of the non-ASCII digits.
for (const c of odd) oddStatus.push((await req("/api/desk/status", { code: Buffer.from(c).toString("latin1"), headers: tailnet })).status);
assert(oddStatus.join() === "401,401,401,401,429", `non-ASCII and wrong-length codes from the tailnet -> ${oddStatus.join(",")} (counted, never 500)`);
await req("/api/desk/session", { method: "POST" });

await stayPaired();
console.log("ALL OK");

// ---- Stay paired: a phone pairs once and reconnects without a code. Runs its OWN `next start` (the same build) on
// PAIR_PORT (default 3107) with a temporary DESK_DATA_DIR, so it can restart the server and read everything it logs.
async function stayPaired() {
  const { spawn } = await import("node:child_process");
  const { createHash } = await import("node:crypto");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const port = Number(process.env.PAIR_PORT ?? 3107);
  const pbase = `http://127.0.0.1:${port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "desk-pair-"));
  const devicesFile = path.join(dir, "devices.json");
  const { fileURLToPath } = await import("node:url");
  const nextBin = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "node_modules", "next", "dist", "bin", "next");
  let logs = "";
  let server = null;
  const start = async (extraEnv = {}) => {
    // These servers have no desktop app: the developer opt-in lets this script be "the PC", unless a step says otherwise.
    const env = { ...process.env, DESK_DATA_DIR: dir, OPENNOTCH_DEV_NO_HOST_KEY: "1", ...extraEnv };
    if (!extraEnv.OPENNOTCH_HOST_KEY) delete env.OPENNOTCH_HOST_KEY;
    server = spawn(process.execPath, [nextBin, "start", "-p", String(port), "-H", "127.0.0.1"], { env, stdio: ["ignore", "pipe", "pipe"] });
    server.stdout.on("data", (d) => (logs += d));
    server.stderr.on("data", (d) => (logs += d));
    const until = Date.now() + 30_000;
    let last = "";
    while (Date.now() < until) {
      try {
        const res = await fetch(`${pbase}/api/desk/config`);
        if (res.ok) return;
        last = `HTTP ${res.status}`;
      } catch (error) {
        last = error.cause?.code ?? error.message;
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`FAIL: the pairing test server did not start on ${pbase} (last: ${last}; exit ${server.exitCode}/${server.signalCode}). Its output ended:\n${logs.slice(-1500)}`);
  };
  // `child`, not `server`: the forced kill must only ever hit the one being stopped. It used to read `server` 5 s later,
  // and a child ended by a signal keeps exitCode null, so it SIGKILLed whatever had been started since (ECONNRESET,
  // anywhere in the next 5 s). The next stop() then waited for an "exit" that had already fired: no error, just
  // "unsettled top-level await".
  const stop = () => new Promise((resolve) => {
    const child = server;
    if (!child || child.exitCode !== null || child.signalCode !== null) return resolve();
    const force = setTimeout(() => child.kill("SIGKILL"), 5_000); // open long-polls delay a graceful stop
    force.unref();
    child.once("exit", () => {
      clearTimeout(force);
      resolve();
    });
    child.kill("SIGTERM");
  });
  const COOKIE = "__Host-opennotch-device";
  const tailnetH = { "x-forwarded-for": "100.64.0.9", "tailscale-user-login": "phone@example.com" };
  const sameOrigin = { "sec-fetch-site": "same-origin" };
  // A phone request: its cookie + the custom header, from our own page (Sec-Fetch-Site), through the tailnet by default.
  const preq = (p, { token, code, device = !!token, tailnet = true, headers = {}, ...init } = {}) =>
    fetch(`${pbase}${p}`, {
      ...init,
      headers: {
        ...(tailnet ? tailnetH : {}),
        ...(device ? { "x-opennotch-device": "1", ...sameOrigin } : {}),
        ...(token ? { cookie: `${COOKIE}=${token}` } : {}),
        ...(code ? { "x-desk-code": code } : {}),
        ...headers,
      },
    });
  const newCode = async () => (await (await fetch(`${pbase}/api/desk/session`, { method: "POST" })).json()).code;
  const pairWith = async (c, name) => {
    const res = await preq("/api/desk/pair", { code: c, method: "POST", headers: { ...sameOrigin, "content-type": "application/json" }, body: JSON.stringify(name ? { name } : {}) });
    const text = await res.text();
    const cookie = res.headers.getSetCookie()[0] ?? "";
    const token = cookie.startsWith(`${COOKIE}=`) ? cookie.slice(COOKIE.length + 1).split(";")[0] : null;
    return { res, text, cookie, token };
  };
  /** The pairing code the PC page shows now (it changes after every pairing). `pc`: the PC's own session code. */
  const shown = async (pc, extra = {}) => (await (await fetch(`${pbase}/api/desk/status`, { headers: { "x-desk-code": pc, ...extra } })).json()).pairCode;
  const clears = (res) => res.headers.getSetCookie().some((c) => c.startsWith(`${COOKIE}=;`) && /Max-Age=0/.test(c));
  const reasonOf = async (res) => (await res.json().catch(() => ({}))).reason;
  const secretOf = (token) => token.split(".")[1];
  const randomToken = (id) => `${id ?? Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex")}.${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")}`;

  console.log(`stay paired (own server ${pbase}, DESK_DATA_DIR ${dir})`);
  try {
    await start();
    let pcode = await newCode();

    // 1. Pair with the right code: the cookie and its flags; the body never holds the token.
    const one = await pairWith(pcode, "Test phone 1");
    assert(one.res.status === 200 && one.token, "pair with the right code -> 200 + a device cookie");
    assert(/; Path=\/;/.test(one.cookie) && /; Secure/.test(one.cookie) && /; HttpOnly/.test(one.cookie) && /; SameSite=Strict/.test(one.cookie) && /; Max-Age=7776000/.test(one.cookie) && !/Domain=/i.test(one.cookie), `cookie: __Host-, Path=/, Secure, HttpOnly, SameSite=Strict, Max-Age 90 days, no Domain`);
    const body1 = JSON.parse(one.text);
    assert(!one.text.includes(secretOf(one.token)) && Object.keys(body1).sort().join() === "device,pcName" && body1.device.name === "Test phone 1", "pair body is {device: {id, name}, pcName}, no token");
    assert(/^[0-9a-f]{32}\.[A-Za-z0-9_-]{43}$/.test(one.token), "token = 16-byte hex id . 32-byte base64url secret");
    assert((await pairWith(pcode === "000000" ? "111111" : "000000")).res.status === 401, "pair with a wrong code -> 401");

    // 2. Cookie + header -> 200; without the header, or from another site -> refused. No token in any URL.
    const st1 = await preq("/api/desk/status", { token: one.token });
    const st1b = await st1.json();
    assert(st1.status === 200 && typeof st1b.pcName === "string" && st1b.device?.id === body1.device.id, `cookie + x-opennotch-device -> status 200, pcName "${st1b.pcName}", its device`);
    assert((await preq("/api/desk/status", { token: one.token, device: false, tailnet: false })).status === 401, "cookie without x-opennotch-device -> 401");
    assert((await preq("/api/desk/status", { token: one.token, headers: { "sec-fetch-site": "cross-site" } })).status === 403, "cookie + header from another site (Sec-Fetch-Site cross-site) -> 403");
    assert((await preq("/api/desk/status", { token: one.token, headers: { "sec-fetch-site": "same-site" } })).status === 403, "... from a sibling site (same-site) -> 403");
    assert((await preq("/api/desk/status", { token: one.token, device: false, headers: { "x-opennotch-device": "1", origin: "https://evil.example" } })).status === 403, "... an old browser with a foreign Origin -> 403");
    const noCookie = await preq("/api/desk/status", { device: true });
    assert(noCookie.status === 401 && (await reasonOf(noCookie)) === "unknown", "header but no cookie (never paired) -> 401 reason unknown");
    assert((await preq(`/api/desk/status?code=${encodeURIComponent(one.token)}`, { tailnet: false })).status === 401, "a token in ?code= is never accepted");

    // internal-note (b): a pairing code pairs one phone. The PC page shows the next one; its own session keeps working.
    const next = await shown(pcode);
    assert(/^\d{6}$/.test(next) && next !== pcode, "after a phone pairs, the PC is given a new pairing code");
    assert((await pairWith(pcode, "Second try")).res.status === 401, "the used code pairs nobody else -> 401");
    assert((await preq("/api/desk/status", { code: pcode })).status === 401, "the used code from the tailnet -> 401");
    const away = await preq("/api/desk/status", { code: next });
    assert(away.status === 200 && !("pairCode" in (await away.json())), "the new code works from the tailnet, and is never sent there");
    assert(!("pairCode" in (await (await preq("/api/desk/status", { token: one.token })).json())), "a paired phone is never sent the pairing code");
    assert((await fetch(`${pbase}/api/desk/status`, { headers: { "x-desk-code": pcode } })).status === 200, "the PC's own page keeps working with its session code");
    assert((await fetch(`${pbase}/api/desk/pair`, { method: "POST", headers: { "x-desk-code": pcode } })).status === 401, "... but that session code pairs nobody, even from the PC");
    // A code-only request already waiting from the tailnet ends when the code is used up; the PC's own keeps waiting.
    const strangerWait = preq("/api/desk/frame?after=999999", { code: next });
    const pcWait = fetch(`${pbase}/api/desk/frame?after=999999`, { headers: { "x-desk-code": pcode } });
    await new Promise((r) => setTimeout(r, 400));
    const tStale = Date.now();
    const two = await pairWith(next, "");
    assert(two.res.status === 200 && two.token && two.token !== one.token, `a second phone pairs with the new code (named "${JSON.parse(two.text).device.name}" from its browser)`);
    const strangerEnded = await strangerWait;
    assert(strangerEnded.status === 401 && Date.now() - tStale < 2_000, `a tailnet long-poll on the used code ended at once (${Date.now() - tStale} ms) with 401`);
    assert((await pcWait).status === 204, "the PC's long-poll was not cut off");

    pcode = await newCode(); // a fresh lockout count: the codes refused above are not part of what follows
    // internal-note (a): only the Tailscale account that paired a phone can use it.
    const other = await preq("/api/desk/status", { token: one.token, headers: { "tailscale-user-login": "someone@else.com" } });
    assert(other.status === 401, "a paired phone's cookie from another Tailscale account -> 401");
    assert(other.headers.getSetCookie().length === 0, "... and the phone keeps its cookie, so a passing header fault doesn't unpair it");
    const badSecret = await preq("/api/desk/status", { token: randomToken(one.token.split(".")[0]) });
    assert(badSecret.status === 401 && clears(badSecret), "a wrong secret still gets the cookie cleared");
    assert((await preq("/api/desk/status", { token: one.token, tailnet: false, headers: { "x-forwarded-for": "100.64.0.9" } })).status === 401, "... and with no account at all -> 401");
    assert((await preq("/api/desk/status", { token: one.token })).status === 200, "... while the account that paired it still works");
    const tagged = await fetch(`${pbase}/api/desk/pair`, { method: "POST", headers: { "x-forwarded-for": "100.64.0.11", "x-desk-code": await shown(pcode), "content-type": "application/json" }, body: JSON.stringify({ name: "Tagged" }) });
    const taggedToken = (tagged.headers.getSetCookie()[0] ?? "").split(";")[0].split("=")[1];
    const asTagged = (login) => preq("/api/desk/status", { token: taggedToken, tailnet: false, headers: { "x-forwarded-for": "100.64.0.11", ...(login ? { "tailscale-user-login": login } : {}) } });
    assert(tagged.status === 200 && (await asTagged()).status === 200, "a device with no account (tagged) can pair and use it");
    assert((await asTagged("phone@example.com")).status === 401, "... but its cookie is refused from any account");
    await fetch(`${pbase}/api/desk/devices?id=${(await tagged.json()).device.id}`, { method: "DELETE" });

    // Review finding 5: no body and no content-type is "nothing", not 415. Raw socket: fetch would add a length.
    const net = await import("node:net");
    const bare = await new Promise((resolve, reject) => {
      let got = "";
      shown(pcode).then((c) => {
        const s = net.connect(port, "127.0.0.1", () => s.write(`POST /api/desk/pair HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nx-desk-code: ${c}\r\nConnection: close\r\n\r\n`));
        s.on("data", (d) => (got += d));
        s.on("end", () => resolve(got));
        s.on("error", reject);
      }, reject);
    });
    assert(bare.startsWith("HTTP/1.1 200") && /set-cookie: __Host-opennotch-device=/i.test(bare), `pair with no body and no content-type -> ${bare.split("\r\n")[0]}`);
    const bareId = JSON.parse(bare.slice(bare.indexOf("{"), bare.lastIndexOf("}") + 1)).device.id;
    await fetch(`${pbase}/api/desk/devices?id=${bareId}`, { method: "DELETE" });

    // 3. The token works across a server restart.
    await stop();
    await start();
    assert((await preq("/api/desk/status", { token: one.token })).status === 200, "after a server restart (same DESK_DATA_DIR) the phone is still paired: 200, no code");
    pcode = await newCode();

    // 4. A removed phone is refused at once, including a long-poll that was already waiting; the 401 clears the cookie.
    const t0 = Date.now();
    const waiting = preq("/api/desk/frame?after=999999", { token: two.token });
    await new Promise((r) => setTimeout(r, 400));
    const forgot = await preq("/api/desk/forget", { token: two.token, method: "POST" });
    assert(forgot.status === 200 && clears(forgot), "Forget this PC -> 200 and the cookie cleared");
    const ended = await waiting;
    const endedMs = Date.now() - t0;
    assert(ended.status === 401 && clears(ended) && (await reasonOf(ended)) === "removed" && endedMs < 2_000, `its waiting frame long-poll ended at once (${endedMs} ms) with 401 removed + cookie cleared`);
    const after = await preq("/api/desk/status", { token: two.token });
    assert(after.status === 401 && clears(after) && (await reasonOf(after)) === "removed", "the removed phone's next request -> 401 reason removed + cookie cleared");
    assert((await preq("/api/desk/status", { token: one.token })).status === 200, "the other phone is not affected");

    // 5. Lockout. Wrong tokens from the PC never count; a removed phone polling never counts.
    const fromPc = [];
    for (let i = 0; i < 12; i++) fromPc.push((await preq("/api/desk/status", { token: randomToken(), tailnet: false })).status);
    assert(fromPc.every((s) => s === 401), `12 wrong tokens from the PC -> ${fromPc.join(",")} (never 429)`);
    const removedPolls = [];
    for (let i = 0; i < 12; i++) removedPolls.push((await preq("/api/desk/status", { token: two.token })).status);
    assert(removedPolls.every((s) => s === 401), `12 polls from the removed phone over the tailnet -> ${removedPolls.join(",")} (never 429)`);
    assert((await preq("/api/desk/status", { code: await shown(pcode) })).status === 200, "after those, the right code from the tailnet still works (nothing counted)");
    // internal-note (c): wrong pairings from the tailnet never count toward "too many wrong codes".
    const forged = [];
    for (let i = 0; i < 4; i++) {
      forged.push((await preq("/api/desk/status", { token: randomToken() })).status); // unknown id
      forged.push((await preq("/api/desk/status", { token: randomToken(one.token.split(".")[0]) })).status); // known id, wrong secret
      forged.push((await preq("/api/desk/status", { token: "not-a-token" })).status); // malformed
    }
    assert(forged.every((s) => s === 401), `12 wrong pairings from the tailnet -> ${forged.join(",")} (never 429)`);
    const current = await shown(pcode);
    assert((await preq("/api/desk/status", { code: current })).status === 200, "... and the right code still works");
    const wrongCode = ["000000", "111111", "222222"].find((c) => c !== pcode && c !== current);
    const guesses = [];
    for (let i = 0; i < 5; i++) guesses.push((await preq("/api/desk/status", { code: wrongCode })).status);
    assert(guesses.slice(0, 4).every((s) => s === 401) && guesses[4] === 429, `5 wrong codes from the tailnet -> ${guesses.join(",")}`);
    assert((await preq("/api/desk/status", { code: current })).status === 429, "locked: the right code from the tailnet -> 429");
    assert((await preq("/api/desk/status", { token: randomToken() })).status === 429, "locked: a wrong pairing -> 429");
    assert((await preq("/api/desk/status", { token: one.token })).status === 200, "locked: a VALID token still works (200)");
    assert((await pairWith(current)).res.status === 429, "locked: pairing (a code check) -> 429");
    pcode = await newCode();
    assert((await preq("/api/desk/status", { code: pcode })).status === 200, "a new session on the PC clears the lockout");

    // 8. The PC's list: "New code" keeps phones; Remove is instant (long-poll too); 11th phone -> 409; PC only.
    const local = (p, init = {}) => fetch(`${pbase}${p}`, init);
    pcode = await newCode();
    assert((await preq("/api/desk/status", { token: one.token })).status === 200, '"New code" on the PC does not unpair phones');
    for (const h of [tailnetH, { origin: "https://evil.example", "sec-fetch-site": "cross-site" }]) {
      assert((await local("/api/desk/devices", { headers: h })).status === 403 && (await local("/api/desk/devices?all=1", { method: "DELETE", headers: h })).status === 403, `devices list/remove from ${h.origin ? "another site's page" : "the tailnet"} -> 403`);
    }
    const listed = await (await local("/api/desk/devices")).json();
    assert(listed.persistent === true && listed.devices.length === 1 && listed.devices[0].id === body1.device.id && listed.devices[0].online === true && !JSON.stringify(listed).includes(secretOf(one.token)) && !("hash" in listed.devices[0]), "GET devices (PC): the paired phone, online, persistent, no token or hash");
    const three = await pairWith(await shown(pcode), "Test phone 3");
    const id3 = JSON.parse(three.text).device.id;
    const t1 = Date.now();
    const waiting3 = preq("/api/desk/reply?after=999999", { token: three.token });
    await new Promise((r) => setTimeout(r, 400));
    assert((await local(`/api/desk/devices?id=${id3}`, { method: "DELETE" })).status === 200, "Remove on the PC -> 200");
    const ended3 = await waiting3;
    assert(ended3.status === 401 && clears(ended3) && Date.now() - t1 < 2_000, `the removed phone's waiting reply long-poll ended at once (${Date.now() - t1} ms) with 401`);
    assert((await preq("/api/desk/status", { token: three.token })).status === 401, "the removed phone is refused at once");
    assert((await local(`/api/desk/devices?id=${id3}`, { method: "DELETE" })).status === 404, "removing it again -> 404");
    const extra = [];
    for (let i = 0; i < 9; i++) extra.push(await pairWith(await shown(pcode), `Extra ${i}`));
    assert(extra.every((x) => x.res.status === 200), "phones 2-10 pair");
    const eleventh = await pairWith(await shown(pcode), "Eleven");
    assert(eleventh.res.status === 409 && !eleventh.token, "an 11th phone -> 409, no cookie");
    const all = await (await local("/api/desk/devices?all=1", { method: "DELETE" })).json();
    assert(all.removed === 10 && (await preq("/api/desk/status", { token: one.token })).status === 401 && (await preq("/api/desk/status", { token: extra[8].token })).status === 401, "Remove all -> 10 removed, every phone refused at once");
    const back = await pairWith(await shown(pcode), "Test phone 1 again");
    assert(back.res.status === 200, "a removed phone pairs again with the code");

    // Review round 1 (PR #40). 2: a phone removed while its upload is still arriving is refused, nothing is queued.
    // 3: a pairing whose code is replaced while its body arrives gets no cookie. 1: a removal that can't be saved fails
    // visibly (500), stays removed at once, is saved when the disk works again, and never comes back after a restart.
    const http = await import("node:http");
    const slowPost = (p, headers, body, during) => new Promise((resolve, reject) => {
      const half = Math.floor(body.length / 2);
      const r = http.request(`${pbase}${p}`, { method: "POST", headers: { ...headers, "content-length": String(body.length) } }, (res) => {
        let text = "";
        res.on("data", (d) => (text += d));
        res.on("end", () => resolve({ status: res.statusCode, text, setCookie: res.headers["set-cookie"] ?? [] }));
      });
      r.on("error", reject);
      r.write(body.subarray(0, half));
      setTimeout(async () => {
        await during();
        r.end(body.subarray(half));
      }, 300);
    });
    const phoneH = (token, type) => ({ ...tailnetH, "x-opennotch-device": "1", ...sameOrigin, cookie: `${COOKIE}=${token}`, "content-type": type });
    const statusNow = async () => (await fetch(`${pbase}/api/desk/status`, { headers: { "x-desk-code": pcode } })).json();
    // Only the phone's own upload: frames and replies are the PC's (section 11).
    for (const [route, type, body, field] of [
      ["/api/desk/say", "audio/webm", Buffer.alloc(200_000, 7), "lastSayAt"],
    ]) {
      const victim = await pairWith(await shown(pcode), `Slow ${route}`);
      const vid = JSON.parse(victim.text).device.id;
      const before = (await statusNow())[field];
      const slow = await slowPost(route, phoneH(victim.token, type), body, () => local(`/api/desk/devices?id=${vid}`, { method: "DELETE" }));
      const afterField = (await statusNow())[field];
      assert(slow.status === 401 && afterField === before, `${route}: phone removed while its body was arriving -> ${slow.status}, nothing queued (${field} ${afterField === before ? "unchanged" : "CHANGED"})`);
    }
    // #38 card taps from a paired phone (cookie, no code), and from a removed one (refused, nothing queued).
    const cardQ = "Close the window of the Store app “Calculator”. Say confirm, or no";
    const postCard = async () => (await (await fetch(`${pbase}/api/desk/reply`, { method: "POST", headers: { "x-desk-code": pcode, "content-type": "application/json" }, body: JSON.stringify({ text: cardQ, card: { kind: "confirm", title: "Close Calculator?", no: "no" } }) })).json()).id;
    const tapper = await pairWith(await shown(pcode), "Tapping phone");
    const cardId = await postCard();
    const seenCard = await (await preq(`/api/desk/reply?after=${cardId - 1}`, { token: tapper.token })).json();
    assert(seenCard.card?.kind === "confirm" && seenCard.text === cardQ, "paired phone (cookie, no code) gets the card reply");
    const tapRes = await preq("/api/desk/say", { token: tapper.token, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "confirm", replyId: cardId }) });
    const tapId = (await tapRes.json()).id;
    const tapClip = await (await fetch(`${pbase}/api/desk/say?after=${tapId - 1}`, { headers: { "x-desk-code": pcode } })).json();
    assert(tapRes.status === 200 && tapClip.text === "confirm" && tapClip.expect === cardQ, "paired phone (cookie, no code) taps confirm -> 200, host gets {text: confirm, expect: the question}");
    const tapperId = JSON.parse(tapper.text).device.id;
    await local(`/api/desk/devices?id=${tapperId}`, { method: "DELETE" });
    const sayBefore = (await statusNow()).lastSayAt;
    const goneTap = await preq("/api/desk/say", { token: tapper.token, method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: "confirm", replyId: await postCard() }) });
    assert(goneTap.status === 401 && (await reasonOf(goneTap)) === "removed" && (await statusNow()).lastSayAt === sayBefore, "a removed phone's card tap -> 401 removed, nothing queued");
    const slowTapper = await pairWith(await shown(pcode), "Slow tapper");
    const slowTapperId = JSON.parse(slowTapper.text).device.id;
    const slowCard = await postCard();
    const sayBefore2 = (await statusNow()).lastSayAt;
    const slowTap = await slowPost("/api/desk/say", phoneH(slowTapper.token, "application/json"), Buffer.from(JSON.stringify({ text: "confirm", replyId: slowCard })), () => local(`/api/desk/devices?id=${slowTapperId}`, { method: "DELETE" }));
    assert(slowTap.status === 401 && (await statusNow()).lastSayAt === sayBefore2, `a phone removed while its tap body was arriving -> ${slowTap.status}, nothing queued`);

    // An upload that is still arriving when the PC starts a new session must not land in the new one.
    const uploader = await pairWith(await shown(pcode), "Across sessions");
    const jsonType = "application/json";
    const asPc = (type, code) => ({ "x-desk-code": code, "content-type": type });
    for (const [label, route, headersFor, body, field] of [
      ["a phone's clip", "/api/desk/say", () => phoneH(uploader.token, "audio/webm"), Buffer.alloc(200_000, 7), "lastSayAt"],
      ["the PC's frame", "/api/desk/frame", (c) => asPc("image/jpeg", c), Buffer.alloc(200_000, 0xff), "lastFrameAt"],
      ["a text reply", "/api/desk/reply", (c) => asPc(jsonType, c), Buffer.from(JSON.stringify({ text: "x".repeat(2000) })), "lastReplyAt"],
      ["a spoken reply", "/api/desk/reply", (c) => asPc("audio/webm", c), Buffer.alloc(200_000, 3), "lastReplyAt"],
      ["the monitor list", "/api/desk/screens", (c) => asPc(jsonType, c), Buffer.from(JSON.stringify({ screens: [{ label: "Monitor 1", width: 1920, height: 1080 }] })), "screens"],
      ["a monitor choice", "/api/desk/screen", () => phoneH(uploader.token, jsonType), Buffer.from(JSON.stringify({ index: 0 })), "screen"],
    ]) {
      const old = pcode;
      const late = await slowPost(route, headersFor(old), body, async () => {
        pcode = await newCode();
      });
      const now = (await statusNow())[field];
      const empty = field === "screens" ? now.length === 0 : field === "screen" ? now === 0 : now === null;
      assert(late.status === 410 && empty, `${label} still arriving when the session changed -> ${late.status}, not stored in the new one`);
    }
    await local(`/api/desk/devices?id=${JSON.parse(uploader.text).device.id}`, { method: "DELETE" });

    const devCount = async () => (await (await local("/api/desk/devices")).json()).devices.length;
    const countBefore = await devCount();
    let replaced = pcode;
    const slowPair = await slowPost("/api/desk/pair", { ...tailnetH, ...sameOrigin, "x-desk-code": await shown(pcode), "content-type": "application/json" }, Buffer.from(JSON.stringify({ name: "Slow pair" })), async () => {
      replaced = await newCode();
    });
    assert(slowPair.status === 401 && !slowPair.setCookie.some((c) => c.startsWith(COOKIE)) && (await devCount()) === countBefore, `pairing whose code was replaced while its body arrived -> ${slowPair.status}, no cookie, no new phone`);
    pcode = replaced;
    if (process.platform !== "win32") {
      const kept = await pairWith(await shown(pcode), "Kept through a failed save");
      const keptId = JSON.parse(kept.text).device.id;
      fs.chmodSync(dir, 0o500); // devices.json can't be replaced now
      try {
        const del = await local(`/api/desk/devices?id=${keptId}`, { method: "DELETE" });
        const delBody = await del.json();
        assert(del.status === 500 && /restart/i.test(delBody.error ?? ""), `Remove that can't be saved -> ${del.status} "${delBody.error}"`);
        assert((await preq("/api/desk/status", { token: kept.token })).status === 401, "... but the phone is refused at once anyway");
        assert((await (await local("/api/desk/devices")).json()).unsaved === true, "... and the PC list says the change isn't saved");
        const noPair = await pairWith(await shown(pcode), "Not saved");
        assert(noPair.res.status === 500 && !noPair.token, `pairing that can't be saved -> ${noPair.res.status}, no cookie (fail closed)`);
      } finally {
        fs.chmodSync(dir, 0o700);
      }
      await new Promise((r) => setTimeout(r, 5_500)); // finding 6: after a failed write, retries pause for 5 s
      assert((await (await local("/api/desk/devices")).json()).unsaved === false, "the disk works again: the next use saves the removal");
      await stop();
      await start();
      assert((await preq("/api/desk/status", { token: kept.token })).status === 401, "after a restart the removed phone stays removed (never resurrected)");
      assert((await preq("/api/desk/status", { token: back.token })).status === 200, "... and the other phone is still paired");
      pcode = await newCode();
    }

    // 6. The token never appears in the server's output, and devices.json holds only its hash (mode 0600).
    await stop();
    const saved = fs.readFileSync(devicesFile, "utf8");
    for (const [label, token] of [["phone 1", one.token], ["phone 2", two.token], ["phone 3", three.token], ["the re-paired phone", back.token], ...extra.map((x, i) => [`extra phone ${i}`, x.token])]) {
      assert(!logs.includes(secretOf(token)) && !saved.includes(secretOf(token)), `${label}'s secret is in no server log line (${logs.length} bytes) and not in devices.json`);
    }
    assert(saved.includes(createHash("sha256").update(secretOf(back.token)).digest("hex")), "devices.json holds sha256(secret) of the paired phone");
    if (process.platform !== "win32") assert((fs.statSync(devicesFile).mode & 0o777) === 0o600, "devices.json is mode 0600");

    // 8. A corrupt devices.json: the server starts with no phones (and keeps the file as .bad), it does not crash.
    fs.writeFileSync(devicesFile, "{ this is not json");
    logs = "";
    await start();
    const afterBad = await preq("/api/desk/status", { token: back.token });
    const emptyList = await (await fetch(`${pbase}/api/desk/devices`)).json();
    assert(afterBad.status === 401 && emptyList.devices.length === 0 && fs.existsSync(`${devicesFile}.bad`) && logs.includes("desk.devices_file_unreadable"), "corrupt devices.json -> starts with no phones, logs it, keeps devices.json.bad");
    pcode = await newCode();
    assert((await pairWith(pcode)).res.status === 200 && JSON.parse(fs.readFileSync(devicesFile, "utf8")).devices.length === 1, "... and pairing works again");

    // 9. As the desktop app runs it (OPENNOTCH_HOST_KEY): only the app's window is "the PC"; other programs are not.
    await stop();
    const key = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
    await start({ OPENNOTCH_HOST_KEY: key });
    const app = { "x-opennotch-host": key };
    const session = (await (await fetch(`${pbase}/api/desk/session`, { method: "POST", headers: app })).json()).code;
    assert((await local("/api/desk/devices")).status === 403 && (await local("/api/desk/devices", { headers: app })).status === 200, "devices list: 403 without the app's key, 200 with it");
    const program = (c) => local("/api/desk/status", { headers: { "x-desk-code": c } });
    assert(!("pairCode" in (await (await program(session)).json())), "a keyless program on the PC is never sent the pairing code");
    const used = await shown(session, app);
    assert(used === session && (await pairWith(used, "Keyed phone")).res.status === 200, "a phone pairs with the code the app shows");
    const fresh = await shown(session, app);
    assert(fresh !== used && (await program(used)).status === 401, "the used code is dead for a keyless program too");
    assert((await local("/api/desk/status", { headers: { "x-desk-code": session, ...app } })).status === 200, "the app's window keeps working");
    const guess = ["000000", "111111", "222222"].find((c) => c !== session && c !== fresh);
    const keyless = [];
    for (let i = 0; i < 5; i++) keyless.push((await program(guess)).status);
    assert(keyless[4] === 429 && (await preq("/api/desk/status", { code: fresh })).status === 200, `keyless wrong codes (${keyless.join(",")}) lock only the PC's other programs, not the phone`);
    const mine = [];
    for (let i = 0; i < 12; i++) mine.push((await local("/api/desk/status", { headers: { "x-desk-code": guess, ...app } })).status);
    assert(mine.every((s) => s === 401), "the app window's wrong codes never count");

    // 10. Fail closed: without the key nobody is the PC, unless the developer opt-in is on; with a key, only the key counts.
    const noBridge = { JEV_BRIDGE_FILE: path.join(dir, "no-bridge.json") }; // never a real Jev
    const pcOnly = [
      ["POST", "/api/desk/session"],
      ["GET", "/api/desk/devices"],
      ["DELETE", "/api/desk/devices?all=1"],
      ["GET", "/api/desk/jev"],
      ["POST", "/api/desk/jev"],
    ];
    const pcSide = (headers = {}) => Promise.all(pcOnly.map(async ([method, p]) => {
      const res = await fetch(`${pbase}${p}`, { method, headers });
      return { status: res.status, error: (await res.json().catch(() => ({}))).error };
    }));
    const all403 = (answers) => answers.every((a) => a.status === 403);
    const show = (answers) => answers.map((a) => a.status).join(",");
    const warnings = (from) => logs.slice(from).split("desk.dev_no_host_key").length - 1;

    await stop();
    let from = logs.length;
    await start({ ...noBridge, OPENNOTCH_DEV_NO_HOST_KEY: "" });
    let got = await pcSide();
    assert(all403(got), `no key, no opt-in -> session, devices and jev refuse this PC (${show(got)})`);
    assert(got.every((a) => a.error === "The PC side only works inside the OpenNotch app (npm run app)."), "... and say the PC side only works inside the app");
    got = await pcSide({ "x-opennotch-host": "anything" });
    assert(all403(got), `no key, no opt-in, a made-up key header -> 403 (${show(got)})`);
    assert(warnings(from) === 0, "no opt-in -> no dev warning in the log");

    for (const optIn of ["", "1"]) {
      const label = optIn ? "key + opt-in" : "key";
      await stop();
      await start({ ...noBridge, OPENNOTCH_HOST_KEY: key, OPENNOTCH_DEV_NO_HOST_KEY: optIn });
      got = await pcSide();
      assert(all403(got), `${label}, request without it -> 403 (${show(got)})`);
      got = await pcSide({ "x-opennotch-host": "wrong" });
      assert(all403(got), `${label}, request with a wrong key -> 403 (${show(got)})`);
      got = await pcSide(app);
      assert(got.every((a) => a.status !== 403) && got[0].status === 200 && got[1].status === 200, `${label}, request with the right key -> allowed (${show(got)})`);
    }

    await stop();
    from = logs.length;
    await start(noBridge);
    got = await pcSide();
    assert(got.every((a) => a.status !== 403) && got[0].status === 200 && got[1].status === 200, `no key, opt-in -> as before, this PC is the PC (${show(got)})`);
    await pcSide();
    assert(warnings(from) === 1, "opt-in -> the dev warning is logged once");

    // 11. The host's half of the relay is the PC's alone: a paired phone or the live code is not enough.
    await stop();
    await start({ ...noBridge, OPENNOTCH_HOST_KEY: key, OPENNOTCH_DEV_NO_HOST_KEY: "" });
    const own = (await (await fetch(`${pbase}/api/desk/session`, { method: "POST", headers: app })).json()).code;
    const phone = await pairWith(await shown(own, app), "Relay phone");
    assert(phone.token, "a phone pairs for the host-route checks");
    const live = await shown(own, app);
    const pc = { "x-desk-code": own, ...app };
    const statusPc = async () => (await fetch(`${pbase}/api/desk/status`, { headers: pc })).json();
    const clipRes = await preq("/api/desk/say", { token: phone.token, method: "POST", headers: { "content-type": "audio/webm" }, body: new Uint8Array(500).fill(7) });
    const clipId = (await clipRes.json()).id;
    assert(clipRes.status === 200 && clipId >= 1, "the phone's own route: it can still send a clip");
    const hostRoutes = [
      ["POST", "/api/desk/frame", "image/jpeg", jpeg(1000)],
      ["GET", `/api/desk/say?after=${clipId - 1}`, null, undefined],
      ["POST", "/api/desk/played", "application/json", JSON.stringify({ id: clipId })],
      ["POST", "/api/desk/reply", "application/json", JSON.stringify({ text: "fake", card: { kind: "confirm", title: "Fake?", no: "no" } })],
    ];
    const notThePc = [
      ["a paired phone", (p, init) => preq(p, { token: phone.token, ...init })],
      ["the live code, from another device", (p, init) => preq(p, { code: live, ...init })],
      ["the live code, from a program on the PC", (p, init) => preq(p, { code: live, tailnet: false, ...init })],
    ];
    for (const [who, send] of notThePc) {
      for (const [method, route, type, body] of hostRoutes) {
        const res = await send(route, { method, body, headers: type ? { "content-type": type, ...(who === "a paired phone" ? sameOrigin : {}) } : {} });
        await res.arrayBuffer();
        assert(res.status === 403, `${who}: ${method} ${route.split("?")[0]} -> 403 (got ${res.status})`);
      }
    }
    const untouched = await statusPc();
    assert(untouched.lastFrameAt === null && untouched.lastPlayedAt === null && untouched.lastReplyAt === null, "... and no frame, played mark or reply got in");
    const heardByPc = await fetch(`${pbase}/api/desk/say?after=${clipId - 1}`, { headers: pc });
    assert(heardByPc.status === 200 && (await heardByPc.arrayBuffer()).byteLength === 500, "the PC (right key) reads the phone's clip");
    const asHost = (route, type, body) => fetch(`${pbase}${route}`, { method: "POST", headers: { ...pc, "content-type": type }, body });
    assert((await asHost("/api/desk/played", "application/json", JSON.stringify({ id: clipId }))).status === 200, "the PC (right key) marks it played");
    assert((await asHost("/api/desk/frame", "image/jpeg", jpeg(1000))).status === 200, "the PC (right key) sends a frame");
    assert((await asHost("/api/desk/reply", "application/json", JSON.stringify({ text: "real" }))).status === 200, "the PC (right key) sends a reply");
    const gotFrame = await preq("/api/desk/frame?after=0", { token: phone.token });
    assert(gotFrame.status === 200 && (await gotFrame.arrayBuffer()).byteLength === 1000, "the phone's own route: it still gets the PC's frame");
    const gotReply = await preq("/api/desk/reply?after=0", { token: phone.token });
    assert(gotReply.status === 200 && (await gotReply.json()).text === "real", "the phone's own route: it still gets the PC's reply");
  } finally {
    await stop();
  }
}
