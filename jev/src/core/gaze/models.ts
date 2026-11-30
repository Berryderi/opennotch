import path from "node:path";
import type { VoiceModel } from "../voiceModel";

/**
 * MediaPipe face landmarker (Apache-2.0), used to find the nose direction for gaze mode. Hosted on
 * Google Storage, not Hugging Face, so it is pinned by its own URL (a fixed "generation", Google
 * Storage's object version) rather than by repo/revision. Downloaded with the same pinned,
 * hash-checked downloader as the voice and match models.
 */
export const FACE_MODEL: VoiceModel = {
  id: "face-landmarker",
  files: [
    {
      name: "face_landmarker.task",
      bytes: 3_758_596,
      sha256: "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff",
      url: "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task?generation=1683136941916318",
    },
  ],
};

/**
 * sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01 (k2-fsa; weights Apache-2.0; trained on
 * GigaSpeech), used to hear the "open" keyword. Hosted at a third-party re-upload
 * (`mobilebytesensei/sherpa-onnx-kws-zipformer-gigaspeech-3.3M`); every file below is byte-identical
 * to the official k2-fsa/sherpa-onnx `kws-models` release, so the hashes are what's trusted, not the
 * uploader.
 */
export const KWS_MODEL: VoiceModel = {
  id: "kws-zipformer-gigaspeech-3.3m",
  repo: "mobilebytesensei/sherpa-onnx-kws-zipformer-gigaspeech-3.3M",
  revision: "e8ca74a794ce66e38a100e7c60c0214189ff4100",
  files: [
    {
      name: "encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
      bytes: 4_807_159,
      sha256: "1e721676515bcd42a186979733981213c66c80db680e1cc582dfedf3be76e678",
    },
    {
      name: "decoder-epoch-12-avg-2-chunk-16-left-64.onnx",
      bytes: 1_063_189,
      sha256: "f61ebd3eed3773a44d088d53dfae92dbb6aec4839f4dcaee2d402414741663a3",
    },
    {
      name: "joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx",
      bytes: 163_380,
      sha256: "eae9da0c7e1e6c6a3f4cc42d167899c388f6c6701b94cb96320e4f55df79624c",
    },
    { name: "tokens.txt", bytes: 5_006, sha256: "fd2ded4050a55d2b1578870ba8697d02371980217806b7558bd0a5cc60f3ba53" },
  ],
};

export function faceModelDir(appData: string): string {
  return path.join(appData, "gaze", FACE_MODEL.id);
}

export function kwsModelDir(appData: string): string {
  return path.join(appData, "gaze", KWS_MODEL.id);
}
