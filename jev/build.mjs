// Builds Jev's command-line tools (the evals and the voice seeder) and the speech worker they use. PocketNotch's
// desktop app builds what it runs with build-engine.mjs; the old Jev app's windows and pages are gone (phone only).
import { build } from "esbuild";

const node = { bundle: true, sourcemap: true, logLevel: "warning", platform: "node", format: "cjs", target: "node22", external: ["electron", "sherpa-onnx-node", "node-llama-cpp"] };

await Promise.all([
  build({ ...node, entryPoints: ["src/eval.ts"], outfile: "dist/eval.js" }),
  build({ ...node, entryPoints: ["src/evalVoice.ts"], outfile: "dist/evalVoice.js" }),
  build({ ...node, entryPoints: ["src/seedVoice.ts"], outfile: "dist/seedVoice.js" }),
  build({ ...node, entryPoints: ["src/voice/worker.ts"], outfile: "dist/voiceWorker.js" }),
]);
