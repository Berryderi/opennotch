// Runs in an Electron utilityProcess, so a stuck or crashed recognition cannot take the bar down.
import type { WorkerReply, WorkerRequest } from "../core/voice";
import { loadRecogniser, recognise, type Recogniser } from "./engine";

const modelDir = process.argv[2];
if (!modelDir) throw new Error("voice worker: model directory argument missing");

// Loading starts as soon as the process does (when listening starts), overlapping with speech.
const ready: Promise<Recogniser> = loadRecogniser(modelDir);
// Awaited per request; this keeps an early load failure from crashing the process unobserved.
ready.catch(() => {});

process.parentPort.on("message", (event: { data: WorkerRequest }) => {
  const { id, samples } = event.data;
  const reply = (message: WorkerReply) => process.parentPort.postMessage(message);
  ready
    .then((recogniser) => recognise(recogniser, samples))
    .then(
      (text) => reply({ id, text }),
      (err: unknown) => reply({ id, error: String(err) }),
    );
});
