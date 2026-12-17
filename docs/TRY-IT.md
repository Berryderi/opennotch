# Try OpenNotch on your Windows PC

OpenNotch is early: there is no installer, so you set it up by hand with the steps below. The full runbook with every check is [DESK.md](DESK.md), section "Desktop app (Windows)".

**Keep it on your private network (Tailscale).** Never use a public tunnel or `tailscale funnel`: then only a 6-digit code stands between the internet and your PC's screen.

## What you need
- A Windows 11 PC that stays on, with Node.js 22.18 or newer (for `npm`).
- Tailscale on the PC and on the phone, signed in to the same account. In the Tailscale admin console, MagicDNS and HTTPS Certificates must be on (the phone's microphone only works over HTTPS).
- Either a Claude API key, or [Ollama](https://ollama.com) installed and running on the PC. For the default local model, run `ollama pull qwen3:8b` before you start OpenNotch.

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

## Use it from the phone
1. On the phone, open `https://<pc-name>.<tailnet>.ts.net:8443/desk` (Wi-Fi or cellular, Tailscale connected).
2. Type the 6-digit code from the PC. Only once: the phone stays paired, and the PC shows a new code for the next phone.
3. Tap the big button once (it says **Tap to start**) and allow the microphone.
4. You now see the PC's screen live. Swipe, or tap 1 2 3, to change monitor.
5. Now the button says **Hold to talk**. Hold it, say what you want (for example "open the calculator"), then let go.
6. The phone shows Jev's answer as text and speaks it. Some actions, such as moving or deleting a file, running a command, starting Claude Code or turning the PC off, show a card on your phone with the exact action: tap **Yes** or **No** (or say confirm, or no). Other actions, such as typing and most clicks, can run without asking. A paired phone can control your PC.

For a friendlier spoken voice, once: `npm run voice:get` (a free voice model, about 350 MB, checksum-checked, runs on the PC). Without it, the phone uses its browser's speech synthesis. Depending on the phone and the voice, the reply text may be processed by an online speech service.

## If something fails
| Symptom | Fix |
|---|---|
| Phone: the mic button does nothing | You are on `http://`. Use the `https://…ts.net:8443` address. |
| Phone: back to the pair screen, or a code is refused | Type the code the PC shows now: it changes after every pairing and at every restart. The phone was removed on the PC, unused for 90 days, or is on another Tailscale account. |
| `tailscale serve` prints a login.tailscale.com link and waits | HTTPS certificates are off: open the link and enable them. |
| `/desk/host` in Chrome opens, but Start fails with 403 | By design: PC-side requests need the key the app makes at each start. Use the window the app opens. |
| The app says "Port 3000 is used by another program (maybe an older OpenNotch, or npm run demo). Close it, or restart the PC, then start OpenNotch again." | Close the other program (an older OpenNotch in the tray, or `npm run demo`), or restart the PC, then run `npm run app` again. |
| The app says "OpenNotch isn't built yet. Run: npm run app:build" | Run `npm run app:build`, then `npm run app`. |
| The window says "Starting OpenNotch…" for a while | Normal when the PC is busy: it waits up to 5 minutes. If it then says "The OpenNotch server didn't start in time", the server's log is `server.log` in `%APPDATA%\opennotch`. |
| The app says "The OpenNotch server stopped. Start OpenNotch again." and quits | Run `npm run app` again. The server's log is `server.log` in `%APPDATA%\opennotch`. |

## Turn it off
`tailscale serve --https=8443 off` (only this one; `tailscale serve reset` would also remove other services on the PC). Quit OpenNotch from the tray menu.

## What doesn't work yet
See "Known limits" in the [README](../README.md#known-limits).
