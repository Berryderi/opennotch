// Desk API test (contract: notes/briefs/desk-lock.md), against a running Next server:
//   npm run build && npx next start -p 3101 -H 127.0.0.1   then   BASE_URL=http://localhost:3101 node scripts/desk-test.mjs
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
assert((await req(`/api/desk/status?code=${code}`)).status === 200, "?code= works like the header");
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
console.log("ALL OK");
