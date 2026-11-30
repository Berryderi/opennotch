import type { Embedder } from "./localJudge";

/** CPU threads for embedding: a handful is fast for a 33M-parameter model and leaves the rest to games. */
const EMBED_THREADS = 4;

/**
 * An embedding model in a local GGUF file, run by llama.cpp. `build: "never"` keeps node-llama-cpp from
 * downloading or compiling llama.cpp at run time, and a file path (never a URL) keeps its downloader idle.
 */
export async function loadLlamaEmbedder(modelPath: string): Promise<Embedder> {
  const { getLlama } = await import("node-llama-cpp");
  const llama = await getLlama({ build: "never", gpu: false, progressLogs: false });
  const model = await llama.loadModel({ modelPath });
  const context = await model.createEmbeddingContext({ threads: EMBED_THREADS });
  return {
    async embed(texts) {
      const out: Float32Array[] = [];
      for (const text of texts) out.push(Float32Array.from((await context.getEmbeddingFor(text)).vector));
      return out;
    },
  };
}
