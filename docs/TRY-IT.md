# Try OpenNotch on your Windows PC

OpenNotch is early: there is no installer. This page is how to use it from the phone and what to do when something fails. More on the desktop app and staying paired is in [DESK.md](DESK.md).

**Keep it on your private network (Tailscale).** Never use a public tunnel or `tailscale funnel`: then only a 6-digit code stands between the internet and your PC's screen.

## Set up the PC
Follow [Requirements](../README.md#requirements) and [Build from source](../README.md#build-from-source) in the README, including the check before you pair a phone.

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
| A voice command or the AI fails | Voice and AI logs are in `%APPDATA%\opennotch\jev\logs\`. |

## Turn it off
`tailscale serve --https=8443 off` (only this one; `tailscale serve reset` would also remove other services on the PC). Quit OpenNotch from the tray menu.

## What doesn't work yet
See "Known limits" in the [README](../README.md#known-limits).
