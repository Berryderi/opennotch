# jev-launcher

Press **Ctrl+Alt+Space**, type what you want open in plain words, press **Enter**.

```
chrome on my school account, rocket league, and claude
```

opens Chrome in the school profile, Rocket League (through Epic) and the Claude desktop app.

## Who does what

- **Jev** (TypeSafe's `jev-1.13.0`) decides, for each thing you typed, which installed app, game,
  Chrome profile, website or folder you meant, and how sure it is. Jev only makes typed decisions;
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

## Using it

| Key | Does |
|---|---|
| Ctrl+Alt+Space | Show or hide the bar |
| Enter | Open everything. If any chip is unsure (hollow dot), the first Enter highlights it; Enter again opens anyway |
| Tab / Shift+Tab | Move between chips |
| ↑ / ↓ | Change the highlighted chip to Jev's next guess (or the next Chrome profile) |
| Delete | Forget a remembered chip |
| Ctrl+Backspace | Clear the text |
| Esc | Close |

Chips preview what will open while you type: **filled dot** = Jev is sure (≥ 0.90), **hollow dot** =
unsure, **dash** = no match (skipped). When you confirm an unsure chip or pick a different one, the
launcher remembers it, and that phrase opens instantly next time without asking Jev.

Websites open in the profile you name ("gmail on school"), else the site's default profile, else you
pick one of your personal profiles each time.

## Settings — `%APPDATA%\jev-launcher\config.json`

| Field | What it is |
|---|---|
| `hotkey` | Electron accelerator, default `Control+Alt+Space` (restart after changing) |
| `chromeProfiles` | Profile folder → nicknames, e.g. `"Profile 5": ["school"]` |
| `personalProfiles` | Profiles offered when a website names none |
| `websites` | `{ name, url, defaultProfile? }`; URLs must start with `http(s)://` |
| `folders` | `{ name, path }`; `shell:` names and `%VARS%` work |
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

Only the text you type and the **names** of your catalog entries (app names, site names, profile
nicknames) are sent to TypeSafe. File paths, URLs, app IDs and email addresses are not. TypeSafe's
privacy policy says input is not used for training; retention is not time-limited, and servers are in
the U.S.

## Measured

`npm run eval` runs 33 labelled phrasings against live Jev with your real catalog (no memory):

| Date | Model | Accuracy | Sure-and-right | Latency p50 / p95 | Cost |
|---|---|---|---|---|---|
| 2026-09-23 | jev-1.13.0 | 31/33 (93.9%) | 24/24 (100%) | 226 / 423 ms | US$0.0044 |

Misses: `cod` → Visual Studio Code at 0.70 (shown unsure, so it asks first) and `the video editor` →
no match. About 9,300 input tokens per 3-item request, roughly US$0.0004.

## Development

```
npm test          # unit tests (Vitest)
npm run typecheck
npm run eval      # live Jev eval
```

Logs: `%APPDATA%\jev-launcher\logs\YYYY-MM-DD.jsonl` (one JSON object per line; no API key, no URLs).

## Limits

- The sentence is split on commas, "and", "&", "+" and "then", so "command and conquer" becomes two items.
- Websites open in Chrome only.
- Accuracy thresholds are tuned for `jev-1.13.0`; re-run the eval before moving to a newer model.
