import { createReadStream, existsSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { downloadModel, type VoiceModel } from "./voiceModel";

/**
 * Dev only: fills `toDir` from a local copy of `model` instead of the network. It goes through `downloadModel`, so each
 * file is hash-checked exactly as a download is and a wrong one is refused.
 */
export function seedModel(fromDir: string, toDir: string, model: VoiceModel, onProgress: (fraction: number) => void = () => {}): Promise<void> {
  const localFetch = (async (url: string | URL | Request) => {
    const href = url instanceof Request ? url.url : String(url);
    const file = path.join(fromDir, decodeURIComponent(href.slice(href.lastIndexOf("/") + 1)));
    if (!existsSync(file)) throw new Error(`${path.basename(file)} is not in ${fromDir}`);
    return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>);
  }) as typeof fetch;
  return downloadModel(toDir, localFetch, onProgress, model);
}
