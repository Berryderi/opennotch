# Jev

The part of OpenNotch that does what you say. It runs inside OpenNotch's desktop app on Windows and takes commands
only from the paired phone: no window of its own, no hotkey, and the PC's microphone stays off. Its bridge is a small
server on `127.0.0.1` with a new token at every start (`bridge.json` in the data folder).

It grew out of jev-launcher, a launcher typed into a bar. That app is gone. Some of its code is still here (the
catalog of apps and pages, the matching model, parts of voice control made for on-screen use).

## How a command runs

1. The phone's clip is turned into text on the PC (Parakeet, through sherpa-onnx).
2. Fixed commands ("close this window", "scroll down") run straight from the grammar.
3. Other requests go to a planner on the local model, or to the PC agent, which works one tool at a time
   (`src/core/agent`).
4. Anything that can't be undone waits for "confirm" on the phone, showing what will happen. Which tools ask is set
   in code, not by the model.

## Settings

`config.json` in `%APPDATA%\OpenNotch\jev\` (the app's data folder, then `jev`).

| Field | What it is |
|---|---|
| `voiceAi` | The local planner and agent, default `true` |
| `voiceAiModel`, `voiceAiPort` | The Ollama model (default `qwen3:8b`) and its port (default `11434`) |
| `voiceAgent` | The PC agent, default `true` |
| `voiceAgentCommands` | Lets the agent run PowerShell commands, each after "confirm"; default `false` |
| `voiceAgentBrain` | `"local"` (default) or `"claude"`; saving or removing a key on the PC page sets it |
| `voiceAgentCloudModel`, `voiceAgentCloudDailyUsd` | The Claude model, and the day's spending cap (default `1.00`) |
| `chromeProfiles`, `personalProfiles`, `websites`, `folders`, `aliases` | Names for the things you ask to open |
| `controlMode`, `gazeMode`, `gazeIdleMs` | Old names, now only used to work out how long voice control stays on |

## What leaves your PC

- Model downloads from Hugging Face, each a pinned file checked against its published hash.
- With `voiceAgentBrain: "claude"` and a saved key: for each request the agent handles, what you said, your open
  window titles and what the agent reads to answer (screen text, file names, a file's text, a picture of the screen)
  go to Anthropic. The key is kept encrypted with Windows (`safeStorage`) and is never logged.
- Websites you ask for open in Chrome, which is Chrome's traffic.
- An email draft or calendar event the agent opens carries its text in the address that opens, so it goes to Google
  (Gmail, Google Calendar) as soon as the page loads, before anything is sent or saved. With the mail app instead of
  Gmail, the draft's text is in the link that app receives.

Logs hold counts, timings and outcome codes, not what you said.

## Develop

Run from the repository root.

```sh
npm run jev:test
npm run jev:typecheck
npm run jev:build
```

In `jev/`, `npm run eval`, `npm run eval:voice` and `npm run seed:voice` are developer tools for measuring the matcher
and the speech model.

## Limits

- Windows only, English only.
- Without Ollama and its model, only the fixed commands work.
- A command window is known by its app, not by the shell inside it; where Enter can't be shown safely, it isn't
  pressed.
- Words that make a click ask first (delete, send, pay…) are English only.

## Credits

- Speech recognition: [Parakeet TDT 0.6B v2](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2) by NVIDIA, licensed
  [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/); int8 ONNX export by the sherpa-onnx maintainer
  (`csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8`), run with [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx).
