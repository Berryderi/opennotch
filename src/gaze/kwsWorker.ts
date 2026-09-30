// Runs in an Electron utilityProcess, so a crash in the native spotter cannot take the launcher down.
import { KeywordSpotter } from "sherpa-onnx-node";
import { KEYWORD, KeywordListener, KWS_LOAD_FAILED, spotterConfig, type KwsReply, type KwsRequest } from "../core/gaze/keyword";

const modelDir = process.argv[2];
if (!modelDir) throw new Error("keyword worker: model directory argument missing");

const reply = (message: KwsReply) => process.parentPort.postMessage(message);

let listener: KeywordListener;
try {
  listener = new KeywordListener(new KeywordSpotter(spotterConfig(modelDir)));
} catch (err) {
  reply({ type: "error", error: `${KWS_LOAD_FAILED}: ${String(err)}` });
  // Not retried in place: gaze mode reports it and the next start gets a fresh worker.
  process.exit(1);
}
reply({ type: "ready" });

process.parentPort.on("message", (event: { data: KwsRequest }) => {
  if (listener.accept(event.data.samples) === KEYWORD) reply({ type: "keyword", keyword: KEYWORD });
});
