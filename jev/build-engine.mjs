// Builds what PocketNotch's desktop app runs of Jev: the phone-only engine and its speech worker (jev/dist/).
// The old app's full build (launcher bar, home window, head pointer) is build.mjs; it goes away with those parts.
import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const node = {
  bundle: true,
  sourcemap: true,
  logLevel: "warning",
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron", "sherpa-onnx-node", "node-llama-cpp"],
};

await Promise.all([
  build({ ...node, entryPoints: [path.join(here, "src/engine.ts")], outfile: path.join(here, "dist/engine.js") }),
  build({ ...node, entryPoints: [path.join(here, "src/voice/worker.ts")], outfile: path.join(here, "dist/voiceWorker.js") }),
]);
