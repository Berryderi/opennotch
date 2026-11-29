// Browser only: turn a phone clip (webm/opus, mp4/aac...) into the 16 kHz mono PCM16 WAV jev's bridge wants.
import { JEV_MAX_SECONDS, JEV_RATE, encodeWavPcm16 } from "./wav";

export async function clipToWav16k(clip: Blob): Promise<Blob> {
  const decoder = new AudioContext();
  try {
    const decoded = await decoder.decodeAudioData(await clip.arrayBuffer());
    const seconds = Math.min(decoded.duration, JEV_MAX_SECONDS);
    // Rendering through a 1-channel, 16 kHz OfflineAudioContext does the resample and the mono mix-down.
    const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(seconds * JEV_RATE)), JEV_RATE);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    return new Blob([encodeWavPcm16(rendered.getChannelData(0)) as BlobPart], { type: "audio/wav" });
  } finally {
    void decoder.close().catch(() => undefined);
  }
}
