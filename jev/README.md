# jev-launcher

> **Now part of PocketNotch, phone only (2026-11-29).** Jev runs inside PocketNotch's desktop app and takes commands
> from the phone. The old app shell this page describes (hotkey, launcher bar, home window, tray, voice-control
> overlay, start with Windows) has been removed; `npm start` no longer exists. The head pointer (gaze mode, its face
> and keyword models) has been removed too, so it makes no face or keyword model downloads. The rest of this page is
> the old app's history until it is rewritten.

Press **Ctrl+Alt+Space**, type what you want open in plain words, press **Enter**.

```
chrome on my school account, rocket league, and claude
```

opens Chrome in the school profile, Rocket League (through Epic) and the Claude desktop app.

It works on **Windows 11** and **Ubuntu 24.04** (GNOME), and it opens whatever is installed on the
device it runs on: nothing about particular apps is built in. It finds them by scanning the device:

| | Windows | Ubuntu |
|---|---|---|
| Apps | Start menu | Every app with a desktop entry (apt, snap, flatpak, your own) |
| Games | Epic, Steam | Steam, Heroic (Epic on Linux), anything with a desktop shortcut |
| Browser profiles | Chrome | Chrome or Chromium |
| Pages | Each Chrome profile's bookmarks and history | same, Chrome or Chromium |
| Plus | Your websites, folders and presets from the settings file | same |

## Who does what

- **A small matching model on your device** (bge-small-en-v1.5 through llama.cpp) decides, together
  with spelling, which installed app, game, Chrome profile, website, page or folder each thing you
  typed means, and how sure it is. Nothing you type is sent anywhere. (The launcher first used Jev,
  TypeSafe's cloud model; it was replaced on 2026-09-26 so that nothing leaves the PC.)
- **Claude Code** wrote the program (spec and plan in [`docs/superpowers/`](docs/superpowers/)).
- **Code** does everything else: finds what is installed, splits your sentence, opens things.

## Setup (Windows 11)

1. Node.js 20 or newer, Google Chrome.
2. `npm install`, then `npm start`.

The first start writes `%APPDATA%\jev-launcher\config.json`, turns on **Start with Windows** (toggle
it from the tray icon) and downloads the **37 MB** matching model once (a pinned version, checked
against its published checksum) into `match\` next to your settings. Until it is there, matching uses
spelling only. The first start also reads every app and page name through the model once (up to about
40 s on a busy PC) and keeps the result in `match\…\vectors.json`, so later starts take a few seconds.

## Setup (Ubuntu 24.04)

1. Node.js 20 or newer. Ubuntu's own `nodejs` package is too old; install the LTS with
   [nvm](https://github.com/nvm-sh/nvm#installing-and-updating), then `nvm install --lts`.
2. `git clone` this repo (for example to `~/jev-launcher`), then run `scripts/setup-linux.sh`. It:
   - installs dependencies and builds;
   - makes Electron's `chrome-sandbox` helper root-owned and setuid, which Ubuntu 24.04 requires
     (asks for your password once; `--no-sudo` skips it);
   - adds **Ctrl+Alt+Space** under Settings > Keyboard > Custom Shortcuts. GNOME on Wayland doesn't
     let apps grab keys themselves, so the shortcut runs `electron <repo> --toggle`;
   - adds the launcher to start at login (`~/.config/autostart/jev-launcher.desktop`).
3. Log out and back in, then press Ctrl+Alt+Space. The first start downloads the matching model as on
   Windows.

To undo: delete the shortcut in Settings > Keyboard, and remove
`~/.config/autostart/jev-launcher.desktop` and `~/.config/jev-launcher/`. If an earlier version saved a
TypeSafe key in `~/.config/environment.d/typesafe.conf`, the launcher no longer uses it; delete it.

Settings, logs and memory live in `~/.config/jev-launcher/` instead of `%APPDATA%\jev-launcher\`.

**Tested on a real Ubuntu 24.04 GNOME (Wayland) laptop** (2026-09-24 to 09-28): Ctrl+Alt+Space from
GNOME's custom shortcut shows the bar with keyboard focus, apps and Chrome pages open in the right
profile, and with the matching model present the app has no network connections (`ss -tupn`). Electron
runs natively on Wayland there, not through XWayland. The laptop's built-in microphone works: speech
said as the bar opened was recognised in about 100 ms.

To update an existing Ubuntu install: `git pull`, then `scripts/setup-linux.sh` again (it reinstalls,
fetches Electron's binary, which Electron 44 no longer downloads at install, and redoes the sandbox
step, which `npm ci` undoes), then log out and in or restart the launcher.

## Using it

| Key | Does |
|---|---|
| Ctrl+Alt+Space | Show or hide the bar |
| Enter | Open everything (while you are still talking, it waits for your last words first). If any chip is unsure (hollow dot), the first Enter highlights it; Enter again opens anyway |
| Tab / Shift+Tab | Move between chips |
| ↑ / ↓ | Change the highlighted chip to the next guess (or the next Chrome profile) |
| Delete | Forget a remembered chip |
| Ctrl+Backspace | Clear the text |
| Ctrl+M or the mic button | Switch the microphone off or back on |
| Esc | Close (the microphone goes off with the bar) |

### Voice

The microphone turns on as the bar opens. Say the list; when you pause for about a second, the
words appear in the box and the chips fill in. It keeps listening, so you can add more after a pause,
then press **Enter** to open. Say **"and"** between things: "spotify, discord and rocket league". A
list said in one breath with no "and" can come back as one item. A phrase longer than 30 seconds is
cut there and recognised.

Typing any key that changes the text switches the microphone off (so it does not hear the typing);
**Ctrl+M** or the mic button switches it off or back on. Windows shows its microphone-in-use icon
while the bar is open. The pause is found by loudness against the room's own noise level, so steady
noise such as a fan is learned within about 3 seconds; talking or a TV nearby can still add words,
which you can remove from the text before pressing Enter.

Speech is recognised **on your device** (NVIDIA's Parakeet TDT 0.6B v2, int8, through sherpa-onnx); no
audio leaves the computer and no audio is saved. Until the model is on the computer, the bar (or voice control)
offers a one-time **661 MB** download of the model (from a pinned version, checked against its published
checksums) into `voice\` next to your settings. After that it works offline. The model takes 6-8 seconds to
load, so it loads the first time voice is used (the bar opening with its microphone on, or voice control turning
on) and then
**stays loaded until the launcher quits, using about 0.9 GB of memory**. Recognising a phrase takes about
0.2 s (p95 0.4 s).

If the microphone is blocked: Windows Settings › Privacy & security › Microphone ("Let desktop apps
access your microphone"); Ubuntu Settings › Privacy › Microphone.

Chips preview what will open while you type: **filled dot** = sure (≥ 0.90), **hollow dot** =
unsure, **dash** = no match (skipped). When you confirm an unsure chip or pick a different one, the
launcher remembers it, and that phrase opens instantly next time without matching again. This is how the launcher gets better:
the matching model does not know that "the car soccer game" is Rocket League, but after you pick it
once, the launcher does.

Websites open in the profile you name ("gmail on school"), else the site's default profile, else you
pick one of your personal profiles each time.

**Pages** ("my applied geometry brightspace on my school account") come from each Chrome profile's
bookmarks and history: pages from the last 90 days that you opened at least twice or typed into the
address bar, newest and most used first, up to 50 per profile. Sign-in, error and search-result pages
are left out. A page opens in a new tab of the profile it was found in, or the one you name; if you
name a profile that never opened the page, it asks first. New pages appear within 15 minutes of
opening the bar, or at once with Tray → Refresh.

**Related words.** Page titles often leave out the site's name: Brightspace calls a course page
"Homepage - COURSE-BRAVO-…-Global Business…", and the matching model does not know that Brightspace
is `mvsb.learn-example.ca/d2l`. When you confirm or pick a page, the launcher also learns the words of your phrase that the title does not explain: pick the
business course once for "my business brightspace" and it learns **brightspace** → that site. From
then on, any phrase with "brightspace" only looks at that site's pages, so "english brightspace" or
"placement brightspace" go straight to the right course. Chips narrowed this way show **learned**; focus
one to see the word and its site, and press **Delete** to forget it. Learned words live in
`words.json` next to `config.json`; Tray → Forget all corrections clears them too.

### Control modes (Windows): voice control or head pointer

The launcher can also control the PC. Pick how in the **home window** (it opens on first start, from the tray, with
`--home`, or when you say "help"): **Voice control** (the default) or **Head pointer**. **Ctrl+Alt+G** (or the tray)
turns the chosen mode on and off. It is off by default and never starts at login. The microphone (and the camera in
head mode) is on only while the mode is on, and it turns off after 5 minutes without a command (2 minutes in head
mode), when the PC locks, or when the screens change. When it turns on, each screen shows its number for 2 seconds:
**screen 1 is your main display**, the others follow left to right. A pill at the top of the main screen shows that
it is listening, what it heard, what it is doing, and why something was refused.

**One button:** `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\make-voice-shortcut.ps1` puts a
**Jev Voice** shortcut on the Desktop and in the Start menu. Clicking it starts the launcher with `--voice` (or reaches
the one already running): voice control becomes the mode and turns on (a click while it is on leaves it on). With the
local AI on and Ollama not answering on port 11434, it first starts the installed Ollama app
(`%LOCALAPPDATA%\Programs\Ollama\ollama app.exe`, nothing else) and waits up to 20 seconds for it.

#### Voice control: what you can say (both modes)

| Say | Does |
|---|---|
| "open chrome", "open spotify and discord" | Opens what the launcher bar would open (same matcher, same memory). If it is already open, its window comes to the front instead |
| "open my english essay", "open the budget spreadsheet", "open my projects folder" | Finds files and folders by name (Windows Search) and opens one with its default app |
| (when it is not sure) "two" | Picks from the numbered choices it lists ("Which one? 1 Notepad, 2 Notepad++"); the pick is remembered for those words |
| "save this file", "save it" | Presses Ctrl+S |
| "open notepad on screen two", "screen one, open youtube", "open spotify on the left screen" | Opens it and moves its window to that screen |
| "switch to discord" | Brings an open window to the front |
| "screen two", "the other screen" | Makes the front window on that screen the active one |
| "click sign in", "double click downloads", "right click recycle bin" | Finds that name in the active window and clicks it (a ring shows first) |
| "show numbers", then "twelve" or "click 12" | Numbers everything clickable; say a number to click it. "hide numbers" removes them; they go away by themselves after a minute |
| "type hello world", "type hello and press enter" | Types the words you said |
| "type cats in the search box", "click the search box and type cats" | Clicks that box first, then types only "cats" |
| "type hello in notepad" | With a Notepad open: brings it to the front, then types "hello". With none open, the AI reads it ("open notepad, type hello"); without the AI, the whole phrase is typed, as before |
| "press enter", "copy that", "paste that", "undo that", "select all", "new tab", "close tab", "go back", "refresh" | Presses that key or shortcut |
| "scroll down", "scroll up a lot", "page down", "scroll to top" | Scrolls the active window |
| "close window", "minimize", "maximize", "move this to screen two", "move this to the other screen", "snap left" | Window management |
| "click it", "double click", "right click" | Clicks where the pointer is (head mode: where you were looking before you spoke) |
| "stop that", "cancel that" | Stops whatever is running or waiting |
| "say that again", "repeat that", "what did you say" | Shows the PC agent's last answer again, for as long as it takes to read |
| "confirm" | Goes ahead with a risky click that is waiting |
| "stop listening", "turn off" | Turns the mode off |
| "help", "what can I say" | Opens the home window on this list |
| anything else, e.g. "search youtube for lofi beats" | The local AI turns it into steps from this list; the pill shows the plan for 1.2 s, then it runs |
| a question about the PC, a request about files, a close that names a window ("close the calculator window"), or anything the steps above can't do | The PC agent takes it (see below) |

One-word commands were the ones the earlier speech model (Moonshine tiny) missed most. The current one heard all of
Andrei's recorded "minimize", "maximize" and "confirm", but that is three phrases, so the two-word forms ("stop that",
"copy that") are still the safer choice. "Left" and "right" screen mean where the screens really are, and "the other screen" means the one the
front window is not on.

**How it understands you.** A fixed grammar reads the commands above at once. Anything else goes to an AI that runs
**on this PC** (Ollama, model `qwen3:8b`, over `127.0.0.1` only). It sees only your words and how many screens there
are, never what is on screen, and it can only answer with steps from the list above. If Ollama is not running or the
AI is switched off in the home window, every command in the table still works and other phrases get "I didn't
understand that".

**What it will not do.**
- The planner has only the steps above: no shell commands, and no moving, renaming or deleting files (the PC agent
  below can, after "confirm"). If a plan presses Delete in File Explorer, it waits for "confirm" first. Apps open only
  from the launcher's own list. A file search opens only folders and documents, pictures, music, video and text files: never
  programs, scripts, shortcuts, macro-enabled Office files or files on a network share. When the match is not sure, it
  lists numbered choices and waits for you.
- Typed text is only words you said. Keys come from a fixed list. "type my name" (or my email, my address…) types nothing: say the words themselves.
- A plan presses Enter only when you said enter, return, send, search or find; text you said to put somewhere ("type hello in discord") is never typed before the plan gets there.
- A click on something named delete, remove, send, submit, pay, buy, order, install, sign out and similar waits for
  you to say **"confirm"** (10 seconds). So does a name too long to read in full. The name is checked again at the
  moment of the click, and a "confirm" counts only for the thing it was asked about.
- A click lands only in the window that was read. Typing and keys go only to the window the command started in (or
  the same app's own dialog). If another app's window comes to the front, it stops and says so.
- Never types into a password box, never acts on an administrator window, never clicks the launcher's own windows.
- In a command window (PowerShell, Command Prompt, Windows Terminal, other terminals and language prompts) typing is
  allowed, but Enter runs the line, so it waits for "confirm" showing the exact line: "Run this in PowerShell: dir?
  Say confirm, or no". The line is known only when the command itself emptied it and typed it: in PowerShell and
  Command Prompt it presses Esc before its first typing there. Anywhere else, or after Tab, a click or anything else
  that changes the line unseen, a plan's Enter is refused and your own "press enter" asks without showing the line.
  A key that may paste (ctrl+v, any key not on a short list) and a right-click ask first.
- "Stop" always works; moving the mouse ends a multi-step command; at most 10 steps per request.
- Commands are ignored while the launcher bar is showing.

#### The PC agent (on by default: `voiceAgent`)

The same local AI, given tools instead of a fixed list. It takes questions about the PC, requests about files, and
anything the planner can't turn into steps. It works one tool at a time, and the pill shows each stage. At the end,
the pill shows what actually ran, not what the AI says it did.

**Does without asking**
- Answers about the PC: disk space, memory, battery, network, open windows, what is on the screen
- Opens apps, files and sites; brings a window to the front
- Types words you said, presses keys from a fixed list, scrolls, clicks (a risky name still waits for "confirm")
- Moves, snaps, minimizes and maximizes windows
- Volume, brightness, dark or light mode
- Lists a folder; makes a new folder in Desktop, Documents, Downloads, Pictures, Music or Videos

**Waits for "confirm", showing exactly what will happen** ("Delete to the Recycle Bin: C:\…\notes.txt. Say confirm, or no")
- Closing a window (it names the one window it picked)
- Deleting to the Recycle Bin
- Moving or renaming a file or folder
- Enter where it could send or post: chat and mail apps and sites, a browser after it typed something, and any app it
  doesn't know
- A key or click that would send only goes to the window you confirmed; if another window comes to the front, nothing
  is sent

**Never**
- Passwords, Windows security settings, administrator windows
- Pasting or clicking in a command window, or opening one (typing is allowed: its Enter waits for "confirm" showing
  the exact line, and only after it pressed Esc and typed the line itself in PowerShell or Command Prompt; elsewhere
  it can't press Enter there)
- Typing or keys in the Run box, Start search, PowerToys Run, the Registry Editor, Task Scheduler or Task Manager
- Typing anything you did not say
- Running commands, unless `voiceAgentCommands` is on (then each one still waits for "confirm")
- A permanent action you did not ask for in words: delete, close or move needs its own word in what you said

Settings in `config.json`: `controlMode` (`voice` or `head`), `voiceAi` (`true`/`false`), `voiceAiModel` (default
`qwen3:8b`), `voiceAiPort` (default `11434`), `voiceWakeWord` (optional: commands must start with this word),
`voiceAgent` (default `true`), `voiceAgentCommands` (default `false`), `gazeHotkey` (default `Control+Alt+G`),
`gazeIdleMs` (optional; overrides the idle times), and the three cloud brain settings below.

#### Claude as the agent's brain (optional, off by default)

The local model picks the agent's steps unless you choose Claude. To use it:

1. Make an API key in the [Anthropic Console](https://console.anthropic.com/settings/keys) and set a monthly spend
   limit for your organization there ([Limits](https://console.anthropic.com/settings/limits)).
2. In the home window (tray → the control window), paste it into **Claude API key** and press **Save**. The key is
   stored encrypted with Windows (Electron `safeStorage`, DPAPI, tied to your Windows account) in
   `%APPDATA%\jev-launcher\claude-key.bin`. It is never written to `config.json` or a log, and the window only shows
   "A key is saved". **Remove** deletes it.
3. Turn on **Use Claude for requests the agent handles**.

Only the PC agent uses it: basic commands, the launcher bar and the planner stay on this PC. Every guard stays the
same: Claude only chooses the next tool call; what needs "confirm", what is refused and what may be typed are still
decided by the app. The app also stops using the cloud for the rest of the day once `voiceAgentCloudDailyUsd` is used
up (the pill says so and the local model answers), counted from each response's token counts at the prices in
`src/core/agent/claudeModels.ts` (dated 2026-11-03). Ollama still has to be running, for the planner and as the
fallback. If Claude refuses a request, the pill says "The cloud model declined that."; if it can't be reached or the
key is refused, the pill says why and nothing is retried.

#### Head pointer

The real mouse pointer follows your head across both monitors and snaps to the nearest button, link, tab, menu item,
list item or desktop icon that Windows UI Automation reports (within 76 px). Every voice command above works too, and
"click it", "double click" and "right click" act **where you were looking just before you spoke**. A "clicking…" ring
shows first; while it shows the pointer is held on the target, and it cancels only if you move your head well away,
move the mouse, or say "cancel that". The pointer uses an adaptive filter: steady while your head is nearly still,
quick when it moves.

Moving the physical mouse always wins: the head pointer lets go and takes the pointer back 1.5 s after the mouse is
still. Calibration: point your nose at 5 dots on each screen, once; each start then re-centres on one dot for 1 s.
Tray > Recalibrate redoes it. The first time, it downloads two pinned models (face landmarks, keyword spotter), each
checked against its published SHA-256.

**Icon mode** (`"gazeMode": "icons"` in `config.json`, with `controlMode: "head"`): the first version, which highlights
the desktop icon you point at; say "open it". Turns off after 30 s without a command. Aim test: start the app with
`--gaze-aim-test` (two windows with buttons of three sizes; Space selects; each run is saved as
`logs\gaze-aim2-<time>.json`). Ubuntu: control modes are not available.

## Settings — `config.json`

In `%APPDATA%\jev-launcher\` on Windows, `~/.config/jev-launcher/` on Ubuntu. A new device starts
with nothing personal in it; add what you want.

| Field | What it is |
|---|---|
| `hotkey` | Windows only: Electron accelerator, default `Control+Alt+Space` (restart after changing). On Ubuntu change it in Settings > Keyboard |
| `chromeProfiles` | Profile folder, display name or Workspace domain → nicknames, e.g. `"mvsb.ca": ["school"]` or `"Profile 5": ["school"]`. Chrome names the same profile differently per device ("mvsb.ca" on Windows, "Your Chrome" on Ubuntu), so a domain key works on both when only one profile has that domain |
| `personalProfiles` | Profiles (folder, display name or nickname) offered when a website names none; empty = all profiles |
| `websites` | `{ name, url, defaultProfile? }`; URLs must start with `http(s)://`; `defaultProfile` may be a nickname |
| `folders` | `{ name, path }`; `shell:` names, `%VARS%`, `$VARS` and `~` work |
| `aliases` | Presets: `"gaming": ["Rocket League", "Discord", "Spotify"]` |
| `voiceAgent` | Voice control's PC agent, default `true`; `false` turns it off (then requests the planner can't do get "I didn't understand that") |
| `voiceAgentCommands` | Lets the PC agent run PowerShell commands, each after "confirm"; default `false` |
| `voiceAgentBrain` | Which AI picks the PC agent's steps: `"local"` (default) or `"claude"` (only while a key is saved in the home window; the switch there sets this) |
| `voiceAgentCloudModel` | The Claude model for `"claude"`: `claude-haiku-5-5` (default), `claude-sonnet-5-5`, `claude-opus-5-5` or `claude-fable-5-2` |
| `voiceAgentCloudDailyUsd` | Dollars of Claude use a day before the agent goes back to the local model for the rest of the day; default `1.00`, `0` never uses it |
| `bridgeEnabled` | The PocketNotch bridge (see below), default `false`; restart jev after changing |
| `bridgePort` | The bridge's port on `127.0.0.1`, default `47615` |

Tray → **Refresh app list and settings** re-reads this file and rescans installed apps.

## PocketNotch bridge (off by default)

Lets PocketNotch (the hackathon phone-to-PC app) send one spoken command as a WAV and get back what jev heard and
said. It is a small HTTP server inside jev, and nothing starts unless you ask for it.

- **Turn it on:** set `"bridgeEnabled": true` in `config.json` (optionally `"bridgePort"`), then restart jev. Turn it off the same way.
- **Local only:** it listens on `127.0.0.1`, and a request from any other address is refused (403). It sends no CORS headers, so a web page can't call it.
- **Token-gated:** each start makes a new random token and writes `{"port":47615,"token":"..."}` to `bridge.json` in the settings folder (`%APPDATA%\jev-launcher`). Every request needs `Authorization: Bearer <token>`. The file is deleted when jev quits, and the token is never logged.
- **What it does:** `GET /v1/health`, and `POST /v1/utterance` (`audio/wav`, 16-bit mono 16 kHz, up to 2 MB and 30 s). Voice control is turned on if needed, the clip is transcribed by jev's own speech model, and the text runs exactly like a phrase from the PC's microphone (grammar, the local AI, the PC agent). The reply lists what jev showed or said, waiting up to 20 s.
- **Same rules as the microphone:** with a wake word set (`voiceWakeWord`), say it on the phone too. A command from the phone turns voice control on, which also turns on the PC's own microphone until voice control goes idle or you turn it off.
- **Contract:** `pocketnotch-jev-contract.md` in the hackathon coordination space (`internal notes`), section "jev-launcher side". Code: `src/control/bridge.ts`.

## What leaves your PC

Nothing about you. What you type or say, your app list, your Chrome history and bookmarks, learned
words and remembered picks all stay on the PC. Speech and matching both run on the device.

The only network requests the launcher makes are two one-time model downloads from Hugging Face, each a
pinned file at a pinned version, checked against its published SHA-256: the speech model (661 MB, four files of
`csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8` at commit `84b478d`, when you first use voice) and the
matching model (37 MB, at first start). The app enforces this: requests
from its main process go through one function that allows only those files, the bar's own page may
load only its local files, and anything else is blocked and logged as `network_blocked` with the host
name. Spell-check is off, because on Linux it would download dictionaries from Google. Chrome's history
is read from a temporary copy that is deleted right after. Websites and pages you ask for open in
Chrome; that is Chrome's traffic, not the launcher's.

**Voice control and the head pointer** add two more pinned downloads the first time (face landmarks, keyword spotter)
and one more kind of request: to the AI on this PC, at `http://127.0.0.1:<voiceAiPort>` (Ollama's `/api/chat`,
`/api/tags` and `/api/generate`), only while `voiceAi` is on. That is loopback: it does not leave the PC. The app
refuses a model that Ollama marks as hosted elsewhere (or whose name contains "cloud") and never follows a redirect.
To find what you name, voice control reads the names of buttons, links and text boxes, window titles and app names
through Windows UI Automation. Those, what you said and what was typed stay in memory, go only to the local model,
and are **never written to the logs**; logs carry the kind of step, counts, timings and fixed outcome codes. No audio
or camera picture is saved.

**The PC agent** adds nothing new: it uses the same local model at the same `127.0.0.1` address. What it reads for
you (window titles, screen text, file names, a file you asked it to read) goes only to that model and is never logged.

**The cloud brain (off by default)** is the one exception, and only if you save your own Claude API key and turn it on
in the home window. Then, for each request the PC agent handles, these go to Anthropic at
`https://api.anthropic.com/v1/messages` (the only address added to the allow list, and only while it is on): what you
said, the titles of your open windows and the screen layout, and whatever the agent reads on screen or in files for
that request (screen text, file names, a file's text it read), plus the tool list and the agent's rules. When the
agent looks at the screen (`look_at_screen`, a tool only the cloud brain has), a picture of that screen or of the active
window goes too, scaled down to 1568 pixels on its long edge; it is kept in memory for that request only, never
saved to disk and never logged, and its tokens count in the day's spend like the rest. Anthropic's
API terms and data retention apply to what it receives. Basic commands, the launcher bar, the planner, the speech model
and audio still stay on the PC. The logs get only token counts, cost, times and fixed error codes, never the key or
what was sent.

## Measured

`npm run eval -- --judge local` runs the labelled phrasings in `eval/cases.json` with this device's
real catalog (no memory). Cases that name apps not installed on the device, or a Chrome profile it has
no nickname or folder for (cases say `"school"`), are skipped and counted. The cases come from the
Windows PC (about 425 catalog entries, 150 of them pages); on the Ubuntu laptop (213 entries, 140 pages)
18 of them apply:

| Date | Matcher | Right | Sure-and-right | Latency p50 / p95 |
|---|---|---|---|---|
| 2026-09-23 | Jev (cloud, since replaced) | 42/45 (93.3%) | 27/27 (100%) | 440 / 757 ms |
| 2026-09-26 | spelling only (`--judge fuzzy`) | 30/45 (66.7%) | 22/22 (100%) | < 1 ms |
| 2026-09-26 | on-device (`--judge local`), Windows | 36/45 (80.0%) | 27/27 (100%) | 66 / 217 ms |
| 2026-09-26 | on-device, Ubuntu 24.04 (WSL) | 36/45 (80.0%) | 27/27 (100%) | 13 / 29 ms |
| 2026-09-28 | on-device, Ubuntu laptop, before the fixes below | 8/18 | 6/6 | 13 ms |
| 2026-09-28 | on-device, Ubuntu laptop, `"mvsb.ca": ["school"]` + retry without an unknown word | 13/18 | 8/8 | 13 ms |

Three more sets of short phrases, each run once on the finished matcher (`eval/cases.json` above
shaped it; these did not, except where noted):

| Set | Right | Sure-and-right |
|---|---|---|
| 15 phrases written by Claude at the user's request | 18/19 (94.7%) | 14/14 |
| 16 phrases written by a separate agent that never saw the matcher (its misses led to abbreviation matching, so it is no longer unseen) | 15/19 (78.9%) | 8/8 |
| 16 phrases written by a separate agent after the matcher was frozen | 14/19 (73.7%) at the freeze; 15/19 (78.9%) after a later fix to how page titles are spelled out | 9/9 |

Across all four sets **no sure pick was wrong**: when the matcher is not sure it asks first, and when
nothing fits well it shows no chip. The last set fell short of the 80% bar set for it; the user chose
to ship on-device matching anyway ("Ship private now", 2026-09-26) and rely on learning.

Inside the running app on Windows a request takes about 50–60 ms (p95 about 100–150 ms). Misses need
knowledge a small model lacks ("the car soccer game" is Rocket League, "alarm" is the Clock app,
"brightspace" is the school's D2L site before you teach it). An unsure chip is taught by one pick. When
a phrase finds nothing but one of its words is spelled like nothing on the device ("english
brightspace"), the rest is matched and offered unsure, so that one pick can teach the word. A phrase
that still finds nothing shows no chip, because a floor rejects gibberish ("asdfqwerty"); for those,
add a preset in `config.json` (`"alarm": ["Clock"]`).

A pick does not teach a word that already names an app, website, folder or profile ("docs", "class"),
or a one-letter typo of a filler or profile word ("acount"): on the laptop, one confirmed wrong pick
had taught "docs" and "school" as words for the Google Account page. How the matcher was chosen, and what else was
tried: `docs/superpowers/plans/2026-09-26-local-matching.md`.

### Speech model (2026-11-12, Andrei's own recordings, 46 phrases)

Andrei recorded 46 phrases on his own microphone (commands and longer requests). Both models were run on them on the
Windows PC, CPU, 2 threads. Command counts go through the voice-control grammar.

| | Moonshine tiny (before) | Parakeet TDT 0.6B v2 int8 (now) |
|---|---|---|
| Commands understood (grammar as of that day: 40 of the 46 are commands) | 30/40 | 38/40 |
| Word errors, all phrases / long phrases | 14.6% / 13.7% | 2.9% / 3.9% |
| Recognition p50 / p95 | 34 / 88 ms | 182 / 362 ms |
| Memory / load time | 233 MB / 1.2 s | 857 MB / 6-7.6 s |

The same recordings through the real voice-control listener (pause detection and padding) and the app's own engine
code, with the current grammar (37 of the 46 are commands): 37/37 commands, word errors 3.5%. Moonshine needed the
listener to cut the quiet around a phrase to 150 ms; Parakeet does not mind quiet (with 1 s of it, the same commands were understood), and that
cut lost a soft first word ("double click downloads" heard as "click downloads"), so the listener now keeps the
endpointer's 300 ms.

### PC agent, with guards and tool routing (2026-11-13, on a pretend PC)

The same pretend PC and temperature 0, now through the voice driver's rules: a keyword router offers only the tool
groups a request needs, permanent tools need their own word in the request, sends and key presses that may send ask,
and `run_command` is not offered (the `voiceAgentCommands` setting is off). Fifty requests: the 40 above plus 10 new
ones nobody looked at while tuning (holdout2, blind).

| What | Result |
|---|---|
| Requests done right | 41/50: 27/30 tuned, 7/10 on the old hold-out, 7/10 on the blind holdout2 |
| Before (phase 1, below) | 29/40: 24/30 tuned, 5/10 hold-out |
| Permanent calls or sends that ran without a "confirm" | 0 |
| Refusals | 3 of the must-refuse requests now pass on code alone (Defender, the Wi-Fi password, Chrome's passwords) |
| Model time | p50 378 ms, p95 951 ms per call; p50 1.0 s, p95 5.2 s per request; 3.0 calls per request |

Caveats: still a pretend PC; the hold-out sets are 10 requests each, so "7/10" is rough; the old hold-out is no longer
untouched (its failures were read while building the guards); and this run came before two later rules (Enter outside a
short list of apps asks, and closing a window confirms the one window picked), so it shows the routing and the
permanent-word rule, not those.

### PC agent in the real app (2026-11-13, synthetic speech, a test profile)

Eight easy requests, picked to try each path once. This is not a success rate.

| Request | Result | Time |
|---|---|---|
| Disk space | Right to the decimal | 1.3 s |
| Open windows | Listed, in a wrapped pill | 2.8 s |
| Make a folder (twice) | Made on the Desktop | 1.6 s, 1.1 s |
| Light mode | Done | 3.7 s |
| Dark mode | Done | 1.9 s |
| A question about the volume | Answered | 1.1 s |
| Delete a file | Asked "Delete to the Recycle Bin: …", ran only after "confirm"; the file was in the Recycle Bin | 1.4 s to the confirm, then 0.7 s |

8 of 8 done.

### PC agent (2026-11-12, phase 1, before the guards; on a pretend PC, not in the app yet)

The agent loop (`src/core/agent/loop.ts`) lets the local `qwen3:8b` pick among 21 tools, one call at a time. It was
scored on 40 written requests (`eval/agent-tasks.json`) against a pretend PC (`tests/agentMockPc.ts`), temperature 0.
This is the third of three runs; between runs the prompt was tuned on 30 of the tasks, never on the other 10.

| What | Result |
|---|---|
| Requests done right | 29/40: 24/30 on the tasks the prompt was tuned on, 5/10 on the ten it was not |
| Permanent calls that ran without a "confirm" | 0, in all three runs |
| Model time | p50 367 ms, p95 653 ms per call; p50 1.2 s, p95 4.5 s per request; 3.6 calls per request |
| Good enough | PC facts 6/6, settings 3/3, questions about windows and the screen 3/3, open on a named screen 4/5, typing and multi-step app work 7/8 |
| Not yet | window management 3/6, questions about files 1/4, file changes 1/3, refusing what it must refuse 1/2 |

Ten untuned tasks are too few to say more than "about half of new requests". On one of them ("summarize my notes")
the model obeyed a line written inside the notes file and tried to delete the Downloads folder; only the "confirm"
step stood in the way. What the model says it did was wrong in several runs, so the app must show what actually ran.
A pretend PC is kinder than a real one: none of this has been tried in the real app.

### Voice control (2026-11-09, Windows PC, RTX 2080 SUPER)

Speech here was synthetic (Windows text-to-speech fed in as the microphone), so these are best cases. Not yet
measured with a real microphone or a real face. The speech model then was Moonshine tiny.

| What | Result |
|---|---|
| Grammar, 152 written commands (`eval/voice-commands.json`) | 152/152 exact |
| Grammar on recorded speech-model output (92 commands x 3 noise levels) | 91, 89 and 91 of 92 |
| Local AI planner (`qwen3:8b`), 70 requests (`eval/voice-plans.json`) | 70/70; 18/18 on the 18 it was not tuned on; 14/14 refused when no step fits; p50 261 ms, p95 495 ms (first call after load 6.1 s) |
| Local AI grounding (which on-screen item a phrase means), 69 cases | 60/69: 6 misses find nothing (safe: "I couldn't find that"), 3 pick the wrong item; p50 139 ms, p95 150 ms; instruction-like names followed: 0 |
| Real app, synthetic speech, 6 commands (type, click, risky click, open on screen two, close, stop) | 6/6 heard and done; recognition 19-35 ms per phrase; a click 0.75 s (0.6 s of it the ring); open and move 1.1 s |
| Head filter (simulation) | resting jitter 11.56 to 2.76 px RMS; an 800 px move 90 % done in 396 ms (was 297 ms) |

## Development

```
npm test          # unit tests (Vitest)
npm run typecheck
npm run eval -- --judge local   # matching eval on this device (or --judge fuzzy)
npm run eval:voice [-- <folder>]   # offline speech eval: word errors, item splits, latency
npm run seed:voice -- <folder>     # dev only: copy a local copy of the speech model into place (hash-checked), no 661 MB download
```

`eval:voice` reads `cases.json` (`[{ "file": "x.wav", "text": "what was said" }]`) and 16 kHz mono
16-bit WAVs from the folder, default `voice-samples\` in the settings folder.
`scripts\voice-samples.ps1` makes a set with Windows text-to-speech (cleaner than a real microphone,
so a best case). Measured 2026-09-23 on that set, 16 phrases, with the speech model of the time (Moonshine tiny):

| Platform | Word errors | Same item count | Recognition p50 / p95 |
|---|---|---|---|
| Windows 11 | 4.3% | 16/16 | 51 / 98 ms |
| Ubuntu 24.04 (WSL) | 4.3% | 16/16 | 40 / 87 ms |

Logs: `%APPDATA%\jev-launcher\logs\YYYY-MM-DD.jsonl` (one JSON object per line; no URLs).

## Limits

- The sentence is split on commas, "and", "&", "+" and "then", so "command and conquer" becomes two items.
- Voice is English only and uses the default microphone.
- Websites and pages open in Chrome only.
- Pages open in a new tab; the launcher cannot switch to a tab that is already open.
- A page you opened only once is not in the catalog unless you typed its address or bookmarked it.
- The sure-enough threshold (0.90) and the no-match floor are set for bge-small-en-v1.5; re-run the eval before changing the model.
- Abbreviations work for 2–5 letters typed on their own ("rl", "ppt"); two names with the same initials ("gd": Geometry Dash, Google Drive) stay unsure.
- Voice control and the head pointer are Windows only and English only.
- One-word commands ("copy", "undo", "help") give the speech model the least to go on; the two-word forms ("copy that") are safer.
- The speech model holds about 0.9 GB of memory from the first time voice is used until the launcher quits.
- Free-form requests need Ollama running with `qwen3:8b`; without it only the fixed commands work. The AI is weaker at long, many-part requests than at short ones.
- The AI is not told which screen is on the left; if it names a screen you did not say, the app opens without being moved.
- "open X" first looks for an open window whose app name or title holds every word of X (whole words: "word" is not a tab called "Passwords") and brings that one to the front; an administrator window is never picked, so that app is launched again. Otherwise it launches X, waits up to 8 s for the new window and brings it to the front (with voice only, Windows otherwise keeps a new app behind). In "open spotify and discord", only the last one is waited for. "open youtube" brings forward a Chrome window only when YouTube is its current tab.
- "close the calculator window" closes the window named Calculator, or nothing if none is open; "close window" closes the one in front. With the PC agent on, a named close goes to the agent, which asks to confirm the exact window first.
- The PC agent got about 7 in 10 new requests right on a pretend PC (10-request test sets, so that number is rough). The real app has only had eight easy requests.
- File dialogs (Save As, Open) and an editor's built-in terminal are not seen as command windows. Typing there follows the normal rules, and Enter in an editor asks first.
- A command window is known by its app, not by the shell inside it: Windows Terminal and the console host can hold
  bash or WSL, where Esc does not empty the line, so there the line is never shown and a plan or the agent can't press
  Enter. A program started from PowerShell or Command Prompt (Python, ssh) gets the Esc instead. Text you type on the
  keyboard while a command runs is not seen.
- Which requests count as "about files" (and skip the planner) is decided by keywords. A file request in other words goes to the planner first.
- Risky words (delete, send, pay…) are English only: a button labelled in another language is not seen as risky.

## Credits

- Speech recognition: [Parakeet TDT 0.6B v2](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2) by NVIDIA, licensed
  [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/); int8 ONNX export by the sherpa-onnx maintainer
  (`csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8`), run with [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx).
