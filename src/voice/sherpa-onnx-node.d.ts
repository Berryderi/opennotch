// The package ships JavaScript only; these are the parts engine.ts and gaze/kwsWorker.ts use.
declare module "sherpa-onnx-node" {
  export interface OfflineStream {
    acceptWaveform(wave: { samples: Float32Array; sampleRate: number }): void;
  }
  export class OfflineRecognizer {
    static createAsync(config: unknown): Promise<OfflineRecognizer>;
    createStream(): OfflineStream;
    decodeAsync(stream: OfflineStream): Promise<void>;
    getResult(stream: OfflineStream): { text: string };
  }
  export interface OnlineStream {
    acceptWaveform(wave: { samples: Float32Array; sampleRate: number }): void;
  }
  /** Throws if the config does not validate (e.g. a model file is missing). */
  export class KeywordSpotter {
    constructor(config: unknown);
    createStream(): OnlineStream;
    isReady(stream: OnlineStream): boolean;
    decode(stream: OnlineStream): void;
    getResult(stream: OnlineStream): { keyword: string };
    reset(stream: OnlineStream): void;
  }
}
