# Try OpenNotch on your Windows PC

OpenNotch is early: there is no installer, so you set it up by hand with the steps below. The full runbook with every check is [DESK.md](DESK.md), section "Desktop app (Windows)".

**Keep it on your private network (Tailscale).** Never use a public tunnel or `tailscale funnel`: then only a 6-digit code stands between the internet and your PC's screen.

## What you need
- A Windows 11 PC that stays on, with Node.js 22.18 or newer (for `npm`).
- Tailscale on the PC and on the phone, signed in to the same account. In the Tailscale admin console, MagicDNS and HTTPS Certificates must be on (the phone's microphone only works over HTTPS).
- A Claude API key, or a local model running in Ollama.

## Set up the PC
1. In the repo folder, once and after each update:
   ```
   npm ci
   node node_modules/electron/install.js
   npm run app:build
   ```
2. Start the app: `npm run app`. The window shows a 6-digit code. Closing the window keeps OpenNotch in the tray (Quit is in the tray menu).
3. For the Claude brain, paste your Claude API key once on the PC page. Once it is saved, your request, the titles of your open windows and what OpenNotch reads to answer you (such as a file or a picture of the screen) go to Claude.
4. Make the PC reachable from your phone, on your private network only:
   ```
   tailscale serve --bg --https=8443 3000
   ```
5. Check that only the app itself can start a session. From the phone's browser or another device on the tailnet, run:
   ```
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<pc-name>.<tailnet>.ts.net:8443/api/desk/session
   ```
   It must print `403`. If it prints `200`, stop and don't use the phone: anyone on the tailnet could take over the pairing.

## Use it from the phone
1. On the phone, open `https://<pc-name>.<tailnet>.ts.net:8443/desk` (Wi-Fi or cellular, Tailscale connected).
2. Type the 6-digit code from the PC. Only once: the phone stays paired, and the PC shows a new code for the next phone.
3. Tap the big button once (it says **Tap to start**) and allow the microphone.
4. You now see the PC's screen live. Swipe, or tap 1 2 3, to change monitor.
5. Now the button says **Hold to talk**. Hold it, say what you want (for example "open the calculator"), then let go.
6. The phone shows Jev's answer as text and speaks it. For risky actions (moving or deleting a file, running a command, starting Claude Code, turning the PC off) it shows a card with the exact action: tap **Yes** or **No** (or say confirm, or no).

For a friendlier spoken voice, once: `npm run voice:get` (a free voice model, about 350 MB, checksum-checked, runs on the PC). Without it the phone uses its own voice.

## If something fails
| Symptom | Fix |
|---|---|
| Phone: the mic button does nothing | You are on `http://`. Use the `https://…ts.net:8443` address. |
| Phone: back to the pair screen, or a code is refused | Type the code the PC shows now: it changes after every pairing and at every restart. The phone was removed on the PC, unused for 90 days, or is on another Tailscale account. |
| `tailscale serve` prints a login.tailscale.com link and waits | HTTPS certificates are off: open the link and enable them. |
| `/desk/host` in Chrome opens, but Start fails with 403 | By design: only the app's own window counts as the PC. Use the window the app opens. |
| The app says "Port 3000 is used by another program (maybe an older OpenNotch, or npm run demo). Close it, or restart the PC, then start OpenNotch again." | Close the other program (an older OpenNotch in the tray, or `npm run demo`), or restart the PC, then run `npm run app` again. |
| The app says "OpenNotch isn't built yet. Run: npm run app:build" | Run `npm run app:build`, then `npm run app`. |
| The window says "Starting OpenNotch…" for a while | Normal when the PC is busy: it waits up to 5 minutes. If it then says "The OpenNotch server didn't start in time", the server's log is `server.log` in `%APPDATA%\opennotch`. |
| The app says "The OpenNotch server stopped. Start OpenNotch again." and quits | Run `npm run app` again. The server's log is `server.log` in `%APPDATA%\opennotch`. |

## Turn it off
`tailscale serve --https=8443 off` (only this one; `tailscale serve reset` would also remove other services on the PC). Quit OpenNotch from the tray menu.

## What doesn't work yet
See "Known limits" in the [README](../README.md#known-limits).
