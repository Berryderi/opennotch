# Mac tools

## pttwatch: the VoiceOS hotkey helper

VoiceOS's agent only listens while **left Control + left Option** are held (push-to-talk). `pttwatch` holds them while each phone clip plays into BlackHole 2ch, so nobody has to sit at the Mac.

```
swiftc -O -o pttwatch tools/mac/pttwatch.swift
./pttwatch <6-digit code from /desk/host> http://127.0.0.1:3000   # base URL defaults to http://127.0.0.1:3001
```

- Give the Terminal app **Accessibility** permission (System Settings > Privacy & Security > Accessibility), or the keypresses are ignored.
- It polls `GET /api/desk/status` every 150 ms. On a new clip it presses Escape once (ends VoiceOS's previous conversation; skipped if the last release was under 25 s ago, so a quick "yes" stays in the same conversation), holds Ctrl+Opt, and releases 3 s after the host reports the clip played (20 s safety release). Ctrl+C releases the keys.

## npm run mac:guard: is the Mac golden path working?

Opt-in, not part of `npm test`. It only reads: it never presses keys or changes VoiceOS settings.

```
npm run mac:guard -- --static                 # static checks only, non-interactive
MAC_GUARD_CODE=123456 MAC_GUARD_BASE_URL=http://127.0.0.1:3000 npm run mac:guard
```

Static checks: macOS (otherwise it skips), BlackHole 2ch installed, VoiceOS installed and running, VoiceOS's log present (a WARN if VoiceOS's last recording was not on BlackHole 2ch), and `pttwatch.swift` compiles.

Live round trip (with `MAC_GUARD_CODE`): start the app, open `/desk/host` (Play through = BlackHole 2ch), run `pttwatch` in another Terminal, then run the check and **hold Talk on the phone** when it says so. It passes when VoiceOS's log (`~/Library/Logs/VoiceOS/main.log`, read from "now") shows `Recording started on device: BlackHole 2ch` and a non-empty agent transcript. `MAC_GUARD_TIMEOUT` (seconds, default 90) sets how long it waits; on timeout it says which step never happened.
