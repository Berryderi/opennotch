# OpenNotch

Your computer's voice assistant, in your pocket. Open a web page on your phone, see your computer's screen live, hold a button and talk: the assistant on the computer does the work, and its answer plays back on your phone.

- Computer page: `/desk/host` · Phone page: `/desk` · Landing: `/opennotch`
- **Start here: [docs/HANDOFF.md](docs/HANDOFF.md)** (state, how it works, how to run, what's next)
- Mac + VoiceOS setup runbook: [docs/DESK.md](docs/DESK.md) · Try it: [docs/TRY-IT.md](docs/TRY-IT.md)
- Mac hotkey helper + opt-in golden-path check (`npm run mac:guard`): [tools/mac/README.md](tools/mac/README.md)

## Run it
```
npm ci
npm run demo     # build + start on 127.0.0.1:3000
npm test
```
The phone needs HTTPS for the mic: `tailscale serve --bg 3000`, with Tailscale on the phone too. Never put it on a public address (`tailscale funnel`, a `cloudflared` tunnel): then only a 6-digit code stands between the internet and your computer. The Windows app: [docs/DESK.md](docs/DESK.md), "Desktop app (Windows)".

Dependencies: Next.js 16, React 19, qrcode (plus posthog-js, posthog-node and zod, unused, left over from the original repo). Credits: [CREDITS.md](CREDITS.md).
