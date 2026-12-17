# OpenNotch: the desktop app and staying paired

Your phone shows your Windows PC's screen live. You hold a button and talk, an assistant on the PC (called Jev) does it, and the answer comes back to the phone as text and speech. Nothing to install on the phone except Tailscale: it's a web page.

This is the longer guide. The short version is in [TRY-IT.md](TRY-IT.md). Read the [Security section of the README](../README.md#security) first: a paired phone can control your PC.

## Desktop app (Windows)

The app runs the OpenNotch server, shares the screen by itself, lists every monitor left to right (the phone swipes between them, or taps 1 2 3) and lives in the tray. On the first start it asks whether to start with Windows: off unless you say yes, and you can change it later in the tray menu.

### Set it up
1. Once, and after each update, in the repo folder:
   ```
   npm ci
   node node_modules/electron/install.js
   npm run app:build
   ```
2. Start it: `npm run app`. The window shows a 6-digit code. Closing the window keeps OpenNotch in the tray (Quit is in the tray menu).
3. Choose the model. Paste a Claude API key once on the PC page, or leave it empty and run a model in Ollama.
4. Make the PC reachable from your phone, on your private network only. Tailscale has to be on both, signed in to the same account, with MagicDNS and HTTPS Certificates on (the phone's microphone only works over HTTPS):
   ```
   tailscale serve --bg --https=8443 3000
   ```
   Use port 8443. Before you go on, run `tailscale serve status` and check that nothing else is served under this PC's Tailscale name, on port 443 or any other port. Never use `tailscale funnel` or a public tunnel.
   This forwarding stays on after you quit OpenNotch and after Windows restarts. If another program starts using port 3000, it becomes reachable through it. Check what is served with `tailscale serve status`. Turn this one off with `tailscale serve --https=8443 off` when you stop using OpenNotch.
5. Check that the session endpoint refuses a request that doesn't carry the desktop app's key. Run it in a terminal on **another device on your tailnet**. A phone browser can't do this. Replace the example hostname with the one `tailscale serve status` shows.

   Windows PowerShell:

   ```
   curl.exe -sS -o NUL -w "%{http_code}\n" -X POST "https://example-pc.example-tailnet.ts.net:8443/api/desk/session"
   ```

   macOS or Linux:

   ```
   curl -sS -o /dev/null -w '%{http_code}\n' -X POST 'https://example-pc.example-tailnet.ts.net:8443/api/desk/session'
   ```

   Continue only if it prints `403`. For anything else, including an error, run `tailscale serve --https=8443 off` and find out why before you pair a phone. This is a basic check, not a complete security test.
6. On the phone open `https://<pc-name>.<tailnet>.ts.net:8443/desk` and type the code. Tap the big button once, allow the microphone, then hold it and talk.

### Good to know
- PC-side requests need a random key made at each app start (`OPENNOTCH_HOST_KEY`), which the app's own window sends. `/desk/host` in a normal browser, and scripts that call `/api/desk/session` or `/api/desk/jev`, get 403. The app also refuses a server it didn't start. A process that gets hold of the key could act as the PC.
- Settings and logs are in `%APPDATA%\opennotch`. `OPENNOTCH_USER_DATA` picks another folder, `OPENNOTCH_PORT` another port.
- For a friendlier spoken voice, once: `npm run voice:get` (Kokoro v1.0, about 350 MB, checksum-checked, runs on the PC). Without it, the phone uses its browser's speech synthesis. Depending on the phone and the voice, the reply text may be processed by an online speech service. `OPENNOTCH_VOICE=off` turns it off.

## Stay paired (no code after the first time)

- The phone keeps a pairing cookie (HttpOnly, `__Host-`, 90 days, renewed while in use). Opening `/desk` again, after a restart of the app or the phone, goes straight to "Connected". "New code" on the PC doesn't unpair it.
- **A code pairs one phone.** As soon as it does, the PC shows a new code for the next one.
- **A pairing belongs to the Tailscale account that made it.** The same cookie from another account is refused. A tagged device has no account: its pairing works only with no account, so it is not tied to that one device.
- **Don't serve other apps under this PC's name** (for example on another `tailscale serve` port). Browsers send the pairing cookie to every port of the same name, so a program behind another port can read it and act as your phone. The account check does not stop a program running on this PC.
- If you lose a phone, first remove it from your Tailscale account (admin console), then remove it here.
- The PC page lists **Paired phones** (name, paired on, last seen, online) with **Remove** and **Remove all**: the phone is refused at once. On the phone, **Disconnect** stops it (the pairing stays) and **Forget this PC** unpairs it.
- Pairings are kept in `devices.json` in the app's data folder. It holds no tokens: their hashes, plus each phone's name, dates and Tailscale login in plain text. It is protected by the Windows per-user permissions of that folder. At most 10 phones; a phone unused for 90 days must pair again.
- After a phone pairs, the PC page says "New phone paired: <name>. Remove it if that wasn't you." for 5 minutes.
- iPhone: a Home Screen icon keeps its own cookies, separate from the Safari tab, so pair from the one you will use. Clearing Safari's website data unpairs the phone. Pairing belongs to the address: a new Tailscale machine name means pairing once more.

### Check that it works
1. Start the app and pair the phone. The PC page now shows a different code.
2. Quit the app completely (tray menu, Quit) and start it again. The phone comes back by itself (or on reload) with no code.
3. On the PC page, **Paired phones**, **Remove**. The phone at once shows "This phone was removed on your PC".
4. Pair again. On the phone, **Disconnect**, then **Connect** (no code), then **Forget this PC**: the phone shows the pair screen and the PC's list is empty.

## If something fails

The table is in [TRY-IT.md](TRY-IT.md#if-something-fails).

## Developing without the app

The PC side is refused outside the desktop app. To use it from `npm run demo`, `npm start` or `npm run dev` while developing, set `OPENNOTCH_DEV_NO_HOST_KEY=1`. Then any program on that computer can act as the PC, so never set it on a server that anything forwards to. Use a separate terminal for it and close that terminal afterwards.

Tests: `npm run desk:test` needs a server you start yourself (the commands are at the top of `scripts/desk-test.mjs`). `npm run build && npm run desk:jev-test` starts its own, with a fake Jev.

---

## Old Mac version (retired)

OpenNotch began as a Mac hackathon prototype that used VoiceOS and BlackHole. That version is retired and unsupported. Its development setup turned off the protections that remote access needs, so don't expose it through Tailscale or any other proxy. The setup steps are not kept here.
