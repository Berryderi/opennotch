# OpenNotch

Talk to your phone. Your Windows PC does it. You watch the PC's screen live on the phone.

You open a web page on your phone, hold a button and say something like "open the calculator" or "find my notes file". An assistant on your PC, called Jev, does it. The answer comes back to your phone as text and speech.

## Who it's for

People with a Windows PC they want to use when they aren't sitting at it, and who are comfortable running a few commands in a terminal and setting up Tailscale.

## Status

**Developer preview. Build from source only. There is no installer.**

- Early. Version 0.1.0.
- At the first public release (December 2026), it had not been tested by anyone outside the team.
- It controls your computer. Read [What leaves your PC](#what-leaves-your-pc) and [Security](#security) before you run it.

## How it works

1. A desktop app runs on your PC, in the tray. It shows a 6-digit code.
2. You open `/desk` on your phone over your own Tailscale network and type the code once.
3. You see your PC's screen live. With more than one monitor, you swipe between them.
4. You hold the button and talk. Your PC turns the audio into text with a speech model that runs on the PC.
5. A model picks what to do: Claude if you saved an API key, otherwise a local model in Ollama. The result comes back to your phone.

## What leaves your PC

Your phone gets your screen and the replies, over your Tailscale network. Installing and building contact package registries and download servers, and `npm run build` may send anonymous Next.js telemetry: turn it off with `npx next telemetry disable`. After that, what leaves depends on the model, the voice and the commands you use.

**With the default local model (Ollama, `qwen3:8b`):** the model runs on your PC. If you choose an Ollama cloud model instead, your requests and what the assistant reads go to that provider.

**With a Claude API key saved:** every command can send the following to Anthropic (`api.anthropic.com`):

- what you asked, as text
- the titles of up to 15 open windows (all of them when it checks what is open)
- what OpenNotch reads to answer you: the text of a file or a window, the clipboard, the names of files and folders
- the names of apps, Chrome profiles, and pages from your Chrome history and bookmarks that match what you asked for
- a picture of a screen or a window, when it looks at the screen

Claude API use is billed to your key. OpenNotch also has a daily limit, US$1 by default. It is the app's own estimate, worked out from a price list in the code (dated 2026-11-03). Anthropic's bill is what counts, and it can be higher. Claude Code usage is separate.

**In both modes:**

- On its first start it downloads a speech model (about 660 MB) and a small matching model (about 37 MB) from Hugging Face. Both are pinned to a commit. Voice commands work once the speech model is in: the PC page says when.
- `npm run voice:get`, if you run it, downloads the spoken voice from GitHub. The voice then runs on your PC. Without it, the phone speaks replies with its browser's speech synthesis. Depending on the phone and the voice, the reply text may be processed by an online speech service.
- Some commands open things in your browser. A web search goes to Google or the site. An email draft or a calendar event opens a Gmail or Google Calendar address that already contains the text.
- "Start Claude Code on this project" runs Claude Code, which talks to Anthropic with your own Claude Code account.

**Read on your PC, by default:** to know what "open my ..." means, the assistant reads your installed apps and, if you use Chrome, the history and bookmarks of your Chrome profiles. There is no switch for this on first run.

## Security

**Read this first.** Whoever holds a paired phone, or knows the 6-digit code your PC is showing right now, can:

- see your PC's screen
- open apps, type and click, without being asked anything
- ask the assistant to delete or move files or to shut down the PC, **and approve it themselves**, from the phone
- **run commands on your PC.** If a terminal window is open, they can type a command into it and approve pressing Enter themselves. This works with the default settings

The "are you sure?" question is shown and answered **on the phone**. It catches mistakes. It is not a second check, and nobody has to approve anything on the PC. Treat a paired phone as control of your Windows session.

So:

- **Use it on your private tailnet only.** `tailscale serve`, never `tailscale funnel`, never a public tunnel. On the open internet a 6-digit code is not enough.
- **Pair only your own phone.** Don't show or send the code to anyone. If you lose the phone, first revoke it in Tailscale (remove the device in the Tailscale admin console), then remove it on the PC (Paired phones, Remove).
- **Don't put the code in a link.** The API accepts pairing codes only in the `x-desk-code` header. URLs can end up in logs and browser history.
- **Don't serve anything else under your PC's Tailscale name.** Browsers send the pairing cookie to every port of the same name, so a program behind another port could read it and act as your phone.

### What the code does

This has not had an independent professional audit.

- **The server listens on `127.0.0.1` only.** You make it reachable from your phone with `tailscale serve`.
- **PC-side requests need a key.** The desktop app makes a random key at each start, and its own window sends it. Starting a session, sending commands through the PC's side and managing paired phones need that key. So do the PC's half of the connection: sending the screen, reading what a phone said, marking it played and answering the phone. A paired phone or the 6-digit code alone can't do those. A process that gets hold of the key could act as the PC. Without a key the requests are refused, so `npm start`, `npm run demo` and `npm run dev` can't act as the PC. For development only, `OPENNOTCH_DEV_NO_HOST_KEY=1` turns this check off. Then any program on the PC can act as the PC and command the assistant. Never set it on a server that anything forwards to.
- **A phone needs the 6-digit code to pair.** A code pairs one phone, then the PC shows a new one. Five wrong codes within a minute lock code checks for 60 seconds.
- **A paired phone stays paired** with an HttpOnly, Secure, SameSite=Strict cookie. When Tailscale tells the app which account a request comes from, it must be the account that paired the phone. A phone paired without an account, such as a tagged device, has no account protection. The PC stores a hash of the token, not the token. Up to 10 phones. A phone unused for 90 days must pair again. You can remove a phone on the PC at any time.
- **Your Claude key is encrypted at rest** with Electron `safeStorage` on Windows. After you save it, the page is only told whether a key is saved. This does not protect the key from someone who uses your Windows account.
- **The assistant asks (on the phone) before it** reads, with its file reader, a file outside your Desktop, Documents, Downloads, Pictures, Music and Videos folders or one whose name or folder looks secret (password, token, key and the like), closes a window by name, moves a file, deletes a file (to the Recycle Bin), puts the PC to sleep, restarts it or shuts it down, runs a PowerShell command, or starts Claude Code. Which tools ask is set in code. The model can't change it. Text in a file that is open on the screen, also one the assistant opened, can still be read from the screen without asking.
- **It also asks in some other cases**, for example: turning Wi-Fi off, pressing Enter or clicking Send in chat and mail apps it recognises, clicking a button whose name contains a word like "delete" or "buy", pressing Space or Enter while such a button has the keyboard, and pressing Delete outside a text field or text editor. It also asks when it can't read what a key would press. A click or a key question says the name where it can read one; a spoken Delete in File Explorer asks but doesn't name the file. Enter can trigger a page's default button without a question.
- **Pressing Enter in a terminal window asks first (on the phone), when the assistant recognises a terminal.** Don't rely on terminal detection or confirmation prompts to stop commands from running. A separate setting lets the assistant run PowerShell commands on its own; it is off by default, and leaving it off does not stop the typing route above. If you turn it on, a blocklist refuses some commands. A blocklist is not a sandbox: a command you approve runs as your Windows user. Close terminal windows you don't want reachable from your phone.

### What it does not protect you from

- **Mistakes.** Opening apps, typing, most clicks, renaming a file and "close this window" run without asking. A misheard sentence can do the wrong thing, and unsaved work can be lost.
- **Prompt injection.** Text on your screen or in your files reaches the model. Text written to mislead a model can influence what it does. The confirmations limit this. They don't remove it.

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Requirements

- Windows 11, on a PC that stays on
- Node.js 22.18 or newer
- [Tailscale](https://tailscale.com) on the PC and on the phone, same account, with MagicDNS and HTTPS Certificates on (the phone's microphone only works over HTTPS)
- [Git for Windows](https://git-scm.com/download/win), to clone the repo
- One of: a Claude API key, or [Ollama](https://ollama.com) installed and running, with a model. The default is `qwen3:8b`: run `ollama pull qwen3:8b` before you start OpenNotch.
- [Google Chrome](https://www.google.com/chrome/) for web searches, email drafts and calendar events

## Build from source

### 1. Turn on two Tailscale settings (once)

In the Tailscale admin console, open the DNS page. Turn on MagicDNS, then under **HTTPS Certificates** select **Enable HTTPS**. Tailscale asks you to accept that your machine names and your tailnet's DNS name are published in a public certificate ledger, so check that they contain nothing private. The official steps: [set up HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates).

### 2. Build and start the app

On the PC:

```
git clone https://github.com/Berryderi/opennotch.git
cd opennotch
npm ci
node node_modules/electron/install.js
npm run app:build
npm run app
```

After each update, run `npm ci`, `node node_modules/electron/install.js` and `npm run app:build` again.

On the first start it asks **Start OpenNotch when Windows starts?** (No unless you say Yes; you can change it later from the tray icon). The window then shows **Code to pair a phone** with a 6-digit code. On a first start the line about Jev reads **Jev: downloading its speech model (first start only)…** (about 660 MB). Voice commands work once it reads **Jev ready: it acts on phone commands only (this PC's mic stays off)**. If it says it couldn't download the speech model, check the internet connection and free disk space; it keeps trying. Closing the window keeps OpenNotch in the tray. Quit is in the tray menu.

### 3. Choose the model

For Claude, create an API key in the [Claude Console](https://platform.claude.com/keys/api-keys) (**Create key**; official steps: [get an API key](https://platform.claude.com/docs/en/get-api-key)). On the PC page, paste it under **Jev's Claude brain** and press **Save**. The line then says **key saved**. Read [What leaves your PC](#what-leaves-your-pc) first.

For a local model, leave the key empty and keep Ollama running.

### 4. Make the PC reachable from your phone

On your private network only:

```
tailscale serve --bg --https=8443 3000
```

If it prints a `login.tailscale.com` link and waits, HTTPS certificates are still off: open the link and turn them on.

Use port 8443. Run `tailscale serve status` and check that it lists this one, and that nothing else is served under this PC's Tailscale name, on port 443 or any other port. Never use `tailscale funnel` or a public tunnel.

This forwarding stays on after you quit OpenNotch and after Windows restarts. If another program starts using port 3000, it becomes reachable through it. Turn this one off with `tailscale serve --https=8443 off` when you stop using OpenNotch.

So that the PC page can show the address to open, type `https://<pc-name>.<tailnet>.ts.net:8443` there, under **Details**, in **Phone address (remembered here)**. `tailscale serve status` shows the real name.

### 5. Check it before you pair a phone

Check that the session endpoint refuses a request that doesn't carry the desktop app's key. Run it in a terminal on **another device on your tailnet**. A phone browser can't do this. Replace the example hostname with the one `tailscale serve status` shows.

Windows PowerShell:

```
curl.exe -sS -o NUL -w "%{http_code}\n" -X POST "https://example-pc.example-tailnet.ts.net:8443/api/desk/session"
```

macOS or Linux:

```
curl -sS -o /dev/null -w '%{http_code}\n' -X POST 'https://example-pc.example-tailnet.ts.net:8443/api/desk/session'
```

Continue only if it prints `403`. For anything else, including an error, run `tailscale serve --https=8443 off` and find out why before you pair a phone. This is a basic check, not a complete security test.

### 6. Pair your phone

On the phone, with Tailscale connected:

1. Open `https://<pc-name>.<tailnet>.ts.net:8443/desk`.
2. Type the code from the PC. The PC page then says **Phone: connected**.
3. Tap the big button (**Tap to start**) and allow the microphone. You see the PC's screen.
4. Hold the button (**Hold to talk**), say "open the calculator", let go.

Optional, for a better spoken voice (about 350 MB, runs on the PC): `npm run voice:get`.

To turn it off: `tailscale serve --https=8443 off`, then Quit from the tray menu.

Using it from the phone and troubleshooting are in [docs/TRY-IT.md](docs/TRY-IT.md). More on the desktop app and staying paired is in [docs/DESK.md](docs/DESK.md).

## Known limits

- No installer and no auto-update.
- Windows only. Older Mac code from the hackathon is still in the repo and is not maintained.
- Speech recognition is English only.
- One PC session at a time.
- In our own testing, the default local model made more mistakes than the Claude configuration we used. We have not published a formal comparison.
- It can't control windows that run as administrator.

## History

The commit history in this repo is the original history with private data removed; commit dates are unchanged.

- **Nov 28, 2026**: Started as a hackathon project in Toronto: talk into your phone, your Mac does it.
- **Nov 29**: Moved to Windows, became a desktop app, and Jev, my voice assistant for the PC, was merged in. I had been building Jev separately since September, in another private repo.
- **Nov 30**: Renamed from PocketNotch to OpenNotch.
- **Dec 2**: Start Claude Code on a project from the phone.
- **Dec 4**: PC-side requests need a key made at each app start, after a security check.
- **Dec 11**: Pair your phone once.

The original private repo, with GitHub's server timestamps for this work, is kept as an archive.

The hackathon version was a team build. See [CREDITS.md](CREDITS.md).

## Credits

See [CREDITS.md](CREDITS.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

OpenNotch's own source code is licensed under the [Apache License 2.0](LICENSE). Third-party dependencies, downloaded models and voice files keep their own licences. See [CREDITS.md](CREDITS.md) and [NOTICE](NOTICE).
