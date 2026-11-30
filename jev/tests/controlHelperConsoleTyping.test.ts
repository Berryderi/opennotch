import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Typing into a classic console (conhost: Windows PowerShell 5.1, cmd). conhost drops KEYEVENTF_UNICODE input, so
// the helper sends real keys there (issue #25). The script only runs on Windows: the first block pins its structure
// on every OS, the second compiles the helper's own C# and runs the pure mapping (no input is ever sent).
const SCRIPT = path.join(__dirname, "..", "resources", "control-helper.ps1");
const script = readFileSync(SCRIPT, "utf8").replace(/\r\n/g, "\n");

/** The body of `static <type> <name>(...) { ... }`, by brace matching. */
function body(name: string): string {
  const start = script.search(new RegExp(`static [A-Za-z\\[\\]<>]+ ${name}\\(`));
  if (start < 0) throw new Error(`no function ${name} in the helper`);
  const open = script.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < script.length; i++) {
    if (script[i] === "{") depth++;
    if (script[i] === "}" && --depth === 0) return script.slice(open, i + 1);
  }
  throw new Error(`unbalanced braces in ${name}`);
}

describe("control helper: typing into a classic console (structure)", () => {
  const type = body("Type");

  it("takes the key path only for a classic console window (class ConsoleWindowClass)", () => {
    expect(script).toContain('const string CONSOLE_CLASS = "ConsoleWindowClass";');
    expect(body("IsConsole")).toMatch(/cls\.ToString\(\) == CONSOLE_CLASS/);
    expect(type).toMatch(/INPUT\[\] consoleKeys = IsConsole\(w\) \? ConsoleTyping\(w, text, out capsUnknown\) : null;/);
  });

  it("keeps every check, and the exact-window gate stays right before either send", () => {
    const gate = type.search(/string refused = Refuse\(w, false\) \?\? InputBlock\(w\);/);
    const reject = type.search(/if \(refused != null\) return Fail\(id, refused\);/);
    const consoleSend = type.search(/if \(consoleKeys != null\) return Send\(id, consoleKeys\);/);
    const unicodeSend = type.search(/return Send\(id, inputs\);/);
    expect(gate).toBeGreaterThan(type.search(/text\.Length > MAX_TYPE_CHARS/));
    expect(gate).toBeGreaterThan(0);
    // The refusal itself, not just the check: without it the text would go to whatever window is in front.
    expect(reject, "Type no longer refuses when the gate fails").toBeGreaterThan(gate);
    expect(consoleSend).toBeGreaterThan(reject);
    expect(unicodeSend).toBeGreaterThan(consoleSend);
    // Nothing between the gate and the sends but the failure reply.
    expect(type.slice(gate, consoleSend)).not.toMatch(/ConsoleTyping|ModifierHeld|Thread\.Sleep/);
    // Exactly one refusal and one statement between the gate and the console send.
    expect(type.slice(gate, consoleSend).trim().split("\n")).toHaveLength(2);
  });

  it("other windows keep the Unicode path, unchanged", () => {
    expect(type).toMatch(/inputs\[2 \* k\] = Key\(0, text\[k\], KEYEVENTF_UNICODE\);/);
    expect(type).toMatch(/inputs\[2 \* k \+ 1\] = Key\(0, text\[k\], KEYEVENTF_UNICODE \| KEYEVENTF_KEYUP\);/);
  });

  it("refuses ('blocked') while Shift, Ctrl, Alt or Win is held, or Caps Lock can't be read, before anything is sent", () => {
    expect(type).toMatch(/if \(capsUnknown \|\| \(consoleKeys != null && ModifierHeld\(\)\)\) return Fail\(id, "blocked"\);/);
    expect(body("ModifierHeld")).toMatch(/VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN/);
    expect(body("ModifierHeld")).toMatch(/GetAsyncKeyState\(vk\) & 0x8000/);
  });

  it("maps with the console window's own layout and reads Caps Lock", () => {
    const typing = body("ConsoleTyping");
    expect(typing).toMatch(/uint thread = GetWindowThreadProcessId\(w, out pid\);\s*IntPtr layout = GetKeyboardLayout\(thread\);/);
    expect(typing).toMatch(/VkKeyScanEx\(c, layout\)/);
    expect(typing).toMatch(/capsUnknown = !ConsoleCapsLock\(thread, out capsLock\);\s*if \(capsUnknown\) return null;/);
    // All or nothing: no mapping, no keys (the caller then types the whole string as Unicode).
    expect(typing).toMatch(/return keys == null \? null : ConsoleInputs\(keys, layout\);/);
  });

  it("reads Caps Lock as the console's thread sees it, attached only for the read, and fails closed", () => {
    const caps = body("ConsoleCapsLock");
    expect(caps).toMatch(/!AttachThreadInput\(own, thread, true\)\) return false;/);
    expect(caps).toMatch(/try \{ on = \(GetKeyState\(VK_CAPITAL\) & 1\) != 0; \}\s*finally \{ AttachThreadInput\(own, thread, false\); \}/);
    // The helper's own (possibly stale) key state is never read for the console path.
    expect(body("ConsoleTyping")).not.toMatch(/GetKeyState/);
  });

  it("accepts only no modifier or Shift alone, and checks each key gives back exactly its character", () => {
    const keys = body("ConsoleKeys");
    expect(keys).toMatch(/if \(scan == -1\) return null;/);
    expect(keys).toMatch(/if \(mods != 0 && mods != SCAN_SHIFT\) return null;/);
    expect(keys).toMatch(/if \(typed\(vk, shift\) != c\) return null;/);
    expect(keys).toMatch(/if \(capsLock && Char\.ToUpperInvariant\(c\) != Char\.ToLowerInvariant\(c\)\) shift = !shift;/);
    // A dead key or a key giving several characters never counts.
    expect(body("TypedBy")).toMatch(/return n == 1 \? buffer\[0\] : '\\0';/);
    expect(body("TypedBy")).toMatch(/TOUNICODE_KEEP_STATE/);
  });

  it("sends real key downs and ups, never Unicode packets, Shift wrapped around shifted keys", () => {
    const inputs = body("ConsoleInputs");
    expect(inputs).not.toMatch(/KEYEVENTF_UNICODE/);
    expect(inputs).toMatch(/if \(shift\) inputs\.Add\(Key\(VK_SHIFT, shiftScan, 0\)\);\s*inputs\.Add\(Key\(vk, scan, 0\)\);\s*inputs\.Add\(Key\(vk, scan, KEYEVENTF_KEYUP\)\);\s*if \(shift\) inputs\.Add\(Key\(VK_SHIFT, shiftScan, KEYEVENTF_KEYUP\)\);/);
  });
});

// The helper's C# compiled on its own (Add-Type, never Run): ConsoleKeys with a hand-made US layout, and with this
// PC's real layout. Reads only; no input is sent.
const PROBE = String.raw`param([string]$Source)
$ErrorActionPreference = "Stop"
$references = "UIAutomationClient", "UIAutomationTypes", "WindowsBase", "System.Core", "System.Data", "System.Management" | ForEach-Object { [System.Reflection.Assembly]::LoadWithPartialName($_).Location }
Add-Type -ReferencedAssemblies $references -TypeDefinition ([IO.File]::ReadAllText($Source))
$flags = [Reflection.BindingFlags]'NonPublic,Static'
$consoleKeys = [ControlHelper].GetMethod('ConsoleKeys', $flags)
$typedBy = [ControlHelper].GetMethod('TypedBy', $flags)
$vkScan = [ControlHelper].GetMethod('VkKeyScanEx', $flags)
$getLayout = [ControlHelper].GetMethod('GetKeyboardLayout', $flags)
$inputsOf = [ControlHelper].GetMethod('ConsoleInputs', $flags)

# A US layout by hand: character code -> VkKeyScanEx's answer (0x100 = Shift, 0x600 = AltGr).
$us = @{}
foreach ($c in [char[]]'abcdefghijklmnopqrstuvwxyz') { $us[[int]$c] = [int][char]::ToUpperInvariant($c) }
foreach ($c in [char[]]'ABCDEFGHIJKLMNOPQRSTUVWXYZ') { $us[[int]$c] = 0x100 + [int]$c }
foreach ($c in [char[]]'0123456789 ') { $us[[int]$c] = [int]$c }
$us[[int][char]'!'] = 0x131; $us[[int][char]'?'] = 0x1BF; $us[[int][char]'/'] = 0xBF; $us[[int][char]'\'] = 0xDC
$us[[int][char]':'] = 0x1BA; $us[[int][char]'.'] = 0xBE; $us[[int][char]'-'] = 0xBD
$us[0x20AC] = 0x645
$us[[int][char]"'"] = 0xDE
# What each non-letter key gives back; the apostrophe key is left out, as a dead key gives nothing yet.
$back = @{}
foreach ($code in $us.Keys) {
  $v = $us[$code]; $vk = $v -band 0xFF
  if (($vk -lt 0x41 -or $vk -gt 0x5A) -and $vk -ne 0xDE) { $back["$vk," + (($v -shr 8) -eq 1)] = [char]$code }
}
$script:caps = $false
$keyOf = [Func[char, int16]] { param([char]$c) if ($us.ContainsKey([int]$c)) { [int16]$us[[int]$c] } else { [int16]-1 } }
$typed = [Func[uint16, bool, char]] {
  param([uint16]$vk, [bool]$shift)
  if ($vk -ge 0x41 -and $vk -le 0x5A) { if ($shift -ne $script:caps) { return [char]$vk } else { return [char]($vk + 32) } }
  $key = "$vk," + $shift
  if ($back.ContainsKey($key)) { return [char]$back[$key] }
  return [char]0
}
function Plan([string]$text, [bool]$capsOn) {
  $script:caps = $capsOn
  $r = $consoleKeys.Invoke($null, @($text, $keyOf, $typed, $capsOn))
  if ($null -eq $r) { return $null }
  return ,([int[]]$r)
}
$out = [ordered]@{}
$out.npm = Plan 'npm test' $false
$out.mixed = Plan 'Aa1!?' $false
$out.path = Plan 'C:\x y\z.txt' $false
$out.capsNpm = Plan 'npm' $true
$out.capsMixed = Plan 'Aa1!' $true
$out.accent = Plan ('caf' + [char]0xE9) $false
$out.altGr = Plan ('a' + [char]0x20AC) $false
$out.deadKey = Plan "it's" $false

$hkl = $getLayout.Invoke($null, @([uint32]0))
$realKeyOf = [Func[char, int16]] { param([char]$c) $vkScan.Invoke($null, @($c, $hkl)) }
$realTyped = [Func[uint16, bool, char]] { param([uint16]$vk, [bool]$shift) $typedBy.Invoke($null, @($vk, $shift, $false, $hkl)) }
$real = $consoleKeys.Invoke($null, @('npm test', $realKeyOf, $realTyped, $false))
$out.real = if ($null -eq $real) { $null } else { ,([int[]]$real) }

$sent = $inputsOf.Invoke($null, @([int[]]@(0x41, 0x141), $hkl))
$out.inputs = @($sent | ForEach-Object { [string]$_.u.ki.wVk + ':' + [string]$_.u.ki.dwFlags })
$out | ConvertTo-Json -Compress -Depth 4
`;

describe.skipIf(process.platform !== "win32")("control helper: console key mapping, compiled on this PC (sends nothing)", () => {
  const POWERSHELL = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  let dir = "";
  let result: Record<string, unknown> = {};

  beforeAll(() => {
    const begin = script.indexOf("-TypeDefinition @'\n");
    const end = script.indexOf("\n'@\n", begin);
    if (begin < 0 || end < 0) throw new Error("no C# block in the helper");
    dir = mkdtempSync(path.join(os.tmpdir(), "jev-console-keys-"));
    writeFileSync(path.join(dir, "helper.cs"), script.slice(begin + "-TypeDefinition @'\n".length, end));
    writeFileSync(path.join(dir, "probe.ps1"), PROBE);
    const out = execFileSync(
      POWERSHELL,
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(dir, "probe.ps1"), "-Source", path.join(dir, "helper.cs")],
      { windowsHide: true, encoding: "utf8", timeout: 60_000 },
    );
    result = JSON.parse(out.trim()) as Record<string, unknown>;
  }, 70_000);

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const S = 0x100;
  it("plain letters, digits and space: the key alone", () => {
    expect(result.npm).toEqual([0x4e, 0x50, 0x4d, 0x20, 0x54, 0x45, 0x53, 0x54]);
  });

  it("capitals and shifted symbols get Shift", () => {
    expect(result.mixed).toEqual([S | 0x41, 0x41, 0x31, S | 0x31, S | 0xbf]);
    expect(result.path).toEqual([S | 0x43, S | 0xba, 0xdc, 0x58, 0x20, 0x59, 0xdc, 0x5a, 0xbe, 0x54, 0x58, 0x54]);
  });

  it("Caps Lock on flips Shift for letters only", () => {
    expect(result.capsNpm).toEqual([S | 0x4e, S | 0x50, S | 0x4d]);
    expect(result.capsMixed).toEqual([0x41, S | 0x41, 0x31, S | 0x31]);
  });

  it("a character with no key, an AltGr key or a dead key: no keys at all (the whole string goes as Unicode)", () => {
    expect(result.accent).toBeNull();
    expect(result.altGr).toBeNull();
    expect(result.deadKey).toBeNull();
  });

  it("this PC's own layout types 'npm test' as plain keys", () => {
    expect(result.real).toEqual([0x4e, 0x50, 0x4d, 0x20, 0x54, 0x45, 0x53, 0x54]);
  });

  it("builds key down/up pairs, with Shift around a shifted key", () => {
    expect(result.inputs).toEqual(["65:0", "65:2", "16:0", "65:0", "65:2", "16:2"]);
  });
});
