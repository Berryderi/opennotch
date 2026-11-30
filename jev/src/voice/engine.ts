import { OfflineRecognizer } from "sherpa-onnx-node";
import { SAMPLE_RATE } from "../core/voice";
import { recogniserConfig } from "../core/voiceModel";

export type Recogniser = OfflineRecognizer;

/** Loads the Parakeet files in `dir` (see VOICE_MODEL). Takes 6-7.6 s, off the JS thread, so it is done once per run. */
export function loadRecogniser(dir: string): Promise<Recogniser> {
  return OfflineRecognizer.createAsync(recogniserConfig(dir));
}

/** Samples must be a plain Float32Array: Electron refuses native-owned buffers. */
export async function recognise(recogniser: Recogniser, samples: Float32Array): Promise<string> {
  const stream = recogniser.createStream();
  stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
  await recogniser.decodeAsync(stream);
  return recogniser.getResult(stream).text;
}
