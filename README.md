# jev-launcher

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

- **Jev** (TypeSafe's `jev-1.13.0`) decides, for each thing you typed, which installed app, game,
  Chrome profile, website, page or folder you meant, and how sure it is. Jev only makes typed decisions;
  it cannot write code, so it did not write this program.
- **Claude Code** wrote the program (spec and plan in [`docs/superpowers/`](docs/superpowers/)).
- **Code** does everything else: finds what is installed, splits your sentence, opens things.

## Setup (Windows 11)

1. Node.js 20 or newer, Google Chrome.
2. A TypeSafe API key from `console.typesafe.ai` in the user environment variable `TYPESAFE_API_KEY`.
   The account holder must be 18 or older (TypeSafe privacy policy). Without a key the launcher still
   works, using local name matching only.
3. `npm install`, then `npm start`.

The first start writes `%APPDATA%\jev-launcher\config.json` and turns on **Start with Windows**
(toggle it from the tray icon).

## Setup (Ubuntu 24.04)

1. Node.js 20 or newer. Ubuntu's own `nodejs` package is too old; install the LTS with
   [nvm](https://github.com/nvm-sh/nvm#installing-and-updating), then `nvm install --lts`.
2. `git clone` this repo (for example to `~/jev-launcher`), then run `scripts/setup-linux.sh`. It:
   - installs dependencies and builds;
   - makes Electron's `chrome-sandbox` helper root-owned and setuid, which Ubuntu 24.04 requires
     (asks for your password once; `--no-sudo` skips it);
   - adds **Ctrl+Alt+Space** under Settings > Keyboard > Custom Shortcuts. GNOME on Wayland doesn't
     let apps grab keys themselves, so the shortcut runs `electron <repo> --toggle`;
   - adds the launcher to start at login (`~/.config/autostart/jev-launcher.desktop`);
   - offers to save your TypeSafe key to `~/.config/environment.d/typesafe.conf` (hidden input,
     readable only by you), which desktop apps see after you log out and back in.
3. Log out and back in, then press Ctrl+Alt+Space.

To undo: delete the shortcut in Settings > Keyboard, and remove
`~/.config/autostart/jev-launcher.desktop`, `~/.config/environment.d/typesafe.conf` and
`~/.config/jev-launcher/`.

Settings, logs and memory live in `~/.config/jev-launcher/` instead of `%APPDATA%\jev-launcher\`.

**Tested in Ubuntu 24.04 under WSL, not yet on a real GNOME desktop.** In WSL the setup script ran,
the launcher found the installed apps, `electron <repo> --toggle` showed the bar with keyboard focus,
and Enter opened an app through `gio launch`. Two things only the laptop can confirm: that GNOME's
custom shortcut runs the command, and that GNOME gives the bar keyboard focus. If the bar appears but
typing goes elsewhere, or you see "Jev Launcher is ready" instead, report it; that's the first thing
to fix.

## Using it

| Key | Does |
|---|---|
| Ctrl+Alt+Space | Show or hide the bar |
| Enter | Open everything (while you are still talking, it waits for your last words first). If any chip is unsure (hollow dot), the first Enter highlights it; Enter again opens anyway |
| Tab / Shift+Tab | Move between chips |
| ↑ / ↓ | Change the highlighted chip to Jev's next guess (or the next Chrome profile) |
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

Speech is recognised **on your device** (Moonshine tiny through sherpa-onnx); no audio leaves the
computer and no audio is saved. Until the model is on the computer, the bar offers a one-time **124 MB**
download of the model (from a pinned version, checked against its published checksums) into
`voice\` next to your settings. After that it works offline. While the model is loaded it uses about
280 MB of memory; it is unloaded after 5 minutes without use.

If the microphone is blocked: Windows Settings › Privacy & security › Microphone ("Let desktop apps
access your microphone"); Ubuntu Settings › Privacy › Microphone.

Chips preview what will open while you type: **filled dot** = Jev is sure (≥ 0.90), **hollow dot** =
unsure, **dash** = no match (skipped). When you confirm an unsure chip or pick a different one, the
launcher remembers it, and that phrase opens instantly next time without asking Jev.

Websites open in the profile you name ("gmail on school"), else the site's default profile, else you
pick one of your personal profiles each time.

**Pages** ("my applied geometry brightspace on my school account") come from each Chrome profile's
bookmarks and history: pages from the last 90 days that you opened at least twice or typed into the
address bar, newest and most used first, up to 50 per profile. Sign-in, error and search-result pages
are left out. A page opens in a new tab of the profile it was found in, or the one you name; if you
name a profile that never opened the page, it asks first. New pages appear within 15 minutes of
opening the bar, or at once with Tray → Refresh.

**Related words.** Page titles often leave out the site's name: Brightspace calls a course page
"Homepage - COURSE-BRAVO-…-Global Business…". Jev is told each page's site (for example
`mvsb.learn-example.ca/d2l`), which is usually enough for a first guess. When you confirm or pick a
page, the launcher also learns the words of your phrase that the title does not explain: pick the
business course once for "my business brightspace" and it learns **brightspace** → that site. From
then on, any phrase with "brightspace" only looks at that site's pages, so "english brightspace" or
"placement brightspace" go straight to the right course. Chips narrowed this way show **learned**; focus
one to see the word and its site, and press **Delete** to forget it. Learned words live in
`words.json` next to `config.json`; Tray → Forget all corrections clears them too.

## Settings — `config.json`

In `%APPDATA%\jev-launcher\` on Windows, `~/.config/jev-launcher/` on Ubuntu. A new device starts
with nothing personal in it; add what you want.

| Field | What it is |
|---|---|
| `hotkey` | Windows only: Electron accelerator, default `Control+Alt+Space` (restart after changing). On Ubuntu change it in Settings > Keyboard |
| `chromeProfiles` | Profile folder or display name → nicknames, e.g. `"mvsb.ca": ["school"]` or `"Profile 5": ["school"]` |
| `personalProfiles` | Profiles (folder, display name or nickname) offered when a website names none; empty = all profiles |
| `websites` | `{ name, url, defaultProfile? }`; URLs must start with `http(s)://`; `defaultProfile` may be a nickname |
| `folders` | `{ name, path }`; `shell:` names, `%VARS%`, `$VARS` and `~` work |
| `aliases` | Presets: `"gaming": ["Rocket League", "Discord", "Spotify"]` |
| `jevDailyCapUsd` | Jev spending cap per local day, default `0.10` (restart after changing) |
| `jevMonthlyCapUsd` | Jev spending cap per calendar month, default `2` (restart after changing) |

Tray → **Refresh app list and settings** re-reads this file and rescans installed apps.

## Spending cap

The launcher adds up what every Jev call costs, from the token count Jev reports and the list price
(US$0.042 per million input tokens), in `%APPDATA%\jev-launcher\usage.json`. Once today's or this
month's cap is spent it stops calling Jev until midnight or the 1st, and the popup says so; matching
falls back to local names and remembered phrases, which cost nothing. Hover the tray icon to see
today's and this month's spend.

This is a local estimate, not TypeSafe's bill: the console at `console.typesafe.ai` is the real
record. A call that times out is not counted, and calls already in flight when the cap is crossed can
overshoot it by a fraction of a cent. `npm run eval` is not capped (it costs about half a cent).

## What leaves your PC

Voice never leaves it: recognition runs locally, and only the resulting text is treated like typed
text below. The one network request voice makes is the model download.

Only the text you type and the **names** of your catalog entries (app names, site names, profile
nicknames, and the **titles** of the pages it found in your Chrome history and bookmarks) are sent to
TypeSafe. File paths, URLs, app IDs and email addresses are not. Page titles can still be personal
(course codes, teacher and document names); titles that contain an email address or are just a URL
are left out. Jev is also told each page's **site**: the host plus the first folder when it is a
plain word (`mvsb.learn-example.ca/d2l`), never the rest of the address. Chrome's history is read on
your PC from a temporary copy that is deleted right after; learned words stay on your PC. TypeSafe's
privacy policy says input is not used for training; retention is not time-limited, and servers are in
the U.S.

## Measured

`npm run eval` runs the labelled phrasings in `eval/cases.json` against live Jev with this device's
real catalog (no memory). Cases that name apps not installed on the device are skipped and counted.
The current cases come from the Windows PC:

| Date | Model | Accuracy | Sure-and-right | Latency p50 / p95 | Cost |
|---|---|---|---|---|---|
| 2026-09-23 | jev-1.13.0 | 31/33 (93.9%) | 24/24 (100%) | 226 / 423 ms | US$0.0044 |
| 2026-09-23, with pages | jev-1.13.0 | 36/40 (90.0%) | 26/26 (100%) | 316 / 811 ms | US$0.0100 |
| 2026-09-23, page sites + learned words | jev-1.13.0 | 42/45 (93.3%) | 27/27 (100%) | 440 / 757 ms | US$0.0146 |

Misses: `cod` → Visual Studio Code at 0.70 (shown unsure, so it asks first) and `the video editor` →
no match. About 9,300 input tokens per 3-item request, roughly US$0.0004.

With about 150 pages in the catalog (about 430 entries) and their sites described, each item costs
about 7,700 input tokens (≈ US$0.0003), so one Jev request carries at most 7 items. First time,
without learned words: the Applied Geometry, English and Placement Brightspace phrases find their course
(unsure, so they ask); "my business brightspace" finds the Brightspace main page instead. With
"brightspace" learned, all four find their course ("english class brightspace" sure enough to open on
Enter). Results vary a little between runs.

## Development

```
npm test          # unit tests (Vitest)
npm run typecheck
npm run eval      # live Jev eval
npm run eval:voice [-- <folder>]   # offline speech eval: word errors, item splits, latency
```

`eval:voice` reads `cases.json` (`[{ "file": "x.wav", "text": "what was said" }]`) and 16 kHz mono
16-bit WAVs from the folder, default `voice-samples\` in the settings folder.
`scripts\voice-samples.ps1` makes a set with Windows text-to-speech (cleaner than a real microphone,
so a best case). Measured 2026-09-23 on that set, 16 phrases:

| Platform | Word errors | Same item count | Recognition p50 / p95 |
|---|---|---|---|
| Windows 11 | 4.3% | 16/16 | 51 / 98 ms |
| Ubuntu 24.04 (WSL) | 4.3% | 16/16 | 40 / 87 ms |

Logs: `%APPDATA%\jev-launcher\logs\YYYY-MM-DD.jsonl` (one JSON object per line; no API key, no URLs).

## Limits

- The sentence is split on commas, "and", "&", "+" and "then", so "command and conquer" becomes two items.
- Voice is English only and uses the default microphone.
- Websites and pages open in Chrome only.
- Pages open in a new tab; the launcher cannot switch to a tab that is already open.
- A page you opened only once is not in the catalog unless you typed its address or bookmarked it.
- Accuracy thresholds are tuned for `jev-1.13.0`; re-run the eval before moving to a newer model.
