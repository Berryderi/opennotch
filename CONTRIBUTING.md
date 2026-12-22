# Contributing

Thanks for looking. This is a small, early project.

## Before you write code

- Open an issue first and say what you want to change. It saves you work if we'd do it differently.
- Security problems don't go in issues. See [SECURITY.md](SECURITY.md).

## Pull requests

- Keep them small. One change per PR.
- Say what you changed, why, and how you checked it.
- A bug fix comes with a test that fails without it, when that's possible.
- Changes to pairing, to who counts as the PC, or to what asks for confirmation get a slower, closer review.

## Checks

Run these before you open the PR:

You need Node.js 22.18 or newer.

```
npm ci
npm run lint
npm run jev:typecheck
npm run build
npm test
```

If you touched `src/lib/desk` or `src/app/api/desk`, also run the desk API test. It needs a server of its own, on a spare port:

```
# bash
OPENNOTCH_DEV_NO_HOST_KEY=1 npx next start -p 3101 -H 127.0.0.1

# PowerShell
$env:OPENNOTCH_DEV_NO_HOST_KEY = "1"; npx next start -p 3101 -H 127.0.0.1
```

The variable lets the test script act as the PC. Without it the PC-only routes answer 403. Use it only for a server like this one, on your own machine. Use a separate test terminal for it, close that terminal when you are done, and never forward that port (`tailscale serve`, a tunnel or a port mapping).

and in a second terminal:

```
npm run desk:test
```

If you touched the PC page or how it talks to Jev, also run the Jev page test. It starts its own server on port 3201, with a fake Jev:

```
npm run build
npm run desk:jev-test
```

Never point `desk:test` at the OpenNotch app you are using. Quit the app before `npm run build` if it runs from the same folder. The main tests expect Windows.

## No secrets

Never commit API keys, tokens, `.env` files, `devices.json`, `bridge.json`, logs, or screenshots and recordings of your own screen. That goes for issues and PR descriptions too.

## Terms

Contributions are accepted under the project's [Apache-2.0 licence](LICENSE). There are no other terms: no CLA and no DCO sign-off.
