# Credits

OpenNotch started at the Terminal X26 hackathon in Toronto on November 28, 2026, as a team project.

## People

- **Andrei Marinescu**: idea, direction, owner.
- **Hudson**: brought the hackathon version up on a real Mac, and worked on OpenNotch after it.

Much of the code was written with Claude Code.

## Built with

npm packages. The licence is what each package declares in its own `package.json`:

| Project | Used for | Licence |
|---|---|---|
| [Next.js](https://github.com/vercel/next.js) 16.4.6 | the web app and local server | MIT |
| [React](https://github.com/facebook/react) 19.3.0 | the phone and PC pages | MIT |
| [Electron](https://github.com/electron/electron) 44.9.1 | the desktop app | MIT |
| [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) 1.13.8 (`sherpa-onnx-node`) | speech to text and text to speech, on the PC | Apache-2.0 for sherpa-onnx itself. Its prebuilt native binaries may contain other third-party components with their own licences. What the Windows binaries contain, and what redistributing them requires, has not been checked |
| [node-llama-cpp](https://github.com/withcatai/node-llama-cpp) 3.22.4 | runs the small matching model | MIT |
| [Anthropic TypeScript SDK](https://github.com/anthropics/anthropic-sdk-typescript) 1.14.0 | the optional Claude model | Apache-2.0 |
| [node-qrcode](https://github.com/soldair/node-qrcode) 1.5.4 | QR codes | MIT |

Development tools include TypeScript (Apache-2.0), ESLint, esbuild and Vitest (MIT). The full dependency tree is in `package-lock.json`.

Note on LGPL: Next.js can pull in [sharp](https://github.com/lovell/sharp), whose prebuilt libvips packages are LGPL-3.0-or-later. They are not included in this source repository. Anyone who distributes a build or installer with them needs to meet the LGPL's terms.

## Models

Downloaded to your PC when used. Not included in this repository.

| Model | Used for | Licence |
|---|---|---|
| Parakeet TDT 0.6B v2, by NVIDIA, [int8 packaging for sherpa-onnx](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8) | speech to text | CC BY 4.0, as declared on the model pages of [NVIDIA](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2) and of the [sherpa-onnx int8 package](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8), including the exact revision we download (read 2026-12-16) |
| [Kokoro v1.0, packaged by sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models) | the spoken voice, optional | The download's `LICENSE` file is Apache-2.0. It also ships `espeak-ng-data`; espeak-ng is a GPL-3.0 project, and what that means for this data is UNVERIFIED |
| bge-small-en-v1.5, by BAAI, [GGUF by ggml-org](https://huggingface.co/ggml-org/bge-small-en-v1.5-Q8_0-GGUF) | matching what you say to apps | MIT, as declared on the model pages of [BAAI](https://huggingface.co/BAAI/bge-small-en-v1.5) and of the [ggml-org GGUF package](https://huggingface.co/ggml-org/bge-small-en-v1.5-Q8_0-GGUF), including the exact revision we download (read 2026-12-16) |

## Works with, not included

- [Tailscale](https://tailscale.com): the private network between your phone and your PC.
- [Ollama](https://ollama.com): runs the local model.
- [VoiceOS](https://voiceos.com) and [BlackHole](https://github.com/ExistentialAudio/BlackHole) by Existential Audio: what the hackathon version ran on. The Windows app uses neither.
