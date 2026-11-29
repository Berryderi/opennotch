// Downloads the friendly voice (Kokoro v1.0, Apache-2.0) once: npm run voice:get
// From k2-fsa/sherpa-onnx's official GitHub release "tts-models", checked against the pinned SHA-256 before it is
// unpacked. Goes to %LOCALAPPDATA%\pocketnotch\tts (Windows) or ~/.local/share/pocketnotch/tts, or POCKETNOTCH_VOICE_DIR's
// parent folder. 350 MB download, 384 MB unpacked.
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFileSync } from "node:child_process";

const NAME = "kokoro-multi-lang-v1_0";
const URL_ = `https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${NAME}.tar.bz2`;
const SHA256 = "60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4";

const set = process.env.POCKETNOTCH_VOICE_DIR?.trim();
const base = set
  ? dirname(set)
  : process.platform === "win32"
    ? join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "pocketnotch", "tts")
    : join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "pocketnotch", "tts");
const target = set || join(base, NAME);

if (existsSync(join(target, "model.onnx"))) {
  console.log(`The voice is already here: ${target}`);
  process.exit(0);
}
mkdirSync(base, { recursive: true });
const archive = join(base, `${NAME}.tar.bz2.part`);
console.log(`Downloading ${URL_}\n  (350 MB, once) to ${base}`);
const res = await fetch(URL_);
if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
const hash = createHash("sha256");
await pipeline(Readable.fromWeb(res.body), async function* (chunks) {
  for await (const chunk of chunks) {
    hash.update(chunk);
    yield chunk;
  }
}, createWriteStream(archive));
const got = hash.digest("hex");
if (got !== SHA256) {
  rmSync(archive, { force: true });
  throw new Error(`checksum mismatch: expected ${SHA256}, got ${got}. Nothing was unpacked.`);
}
console.log("Checksum OK. Unpacking…");
execFileSync("tar", ["-xjf", archive, "-C", base], { stdio: "inherit" });
rmSync(archive, { force: true });
if (set && set !== join(base, NAME)) renameSync(join(base, NAME), set);
console.log(`Done: ${target}`);
