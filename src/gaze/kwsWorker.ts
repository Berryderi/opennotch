// Runs in an Electron utilityProcess, so a crash in the native spotter cannot take the launcher down.
// Arguments: the model directory, then the keyword set ("icons" or "cursor").
import { KeywordSpotter } from "sherpa-onnx-node";
import { isKeywordName, isKeywordSet, KeywordListener, KWS_LOAD_FAILED, spotterConfig, type KwsReply, type KwsRequest } from "../core/gaze/keyword";

const modelDir = process.argv[2];
const set = process.argv[3];
if (!modelDir) throw new Error("keyword worker: model directory argument missing");
if (!isKeywordSet(set)) throw new Error("keyword worker: keyword set argument must be icons or cursor");

const reply = (message: KwsReply) => process.parentPort.postMessage(message);

let listener: KeywordListener;
try {
  listener = new KeywordListener(new KeywordSpotter(spotterConfig(modelDir, set)));
} catch (err) {
  reply({ type: "error", error: `${KWS_LOAD_FAILED}: ${String(err)}` });
  // Not retried in place: gaze mode reports it and the next start gets a fresh worker.
  process.exit(1);
}
reply({ type: "ready" });

process.parentPort.on("message", (event: { data: KwsRequest }) => {
  const heard = listener.accept(event.data.samples);
  if (isKeywordName(heard)) reply({ type: "keyword", keyword: heard });
});
