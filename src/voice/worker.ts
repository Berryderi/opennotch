// Runs in an Electron utilityProcess, so a stuck or crashed recognition cannot take the bar down.
import { MODEL_LOAD_FAILED, serially, type WorkerReply, type WorkerRequest } from "../core/voice";
import { loadRecogniser, recognise, type Recogniser } from "./engine";

const modelDir = process.argv[2];
if (!modelDir) throw new Error("voice worker: model directory argument missing");

// Loading starts as soon as the process does (when listening starts), overlapping with speech.
let loadFailed = false;
const ready: Promise<Recogniser> = loadRecogniser(modelDir).catch((err: unknown) => {
  loadFailed = true;
  throw new Error(`${MODEL_LOAD_FAILED}: ${String(err)}`);
});
// Awaited per request; this keeps an early load failure from crashing the process unobserved.
ready.catch(() => {});
// Phrases arrive while the user keeps talking: decode them one at a time, in the order spoken.
const inTurn = serially();

process.parentPort.on("message", (event: { data: WorkerRequest }) => {
  const { id, samples } = event.data;
  const reply = (message: WorkerReply) => process.parentPort.postMessage(message);
  inTurn(() => ready.then((recogniser) => recognise(recogniser, samples))).then(
    (text) => reply({ id, text }),
    (err: unknown) => {
      reply({ id, error: String(err) });
      // A failed load is not retried in place (the file may only have been locked for a moment):
      // exiting lets the next use start a fresh worker.
      if (loadFailed) process.exit(1);
    },
  );
});
