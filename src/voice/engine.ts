import path from "node:path";
import { OfflineRecognizer } from "sherpa-onnx-node";
import { SAMPLE_RATE } from "../core/voice";

/** Moonshine's feature size, as sherpa-onnx's own examples configure it. */
const FEATURE_DIM = 80;
/** Two threads decode a spoken list in well under 100 ms (spike) without hogging the CPU. */
const THREADS = 2;

export type Recogniser = OfflineRecognizer;

/** Loads the Moonshine files in `dir` (see VOICE_MODEL). Takes ~0.7 s, off the JS thread. */
export function loadRecogniser(dir: string): Promise<Recogniser> {
  const file = (name: string) => path.join(dir, name);
  return OfflineRecognizer.createAsync({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: FEATURE_DIM },
    modelConfig: {
      moonshine: {
        preprocessor: file("preprocess.onnx"),
        encoder: file("encode.int8.onnx"),
        uncachedDecoder: file("uncached_decode.int8.onnx"),
        cachedDecoder: file("cached_decode.int8.onnx"),
      },
      tokens: file("tokens.txt"),
      numThreads: THREADS,
      provider: "cpu",
      debug: 0,
    },
  });
}

/** Samples must be a plain Float32Array: Electron refuses native-owned buffers. */
export async function recognise(recogniser: Recogniser, samples: Float32Array): Promise<string> {
  const stream = recogniser.createStream();
  stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
  await recogniser.decodeAsync(stream);
  return recogniser.getResult(stream).text;
}
