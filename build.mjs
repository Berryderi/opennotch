import { build } from "esbuild";
import { cp, mkdir } from "node:fs/promises";

const common = { bundle: true, sourcemap: true, logLevel: "warning" };
const node = { ...common, platform: "node", format: "cjs", target: "node22", external: ["electron", "sherpa-onnx-node", "node-llama-cpp"] };

await Promise.all([
  build({ ...node, entryPoints: ["src/main.ts"], outfile: "dist/main.js" }),
  build({ ...node, entryPoints: ["src/preload.ts"], outfile: "dist/preload.js" }),
  build({ ...node, entryPoints: ["src/eval.ts"], outfile: "dist/eval.js" }),
  build({ ...node, entryPoints: ["src/evalVoice.ts"], outfile: "dist/evalVoice.js" }),
  build({ ...node, entryPoints: ["src/voice/worker.ts"], outfile: "dist/voiceWorker.js" }),
  build({ ...common, entryPoints: ["src/renderer/popup.ts"], outfile: "dist/renderer/popup.js", platform: "browser", format: "iife", target: "chrome130" }),
  build({ ...common, entryPoints: ["src/renderer/capture-worklet.ts"], outfile: "dist/renderer/capture-worklet.js", platform: "browser", format: "iife", target: "chrome130" }),
]);
await mkdir("dist/renderer", { recursive: true });
await cp("src/renderer/popup.html", "dist/renderer/popup.html");
await cp("src/renderer/popup.css", "dist/renderer/popup.css");
