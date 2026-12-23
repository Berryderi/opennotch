import test from "node:test";
import assert from "node:assert/strict";
import { ClipQueue, KEEP_WAITING, NOT_SENT } from "../src/lib/desk/clipQueue.ts";

const settle = () => new Promise((resolve) => setImmediate(resolve));
const BUSY = new Error("busy");

/** Commands the test finishes by hand. `stops`: clips the PC would take as a stop when asked early. */
function rig(stops = ["stop"]) {
  const log = [];
  const running = new Map();
  const queue = new ClipQueue({
    run: (clip) => new Promise((resolve, reject) => (log.push(`run ${clip}`), running.set(clip, { resolve, reject }))),
    early: async (clip) => {
      log.push(`early ${clip}`);
      if (stops.includes(clip)) return "Stopped";
      throw BUSY;
    },
    stops: (answer) => answer === "Stopped",
    isBusy: (err) => err === BUSY,
    done: async (clip, outcome) => void log.push(`done ${clip} ${outcome.dropped ?? (outcome.error ? "error" : outcome.answer)}`),
  });
  const finish = async (clip) => {
    running.get(clip).resolve(`ran ${clip}`);
    await settle();
  };
  return { queue, log, finish, running };
}

test("commands run one after another, in the order said", async () => {
  const r = rig();
  await r.queue.add("a");
  await r.queue.add("b");
  await r.queue.add("c");
  assert.deepEqual(r.log, ["run a", "early b", "early c"]);
  await r.finish("a");
  await r.finish("b");
  await r.finish("c");
  assert.deepEqual(r.log.slice(3), ["done a ran a", "run b", "done b ran b", "run c", "done c ran c"]);
});

test("stop is answered while a command runs, and drops what had not started", async () => {
  const r = rig();
  await r.queue.add("a");
  await r.queue.add("b");
  await r.queue.add("stop");
  assert.deepEqual(r.log, ["run a", "early b", "early stop", "done b stopped", "done stop Stopped"]);
  await r.finish("a");
  assert.deepEqual(r.log.slice(5), ["done a ran a"]);
  await r.queue.add("d");
  assert.equal(r.log.at(-1), "run d");
});

test("with nothing running, a stop is an ordinary command", async () => {
  const r = rig();
  await r.queue.add("stop");
  assert.deepEqual(r.log, ["run stop"]);
});

test("nothing starts while a clip is still being checked", async () => {
  const log = [];
  let finishA, answer;
  const queue = new ClipQueue({
    run: (clip) => new Promise((resolve) => (log.push(`run ${clip}`), (finishA = resolve))),
    early: (clip) => (clip === "b" ? Promise.reject(BUSY) : new Promise((_resolve, reject) => (answer = reject))),
    stops: () => true,
    isBusy: () => true,
    done: async (clip) => void log.push(`done ${clip}`),
  });
  await queue.add("a");
  await queue.add("b");
  const added = queue.add("c");
  finishA("ok");
  await settle();
  assert.equal(log.filter((l) => l.startsWith("run")).length, 1);
  answer(BUSY);
  await added;
  await settle();
  assert.deepEqual(log, ["run a", "done a", "run b"]);
});

test("a stop that comes while the running clip is still being prepared keeps it from being sent", async () => {
  const sent = [];
  const told = [];
  let prepared;
  const queue = new ClipQueue({
    run: async (clip, stopped) => {
      await new Promise((resolve) => (prepared = resolve));
      if (stopped()) return NOT_SENT;
      sent.push(clip);
      return "ran";
    },
    early: async () => "Stopped",
    stops: () => true,
    isBusy: () => false,
    done: async (clip, outcome) => void told.push(`${clip} ${outcome.dropped ?? outcome.answer}`),
  });
  await queue.add("a");
  await queue.add("stop");
  prepared();
  await settle();
  assert.deepEqual(sent, []);
  assert.deepEqual(told, ["stop Stopped", "a stopped"]);
});

test("a stop for one clip never holds back the next", async () => {
  const asked = [];
  let answer, finish;
  const queue = new ClipQueue({
    run: (clip, stopped) => new Promise((resolve) => (asked.push(stopped), (finish = resolve))),
    early: () => new Promise((resolve) => (answer = resolve)),
    stops: () => true,
    isBusy: () => false,
    done: async () => {},
  });
  await queue.add("a");
  const added = queue.add("stop");
  finish("ran"); // "a" ends while the stop is still being checked
  await settle();
  answer("Stopped");
  await added;
  await queue.add("b");
  assert.equal(asked.at(-1)(), false);
});

test("an answer that stopped nothing leaves the running and the waiting clips alone", async () => {
  for (const said of ["Said no to that step", "That had already finished."]) {
    const log = [];
    let prepared;
    const queue = new ClipQueue({
      run: async (clip, stopped) => {
        if (clip === "a") await new Promise((resolve) => (prepared = resolve));
        log.push(stopped() ? `not sent ${clip}` : `sent ${clip}`);
        return "ran";
      },
      early: async (clip) => {
        if (clip === "cancel") return said;
        throw BUSY;
      },
      stops: () => false,
      isBusy: (err) => err === BUSY,
      done: async (clip, outcome) => void log.push(`done ${clip} ${outcome.dropped ?? outcome.answer}`),
    });
    await queue.add("a");
    await queue.add("b");
    await queue.add("cancel");
    prepared();
    await settle();
    await settle();
    assert.deepEqual(log, [`done cancel ${said}`, "sent a", "done a ran", "sent b", "done b ran"], said);
  }
});

test("a clip that waited too long is not run", async () => {
  const log = [];
  let finish;
  const queue = new ClipQueue({
    run: (clip) => new Promise((resolve) => (log.push(`run ${clip}`), (finish = resolve))),
    early: async () => {
      throw BUSY;
    },
    stops: () => false,
    expired: (clip) => clip === "old",
    isBusy: (err) => err === BUSY,
    done: async (clip, outcome) => void log.push(`done ${clip} ${outcome.dropped ?? outcome.answer}`),
  });
  await queue.add("a");
  await queue.add("old");
  await queue.add("new");
  finish("ran");
  await settle();
  await settle();
  assert.deepEqual(log, ["run a", "done a ran", "done old late", "run new"]);
});

test("a failed command does not hold up the next", async () => {
  const r = rig();
  await r.queue.add("a");
  await r.queue.add("b");
  r.running.get("a").reject(new Error("off"));
  await settle();
  assert.deepEqual(r.log.slice(2), ["done a error", "run b"]);
});

test("only so many wait; the oldest gives way", async () => {
  const r = rig();
  await r.queue.add("a");
  for (let i = 0; i <= KEEP_WAITING; i++) await r.queue.add(`w${i}`);
  assert.equal(r.log.filter((l) => l.endsWith(" full")).join(), "done w0 full");
});

test("a new pairing code or a closed loop starts nothing that was waiting", async () => {
  const r = rig();
  await r.queue.add("a");
  await r.queue.add("b");
  r.queue.clear();
  await r.finish("a");
  assert.deepEqual(r.log.slice(2), ["done a ran a"]);
});

/** Clips are {id, say, stops?}; the queue reads the numbers through its ports. */
function buttonRig() {
  const log = [];
  const running = new Map();
  const queue = new ClipQueue({
    run: (clip) => new Promise((resolve) => (log.push(`run ${clip.say}`), running.set(clip.say, resolve))),
    early: async (clip) => {
      log.push(`early ${clip.say}`);
      if (clip.stops !== undefined) return "Stopped";
      throw BUSY;
    },
    stops: (answer) => answer === "Stopped",
    isBusy: (err) => err === BUSY,
    id: (clip) => clip.id,
    stopFor: (clip) => clip.stops,
    done: async (clip, outcome) => void log.push(`done ${clip.say} ${outcome.dropped ?? outcome.answer}`),
  });
  const finish = async (say) => {
    running.get(say)(`ran ${say}`);
    await settle();
  };
  return { queue, log, finish };
}

test("the Stop button stops the command it was pressed for, and drops what waits behind it", async () => {
  const r = buttonRig();
  await r.queue.add({ id: 1, say: "a" });
  await r.queue.add({ id: 2, say: "b" });
  await r.queue.add({ id: 3, say: "button", stops: 2 });
  assert.deepEqual(r.log, ["run a", "early b", "early button", "done b stopped", "done button Stopped"]);
});

test("the Stop button with nothing running only tries to stop: it never gets a command's turn", async () => {
  const r = buttonRig();
  await r.queue.add({ id: 1, say: "a" });
  await r.finish("a");
  await r.queue.add({ id: 2, say: "button", stops: 1 });
  await r.queue.add({ id: 3, say: "button again", stops: 1 });
  assert.deepEqual(r.log.slice(2), ["early button", "done button Stopped", "early button again", "done button again Stopped"]);
});

test("a Stop button pressed for an older command never reaches the newer one", async () => {
  const r = buttonRig();
  await r.queue.add({ id: 1, say: "a" });
  await r.finish("a");
  await r.queue.add({ id: 2, say: "b" });
  await r.queue.add({ id: 3, say: "button", stops: 1 });
  assert.deepEqual(r.log.slice(2), ["run b", "done button late"]);
  r.queue.clear();
  await r.queue.add({ id: 1, say: "new code", stops: 1 });
  assert.equal(r.log.at(-2), "early new code", "a new pairing code starts the numbers again");
});
