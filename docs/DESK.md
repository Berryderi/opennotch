# Desk: VoiceOS from your phone (setup runbook)

The phone shows the Mac's screen live and sends voice clips; the Mac plays each clip out loud, and VoiceOS hears it and acts.
Contract: `notes/briefs/desk-lock.md` (hackathon kit). Pages: `/desk/host` (Mac), `/desk` (phone). No installs on the phone.

Do the steps in order. Each one ends with a check; don't go on until it passes.

## 1. The gate: can VoiceOS hear the Mac's own speaker? (2 min, do this first)
1. In VoiceOS, turn on hands-free listening (Hands-Free mode).
2. In Terminal: `say "open the calculator"`
3. **Check:** Calculator opens. → Use plan A (step 6 is skipped).
   VoiceOS ignores it (echo cancellation removes the Mac's own sound) → use plan B (step 6).

## 2. The web app on the Mac
```bash
OPENNOTCH_DEV_NO_HOST_KEY=1 npm run demo   # builds, then serves http://127.0.0.1:3000 (local only). Outside the desktop app the PC side needs this variable, and then any program on the Mac can act as the PC. Never set it on a server that anything forwards to.
```
**Check:** http://localhost:3000/desk/host opens in Chrome on the Mac.

## 3. Tailscale on the Mac and the phone (same tailnet)
1. Install Tailscale on the Mac (tailscale.com/download, or the Mac App Store) and on the phone (App Store / Play Store).
   Sign in to the **same** account on both.
2. Tailnet admin console (login.tailscale.com/admin/dns): **MagicDNS** on, **HTTPS Certificates** on.
   Both are on by default for new tailnets. The phone's mic only works over HTTPS, so this is required.
3. On the Mac:
   ```bash
   tailscale serve --bg 3000     # https://<mac-name>.<tailnet>.ts.net -> 127.0.0.1:3000, tailnet only
   tailscale serve status        # shows the https URL
   ```
   Never use `tailscale funnel`: it would put your screen on the public internet.
   To turn it off after the demo: `tailscale serve reset`.
4. **Check:** on the phone (Wi-Fi or cellular, Tailscale connected), open `https://<mac-name>.<tailnet>.ts.net/desk`: the pair screen loads with a padlock.

## 4. Security check: only the Mac itself can start a session (1 min, required)
From the phone's browser or any other tailnet device, this must be refused:
```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<mac-name>.<tailnet>.ts.net/api/desk/session   # expect 403
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://localhost:3000/api/desk/session                   # on the Mac: expect 200
```
If the first one returns 200, `tailscale serve` is presenting the request as local: stop and tell the team before the demo
(anyone on the tailnet could take over the pairing).

## 5. Share the screen from Chrome on the Mac
1. System Settings → Privacy & Security → **Screen & System Audio Recording** (older macOS: Screen Recording) → turn on
   **Google Chrome**. macOS asks to quit and reopen Chrome: do it.
2. Open **http://localhost:3000/desk/host** (localhost, not the ts.net address: only the Mac may create the session).
3. Click Start, choose **Entire Screen**.
4. **Check:** the page shows a 6-digit code and an fps above 0.
5. On the phone open `https://<mac-name>.<tailnet>.ts.net/desk` (type it; the link the host page shows may say localhost,
   which the phone cannot open), enter the code. **Only once:** the phone is now paired with this computer.
6. **Check:** the phone shows "Connected to <computer name>" and the Mac's screen moving.

### Stay paired (no code after the first time)
- The phone keeps a pairing cookie (HttpOnly, `__Host-`, 90 days, renewed while in use). Opening `/desk` again, after a
  restart of the app, the server or the phone, goes straight to "Connected". "New code" on the computer doesn't unpair it.
- **A code pairs one phone.** As soon as it does, the computer shows a new code for the next one.
- **A pairing belongs to the Tailscale account that made it.** The same cookie from another account is refused. A tagged
  device has no account: its pairing works only with no account, so it is not tied to that one device.
- **Don't serve other apps under this computer's name** (for example another `tailscale serve` port). Browsers send the
  pairing cookie to every port of the same name, so a program behind another port can read it and act as your phone.
  The account check does not stop a program running on this computer.
- The computer page lists **Paired phones** (name, paired on, last seen, online) with **Remove** and **Remove all**: the
  phone is refused at once. On the phone, **Disconnect** stops it (the pairing stays) and **Forget this PC** unpairs it.
- Pairings survive a server restart only when `DESK_DATA_DIR` is set (the desktop app sets it to its data folder:
  `devices.json` holds no tokens, only their hashes, plus each phone's name, dates and Tailscale login, see below).
  Without it (`npm run demo`) they live in memory only, and the
  computer page says so. At most 10 phones; a phone unused for 90 days must pair again.
- `devices.json` also holds each phone's Tailscale login, in plain text next to the token hash. It is protected by the
  Windows per-user permissions of the app's data folder.
- After a phone pairs, the computer page says "New phone paired: <name>. Remove it if that wasn't you." for 5 minutes.
- iPhone: a Home Screen icon keeps its own cookies, separate from the Safari tab: pair from the one you will use.
  Clearing Safari's website data unpairs the phone. Pairing belongs to the address: a new Tailscale machine name or a
  `cloudflared` quick tunnel (a new name each time) means pairing once more.

**Live test (phone + desktop app, before merging #30):**
1. Start the OpenNotch app. On the phone open the `https://…ts.net…/desk` address, enter the code. Check: "Connected to <PC>",
   and the PC page now shows a different code.
2. Quit the app completely (tray → Quit) and start it again. Check: the phone comes back by itself (or on reload) with **no code**.
3. Close the phone's tab, open `/desk` again. Check: straight to "Connected", no code.
4. On the PC page, **Paired phones** → **Remove** on that phone. Check: the phone at once shows "This phone was removed on your PC".
5. Pair again, then on the phone **Disconnect** → **Connect** (no code), then **Forget this PC**: the phone shows the pair screen and the PC list is empty.
6. Optional (iPhone): add the page to the Home Screen and pair from the icon; it shows as a second phone in the list.

## 6. Plan B only: a virtual mic (BlackHole) when step 1 failed
BlackHole 2ch (Existential Audio, open source, free). **It needs a Mac restart after installing**: budget 5 minutes.
1. `brew install --cask blackhole-2ch` (or the installer from github.com/ExistentialAudio/BlackHole), then restart the Mac.
2. VoiceOS settings → microphone/input = **BlackHole 2ch**.
3. **Check:** `say -a "BlackHole 2ch" "open the calculator"` opens Calculator (you hear nothing: the sound goes straight to VoiceOS).
4. On `/desk/host`, set the output device to **BlackHole 2ch**. If the dropdown shows no names, allow the microphone prompt
   once (Chrome only lists device names after that) and reload.
5. Undo after the demo: VoiceOS input back to the real mic.

## 7. End-to-end check (the demo itself)
1. Phone: hold **Talk**, say "open the calculator", release.
2. **Check:** the Mac plays the clip (plan A: out loud; plan B: silently), VoiceOS opens Calculator, the phone's live view
   shows it, and the phone says "Mac heard you".

## 8. The reply: the phone hears VoiceOS answer
After a clip plays, the host page records the Mac's microphone (it hears VoiceOS speaking through the speakers) until
1.5 s of silence (at most 15 s; nothing is sent if it hears nothing within 6 s), and the phone plays that recording.
Turn-based, about 2 s behind. No system-audio capture.
1. On `/desk/host`, allow Chrome's **microphone** prompt (the first time a clip plays, or when you press Start).
2. Mac sound: speakers on, volume up, so the built-in mic hears VoiceOS. Quiet room: background noise keeps the
   recording going until the 15 s cap.
3. **Plan B note:** only VoiceOS's input is BlackHole. The Mac's **system** input (System Settings → Sound → Input) must stay
   the built-in microphone, or the host page records BlackHole instead of VoiceOS's voice.
4. **Check:** from the phone, ask something VoiceOS answers out loud. Within about 2 s of it finishing, the phone plays the answer.
   Then stay silent after a command that VoiceOS answers without speaking: the phone gets nothing (the 6 s rule).

## If something fails
| Symptom | Fix |
|---|---|
| Phone: mic button does nothing / permission error | You are on `http://`. Use the `https://…ts.net` address. |
| Phone: back to the pair screen, "removed on your PC" | The phone was removed in Paired phones. Enter the current code to pair again. |
| Phone: back to the pair screen after a restart | Pairings were memory-only (no `DESK_DATA_DIR`), the phone's site data was cleared, or the address changed. Pair once more. |
| Phone: "Reconnecting…" that never ends | The computer is off or OpenNotch isn't running; the phone keeps trying (every 2 s, slowing to 30 s). |
| `tailscale serve` prints a login.tailscale.com link and waits | HTTPS certificates are off: open the link and enable them. |
| Host: black or frozen frames | Chrome lacks Screen Recording permission, or sharing stopped: grant it, reopen Chrome, Start again. |
| VoiceOS hears the clip but does nothing | Speak a command VoiceOS already handles from the Mac's own mic; check Hands-Free is on. |
| Plan B: no sound reaches VoiceOS | Output on `/desk/host` and VoiceOS input must both be BlackHole 2ch. |
| Phone never plays an answer | Host page lacks mic permission, the volume is too low, or (plan B) the system input is BlackHole. |
| The answer runs on for 15 s | Background noise: the host never hears 1.5 s of silence. Quieter room, or move the Mac away from the noise. |

Automated check (this laptop, no Mac needed): `node scripts/desk-e2e.mjs` (see the top of that file).

## Desktop app (Windows): every monitor, no browser tab
The PC side as its own app: it runs the OpenNotch server, shares the screen by itself (no Chrome picker), lists every
monitor left to right, and the phone swipes between them (or taps 1 2 3). It lives in the tray. On the first start it asks
whether to start with Windows (off unless you say yes; change it later in the tray menu: Start with Windows). The phone side is the same /desk page.

1. Once, and after each update: `npm ci`, `node node_modules/electron/install.js` (Electron 44.9.1's program files, checked against its own checksums), `npm run app:build`.
2. `npm run app`. The window shows the code; closing it keeps OpenNotch in the tray (Quit is in the tray menu).
3. Phone: as in steps 3 and 5 below (`tailscale serve --bg --https=8443 3000`, then the :8443/desk link).

Only the app's own window counts as the PC: it carries a key made new at each start (`OPENNOTCH_HOST_KEY`). While the app runs, /desk/host in a normal browser and scripts that call `/api/desk/session` or `/api/desk/jev` get 403. The app also refuses a server it didn't start.

Jev runs inside the app, phone only (no Jev hotkey, windows or PC microphone); no separate Jev to start. On first start it copies your old Jev setup from %APPDATA%\jev-launcher (the originals stay). For the Claude brain, paste your Claude API key once on the PC page (Windows ties the old saved key to the old app, so it can't be copied). Settings and logs: %APPDATA%\opennotch (`OPENNOTCH_USER_DATA` for another folder, `OPENNOTCH_PORT` for another port).

## PC + jev-launcher (instead of Mac + VoiceOS)
The same phone and screen, but the PC runs jev-launcher: each clip goes to jev's local bridge, and jev's text answer comes
back to the phone as a caption that the phone speaks. No BlackHole, no mic recording, no clip playback.

1. In jev's config set `bridgeEnabled: true` and restart jev. It writes `%APPDATA%\jev-launcher\bridge.json`
   (port + token, local only). Another place: set `JEV_BRIDGE_FILE=<path>` before starting the app.
   Once, for the friendly voice: `npm run voice:get` (Kokoro v1.0, a free open-source voice model from k2-fsa/sherpa-onnx; 350 MB, checksum-checked; runs on the PC, nothing is sent anywhere). Without it the phone uses its own voice. `OPENNOTCH_VOICE=off` turns it off.
2. `npm run demo` (serves http://127.0.0.1:3000), with `OPENNOTCH_DEV_NO_HOST_KEY=1` set: outside the desktop app the PC side is refused without it, and with it any program on the PC can act as the PC. Never set it on a server that anything forwards to.
3. `tailscale serve --bg --https=8443 3000` (port 8443, so an existing `tailscale serve` on 443 keeps working; the phone opens `https://<pc>.<tailnet>.ts.net:8443/desk`). Never `tailscale funnel`. Anything else served under this name also receives the phone's pairing cookie: see "Stay paired".
4. On the PC open **http://localhost:3000/desk/host?engine=jev**, press Start, share the screen.
   **Check:** the page says "Jev ready". If it says "Jev isn't running", step 1 is not done.
5. On the phone open `https://<pc-name>.<tailnet>.ts.net:8443/desk`, enter the code, hold the button and speak.
   **Check:** the phone shows jev's answer as text, says it aloud in the friendly voice (after the first tap, tab in front), and shows "Done on your PC".

The token never leaves the server: the browser only talks to `/api/desk/jev`, which only the PC itself may call.

Clean up after the demo: `tailscale serve --https=8443 off` (only this one; `tailscale serve reset` would also remove other services on the PC), then set `bridgeEnabled` back to false in jev if you want the bridge off.

Automated check with a fake jev (no real jev, no desktop): `npm run build && npm run desk:jev-test`.
