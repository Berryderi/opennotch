import test from "node:test";
import assert from "node:assert/strict";
import { parseHostParams, playsAudio, showsScreen } from "../src/components/desk/hostParams.ts";

test("defaults: no params = both roles, create a session (unchanged behaviour)", () => {
  assert.deepEqual(parseHostParams(""), { role: "both", join: null, joinError: null });
  assert.deepEqual(parseHostParams("?foo=1"), { role: "both", join: null, joinError: null });
});

test("role: screen, audio, both (case-insensitive); anything else is both", () => {
  assert.equal(parseHostParams("role=screen").role, "screen");
  assert.equal(parseHostParams("?role=AUDIO").role, "audio");
  assert.equal(parseHostParams("role=both").role, "both");
  for (const bad of ["role=", "role=video", "role=screens", "role=1"]) assert.equal(parseHostParams(bad).role, "both", bad);
});

test("join: exactly 6 digits (spaces or a dash allowed), else an error and no join", () => {
  assert.deepEqual(parseHostParams("role=screen&join=123456"), { role: "screen", join: "123456", joinError: null });
  assert.equal(parseHostParams("join=123%20456").join, "123456");
  assert.equal(parseHostParams("join=123-456").join, "123456");
  for (const bad of ["12345", "1234567", "abcdef", "12345x"]) {
    const r = parseHostParams(`join=${bad}`);
    assert.equal(r.join, null, bad);
    assert.match(r.joinError, /not a 6-digit code/, bad);
  }
  assert.deepEqual(parseHostParams("join="), { role: "both", join: null, joinError: null });
});

test("URLSearchParams input works too; role helpers", () => {
  assert.deepEqual(parseHostParams(new URLSearchParams({ role: "audio", join: "000123" })), { role: "audio", join: "000123", joinError: null });
  assert.deepEqual([showsScreen("both"), showsScreen("screen"), showsScreen("audio")], [true, true, false]);
  assert.deepEqual([playsAudio("both"), playsAudio("screen"), playsAudio("audio")], [true, false, true]);
});

test("?predelay=: default 600 ms, 0 allowed, ms suffix, capped at 10 s, junk -> default", async () => {
  const { parsePredelay } = await import("../src/components/desk/hostParams.ts");
  assert.equal(parsePredelay(null), 600);
  assert.equal(parsePredelay(""), 600);
  assert.equal(parsePredelay("0"), 0);
  assert.equal(parsePredelay("800"), 800);
  assert.equal(parsePredelay("750ms"), 750);
  assert.equal(parsePredelay("123.6"), 124);
  assert.equal(parsePredelay("60000"), 10000);
  for (const junk of ["soon", "-5"]) assert.equal(parsePredelay(junk), 600, junk);
});

test("autoOutput: picks the BlackHole output once, never over the person's own choice", async () => {
  const { autoOutput } = await import("../src/components/desk/hostParams.ts");
  const outs = [
    { id: "default", label: "Default - MacBook Pro Speakers" },
    { id: "spk", label: "MacBook Pro Speakers" },
    { id: "bh", label: "BlackHole 2ch (Virtual)" },
  ];
  assert.equal(autoOutput(outs, "", false), "bh");
  assert.equal(autoOutput([{ id: "x", label: "blackhole 16ch" }], "", false), "x"); // any case, any channel count
  assert.equal(autoOutput(outs, "", true), null); // the person picked something already
  assert.equal(autoOutput(outs, "spk", false), null); // a device is already set
  assert.equal(autoOutput(outs.slice(0, 2), "", false), null); // no BlackHole: keep the system default
  assert.equal(autoOutput([{ id: "default", label: "Default - BlackHole 2ch" }], "", false), null); // the "default" alias is not a device
  assert.equal(autoOutput([{ id: "a", label: "" }], "", false), null); // unnamed (no mic permission yet)
});
