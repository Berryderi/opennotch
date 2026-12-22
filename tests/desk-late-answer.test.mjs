import test from "node:test";
import assert from "node:assert/strict";
import { followLate } from "../src/lib/desk/lateAnswer.ts";

const first = { replies: ["Still working on that."], ok: true, pending: "abc" };
const final = { replies: ["Found it."], ok: true };

function rig(polls, live = () => true) {
  const said = [];
  const asked = [];
  const ports = {
    interim: async (answer) => void said.push(answer.replies.at(-1)),
    poll: async (id) => {
      asked.push(id);
      const next = polls.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    wait: async () => {},
    stop: async () => void asked.push("stop"),
    live,
  };
  return { ports, said, asked };
}

test("an answer that is already whole is passed straight on", async () => {
  const r = rig([]);
  assert.deepEqual(await followLate(final, r.ports), final);
  assert.deepEqual([r.said, r.asked], [[], []]);
});

test("says it is still working, then asks until the answer is in", async () => {
  const r = rig([{ pending: "abc" }, final]);
  assert.deepEqual(await followLate(first, r.ports), final);
  assert.deepEqual(r.said, ["Still working on that."]);
  assert.deepEqual(r.asked, ["abc", "abc"]);
});

test("a dropped request or two is asked again", async () => {
  const r = rig([new Error("net"), new Error("net"), final]);
  assert.deepEqual(await followLate(first, r.ports), final);
});

test("when jev no longer has it, the command failed", async () => {
  const gone = Object.assign(new Error("nothing"), { status: 404 });
  const r = rig([gone]);
  await assert.rejects(followLate(first, r.ports), /stopped before it finished/);
  assert.equal(r.asked.length, 1);
});

test("stops asking once the pairing code is new or the page stops listening", async () => {
  let live = true;
  const r = rig([{ pending: "abc" }, final], () => live);
  const poll = r.ports.poll;
  r.ports.poll = async (id) => ((live = false), poll(id));
  assert.equal(await followLate(first, r.ports), null);
  // The command is stopped, and seen to be over, so the next one is not refused as "still running".
  assert.deepEqual(r.asked, ["abc", "stop", "abc"]);
});

test("a stop that fails does not keep the page from moving on", async () => {
  const r = rig([], () => false);
  r.ports.stop = async () => {
    throw new Error("net");
  };
  assert.equal(await followLate(first, r.ports), null);
});
