import test from "node:test";
import assert from "node:assert/strict";
import { REPLY_RULES, noiseFloor, replyDecision, rms, soundThreshold } from "../src/components/desk/replyRules.ts";

const at = (now, firstSoundAt = null, lastSoundAt = firstSoundAt) => ({ startedAt: 0, now, firstSoundAt, lastSoundAt });

test("the rules as agreed: 300 ms calibration, x2.5 floor, 1.2 s silence, 10 s cap, 6 s to first sound", () => {
  assert.deepEqual(REPLY_RULES, { calibrationMs: 300, floorFactor: 2.5, minLevel: 0.02, silenceMs: 1200, maxMs: 10000, firstSoundWithinMs: 6000 });
});

test("nothing heard: keep listening up to 6 s, then send nothing", () => {
  assert.equal(replyDecision(at(0)), "continue");
  assert.equal(replyDecision(at(5999)), "continue");
  assert.equal(replyDecision(at(6000)), "discard");
});

test("silence is counted only after the first sound: a late first sound still records", () => {
  assert.equal(replyDecision(at(5000, 4000, 4000)), "continue"); // 1 s of silence after the sound
  assert.equal(replyDecision(at(5200, 4000, 4000)), "send"); // 1.2 s of silence after the sound
  assert.equal(replyDecision(at(7000, 5900, 6800)), "continue"); // past 6 s, but it did hear something in time
});

test("stops 1.2 s after the LAST sound, not the first", () => {
  assert.equal(replyDecision(at(4000, 1000, 3000)), "continue");
  assert.equal(replyDecision(at(4199, 1000, 3000)), "continue");
  assert.equal(replyDecision(at(4200, 1000, 3000)), "send");
});

test("never longer than 10 s, even while still talking", () => {
  assert.equal(replyDecision(at(9999, 500, 9990)), "continue");
  assert.equal(replyDecision(at(10_000, 500, 9990)), "send");
});

test("adaptive threshold: a constant background noise is NOT sound, speech over it is", () => {
  const hum = 0.05; // a fan or room tone well above the fixed minimum
  const floor = noiseFloor([0.048, 0.05, 0.052]);
  const threshold = soundThreshold(floor);
  assert.ok(Math.abs(threshold - 0.125) < 1e-9);
  assert.ok(!(hum > threshold), "the hum alone reads as silence, so the reply can end");
  assert.ok(0.2 > threshold, "VoiceOS speaking over the hum reads as sound");
  // a quiet room: the fixed minimum applies
  assert.equal(soundThreshold(noiseFloor([0.001, 0.002])), 0.02);
  assert.equal(soundThreshold(noiseFloor([])), 0.02);
});

test("rms: silence is 0, a full-scale square wave is 1", () => {
  assert.equal(rms(new Float32Array(128)), 0);
  assert.equal(rms([1, -1, 1, -1]), 1);
  assert.equal(rms([]), 0);
});
