# Try OpenNotch

**This is the hackathon demo guide (Mac + VoiceOS, public tunnel). Don't use it to set up your own computer:** a public tunnel leaves only a 6-digit code between the internet and your computer. Use Tailscale as in [DESK.md](DESK.md).

`<your-tunnel-url>` below is the `https://….trycloudflare.com` address that `cloudflared` prints on the Mac (step 4 of the second section). It changes every time the tunnel starts.

## Judges: try it on your phone

1. Someone at our table has the Mac page open; it shows a 6-digit code in big numbers.
2. On your phone, open **`<your-tunnel-url>/desk`** in the browser.
3. Type the 6-digit code from the Mac.
4. Tap **Enable mic** and allow the microphone.
5. You now see the Mac's screen live on your phone.
6. Press and hold **Hold to talk**, say what you want (for example "open the calculator"), then let go.
7. Watch the Mac do it on your phone. The phone says "Played on Mac" when the Mac has played your voice to VoiceOS.
8. If VoiceOS answers out loud, the phone plays the answer back to you.
9. Nothing is installed on your phone: it is just a web page.

## Use it with your own Mac

1. You need: a Mac with VoiceOS, Chrome and Homebrew. In Terminal, in this repo: `bash scripts/opennotch-mac-setup.sh` (add `--dry-run` to only see what it checks). It installs BlackHole 2ch only if you answer **y**; restart the Mac after that install.
2. VoiceOS settings: microphone (input) = **BlackHole 2ch**.
3. Start the app on the Mac: `npm run build && npx next start -p 3001 -H 127.0.0.1`.
4. In a second Terminal: `brew install cloudflared`, then `cloudflared tunnel --url http://127.0.0.1:3001`. It prints `<your-tunnel-url>`.
5. In Chrome on the Mac open **http://localhost:3001/desk/host** (localhost: only the Mac itself can create the code).
6. Click **Start sharing the screen** and pick **Entire screen**. Set **Play through** to **BlackHole 2ch**, then click **Enable audio / Test**.
7. On your phone open `<your-tunnel-url>/desk` and type the code the Mac page shows.
8. While the phone's voice plays on the Mac, a helper holds **Ctrl+Option** (the VoiceOS agent key; fn+space is only dictation). The page waits 0.6 s before each clip, so there is time to press it.
9. Anyone with the tunnel address and the code can see your screen: stop `cloudflared` (Ctrl+C) when you are done.

Full setup, troubleshooting and plan B details: [`docs/DESK.md`](DESK.md).
