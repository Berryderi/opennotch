// The part of sherpa-onnx-node (1.13.8, no types of its own) that src/lib/desk/kokoro.ts uses: offline text to speech.
declare module "sherpa-onnx-node" {
  export interface GeneratedAudio {
    samples: Float32Array;
    sampleRate: number;
  }
  export class OfflineTts {
    static createAsync(config: unknown): Promise<OfflineTts>;
    readonly numSpeakers: number;
    readonly sampleRate: number;
    generateAsync(request: { text: string; sid: number; speed: number }): Promise<GeneratedAudio>;
  }
}
