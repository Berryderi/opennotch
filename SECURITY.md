# Security

OpenNotch lets a phone see and control a Windows PC, so security reports matter a lot here.

## How to report

Report it privately on GitHub: open the **Security** tab of this repository and choose **Report a vulnerability**. If that option is missing, open an issue asking for a private way to report it. Don't put any details of the vulnerability in the issue.

Please don't open a public issue, pull request or discussion for a vulnerability.

Helpful to include:

- what an attacker can do, and what they need first (same Wi-Fi, same tailnet, a paired phone, a file on the PC)
- the steps to reproduce it
- the commit you tested
- how you ran it (the desktop app, or `npm run demo`)

Don't include real keys, tokens or personal files. This is a small project with no paid team and no bug bounty. We'll answer as soon as we can.

## Supported version

Only the latest `main`. There are no maintained releases.

## In scope

- Controlling the PC, or seeing its screen, without pairing
- Getting around the 6-digit code, the lockout or a paired phone's removal
- Passing as "the PC" without being the app's own window
- Direct access to the server through a non-loopback network interface in the default setup, or unintended access through the documented Tailscale Serve setup
- Making an action that should ask for confirmation run without asking, including through text in a file, a web page or a window
- Reading the saved Claude API key
- Data being sent somewhere the README doesn't say it goes

## Out of scope

- Setups the docs tell you not to use: `tailscale funnel`, a public tunnel, or other services served under the PC's Tailscale name
- Someone who already controls your Windows account or has administrator rights on the PC
- Someone holding an unlocked phone that is already paired
- Actions the README already says run without asking
- A misheard or misunderstood command, with no attacker
- Vulnerabilities in Tailscale, Windows, Ollama, Claude or another dependency, unless OpenNotch makes them reachable

## Please don't

- Test against a PC, phone, tailnet or account that isn't yours.
- Read, change or delete other people's data.
- Run denial-of-service or spam tests against anyone.
