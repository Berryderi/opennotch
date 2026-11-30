// pttwatch: holds VoiceOS's agent push-to-talk keys (left Control + left Option) while a phone clip plays.
//
// Build:  swiftc -O -o pttwatch tools/mac/pttwatch.swift
// Run:    ./pttwatch <6-digit pairing code> [baseURL]     (baseURL default http://127.0.0.1:3001)
//
// The Terminal app that runs it needs System Settings > Privacy & Security > Accessibility, or the keypresses are ignored.
//
// It polls GET /api/desk/status (header x-desk-code) every 150 ms. On a new lastSayAt (the phone sent a clip):
//   1. presses Escape once to end VoiceOS's previous conversation (skipped for a quick follow-up, see FOLLOW_UP_WINDOW),
//   2. holds left Control + left Option,
//   3. releases RELEASE_MARGIN after lastPlayedAt >= that lastSayAt (the host page finished playing the clip),
//      or after SAFETY_RELEASE if the host never reports it played.
// Ctrl+C / SIGTERM releases the keys before exiting.
import CoreGraphics
import Foundation

/// Keep holding this long after the host reports the clip played. VoiceOS's audio pipeline lags the playback;
/// shorter margins cut the last words off sentences in the demo.
let RELEASE_MARGIN: TimeInterval = 3.0
/// If the previous release was less than this long ago, skip the Escape, so a quick follow-up ("yes") stays in
/// the same VoiceOS conversation instead of starting a new one.
let FOLLOW_UP_WINDOW: TimeInterval = 25.0
/// Never hold the keys longer than this, whatever the server says.
let SAFETY_RELEASE: TimeInterval = 20.0
let POLL_MICROSECONDS: useconds_t = 150_000

let args = CommandLine.arguments
guard args.count >= 2, args[1].range(of: "^[0-9]{6}$", options: .regularExpression) != nil else {
  FileHandle.standardError.write("usage: pttwatch <6-digit pairing code> [baseURL default http://127.0.0.1:3001]\n".data(using: .utf8)!)
  exit(2)
}
let code = args[1]
let base = args.count > 2 ? args[2] : "http://127.0.0.1:3001"
guard let statusURL = URL(string: base + "/api/desk/status") else {
  FileHandle.standardError.write("pttwatch: bad baseURL \(base)\n".data(using: .utf8)!)
  exit(2)
}

let KEY_CONTROL_LEFT: CGKeyCode = 59
let KEY_OPTION_LEFT: CGKeyCode = 58
let KEY_ESCAPE: CGKeyCode = 53
let src = CGEventSource(stateID: .hidSystemState)

func log(_ s: String) { print("\(Date()) \(s)"); fflush(stdout) }

/// A modifier key change (modifiers are flagsChanged events, not keyDown/keyUp).
func modifier(_ key: CGKeyCode, _ down: Bool, _ flags: CGEventFlags) {
  let e = CGEvent(keyboardEventSource: src, virtualKey: key, keyDown: down)
  e?.type = .flagsChanged
  e?.flags = flags
  e?.post(tap: .cghidEventTap)
  usleep(30_000)
}
func hold() {
  modifier(KEY_CONTROL_LEFT, true, [.maskControl])
  modifier(KEY_OPTION_LEFT, true, [.maskControl, .maskAlternate])
}
func release() {
  modifier(KEY_OPTION_LEFT, false, [.maskControl])
  modifier(KEY_CONTROL_LEFT, false, [])
}
func pressEscape() {
  CGEvent(keyboardEventSource: src, virtualKey: KEY_ESCAPE, keyDown: true)?.post(tap: .cghidEventTap)
  CGEvent(keyboardEventSource: src, virtualKey: KEY_ESCAPE, keyDown: false)?.post(tap: .cghidEventTap)
  usleep(200_000)
}

/// (lastSayAt, lastPlayedAt) from the server, or nils if it can't be reached.
func status() -> (Double?, Double?) {
  var req = URLRequest(url: statusURL)
  req.timeoutInterval = 1
  req.setValue(code, forHTTPHeaderField: "x-desk-code")
  let sem = DispatchSemaphore(value: 0)
  var out: (Double?, Double?) = (nil, nil)
  URLSession.shared.dataTask(with: req) { d, _, _ in
    if let d = d, let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
      out = (j["lastSayAt"] as? Double, j["lastPlayedAt"] as? Double)
    }
    sem.signal()
  }.resume()
  _ = sem.wait(timeout: .now() + 1.5)
  return out
}

signal(SIGINT) { _ in release(); exit(0) }
signal(SIGTERM) { _ in release(); exit(0) }

var lastSay = status().0
var lastRelease = Date.distantPast
var holding = false
var holdSay = 0.0
var holdStart = Date()
var releaseAt: Date? = nil
log("watching \(base) (lastSayAt=\(lastSay.map { String($0) } ?? "none"))")

while true {
  let (say, played) = status()
  if let s = say, s != lastSay {
    lastSay = s
    if !holding {
      if Date().timeIntervalSince(lastRelease) > FOLLOW_UP_WINDOW { pressEscape() }
      hold()
      holding = true
      log("HOLD (new clip \(s))")
    }
    // A new clip while holding: keep holding and wait for this one to play.
    holdSay = s
    holdStart = Date()
    releaseAt = nil
  }
  if holding {
    if releaseAt == nil, let p = played, p >= holdSay { releaseAt = Date().addingTimeInterval(RELEASE_MARGIN) }
    if let r = releaseAt, Date() >= r {
      release(); holding = false; lastRelease = Date(); log("RELEASE (played)")
    } else if Date().timeIntervalSince(holdStart) > SAFETY_RELEASE {
      release(); holding = false; lastRelease = Date(); log("RELEASE (\(Int(SAFETY_RELEASE)) s safety)")
    }
  }
  usleep(POLL_MICROSECONDS)
}
