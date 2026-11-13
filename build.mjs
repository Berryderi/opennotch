import { build } from "esbuild";
import { cp, mkdir } from "node:fs/promises";

const common = { bundle: true, sourcemap: true, logLevel: "warning" };
const node = { ...common, platform: "node", format: "cjs", target: "node22", external: ["electron", "sherpa-onnx-node", "node-llama-cpp"] };

await Promise.all([
  build({ ...node, entryPoints: ["src/main.ts"], outfile: "dist/main.js" }),
  build({ ...node, entryPoints: ["src/preload.ts"], outfile: "dist/preload.js" }),
  build({ ...node, entryPoints: ["src/eval.ts"], outfile: "dist/eval.js" }),
  build({ ...node, entryPoints: ["src/evalVoice.ts"], outfile: "dist/evalVoice.js" }),
  build({ ...node, entryPoints: ["src/seedVoice.ts"], outfile: "dist/seedVoice.js" }),
  build({ ...node, entryPoints: ["src/voice/worker.ts"], outfile: "dist/voiceWorker.js" }),
  build({ ...node, entryPoints: ["src/gaze/preload.ts"], outfile: "dist/gazePreload.js" }),
  build({ ...node, entryPoints: ["src/gaze/kwsWorker.ts"], outfile: "dist/kwsWorker.js" }),
  build({ ...node, entryPoints: ["src/gaze/cursorPreload.ts"], outfile: "dist/gazeCursorPreload.js" }),
  build({ ...common, entryPoints: ["src/renderer/popup.ts"], outfile: "dist/renderer/popup.js", platform: "browser", format: "iife", target: "chrome130" }),
  build({ ...common, entryPoints: ["src/renderer/capture-worklet.ts"], outfile: "dist/renderer/capture-worklet.js", platform: "browser", format: "iife", target: "chrome130" }),
  // The gaze overlay page (served as gaze://app/...): MediaPipe is bundled in; its wasm is served from node_modules.
  build({ ...common, entryPoints: ["src/gaze/page/overlay.ts"], outfile: "dist/gaze/overlay.js", platform: "browser", format: "iife", target: "chrome130" }),
  build({ ...common, entryPoints: ["src/gaze/page/cursor.ts"], outfile: "dist/gaze/cursor.js", platform: "browser", format: "iife", target: "chrome130" }),
  build({ ...common, entryPoints: ["src/renderer/capture-worklet.ts"], outfile: "dist/gaze/capture-worklet.js", platform: "browser", format: "iife", target: "chrome130" }),
  build({ ...node, entryPoints: ["src/gaze/aimPreload.ts"], outfile: "dist/gazeAimPreload.js" }),
  build({ ...common, entryPoints: ["src/gaze/page/aim.ts"], outfile: "dist/gaze/aim.js", platform: "browser", format: "iife", target: "chrome130" }),
  // Voice control's overlay page (served as gaze://app/voice.html from the control session; no MediaPipe in this bundle).
  build({ ...node, entryPoints: ["src/control/preload.ts"], outfile: "dist/controlPreload.js" }),
  build({ ...common, entryPoints: ["src/control/page/voice.ts"], outfile: "dist/gaze/voice.js", platform: "browser", format: "iife", target: "chrome130" }),
  // The home window (loaded from file like the launcher bar).
  build({ ...node, entryPoints: ["src/home/preload.ts"], outfile: "dist/homePreload.js" }),
  build({ ...common, entryPoints: ["src/home/home.ts"], outfile: "dist/home/home.js", platform: "browser", format: "iife", target: "chrome130" }),
]);
await mkdir("dist/renderer", { recursive: true });
await cp("src/renderer/popup.html", "dist/renderer/popup.html");
await cp("src/renderer/popup.css", "dist/renderer/popup.css");
await cp("src/gaze/page/overlay.html", "dist/gaze/overlay.html");
await cp("src/gaze/page/overlay.css", "dist/gaze/overlay.css");
await cp("src/gaze/page/cursor.html", "dist/gaze/cursor.html");
await cp("src/gaze/page/aim.html", "dist/gaze/aim.html");
await cp("src/gaze/page/aim.css", "dist/gaze/aim.css");
await cp("src/control/page/voice.html", "dist/gaze/voice.html");
await cp("src/control/page/voice.css", "dist/gaze/voice.css");
await mkdir("dist/home", { recursive: true });
await cp("src/home/home.html", "dist/home/home.html");
await cp("src/home/home.css", "dist/home/home.css");
