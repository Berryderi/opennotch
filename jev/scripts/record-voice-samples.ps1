param(
  [string]$OutDir = (Join-Path $env:APPDATA 'jev-launcher\my-voice')
)
# Records the user's own voice reading fixed phrases, for the offline speech eval (npm run eval:voice -- <OutDir>).
# Each phrase: press Enter, say it, press Enter. "r" + Enter redoes the last one, "q" + Enter stops (what is done is
# kept). Writes 16 kHz mono 16-bit WAVs and cases.json to OutDir. Nothing leaves the PC. Uses Windows' own MCI
# recorder (winmm.dll); no install.
$ErrorActionPreference = 'Stop'

$phrases = @(
  'open notepad', 'open spotify', 'open discord', 'open chrome', 'open calculator', 'open file explorer',
  'open youtube', 'open google classroom', 'open my downloads folder', 'switch to discord',
  'click sign in', 'double click downloads', 'right click recycle bin', 'show numbers', 'click twelve',
  'hide numbers', 'type hello world', 'press enter', 'copy that', 'paste that', 'undo that', 'select all',
  'new tab', 'close tab', 'go back', 'scroll down a lot', 'scroll to top', 'close window', 'minimize',
  'maximize', 'move this to the other screen', 'snap left', 'open notepad on screen two', 'stop that',
  'confirm', 'stop listening',
  'open notepad and type remember to buy milk tomorrow',
  'search youtube for lofi hip hop beats to study to',
  'open google docs and make a new document',
  'open my english essay in word',
  'go to gmail and open the newest email',
  'open spotify and play my liked songs',
  'open the downloads folder and sort by date',
  'write an email to my teacher saying i will be late',
  'open file explorer and go to my projects folder',
  'close everything on the second screen'
)

Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Mci {
  [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
  static extern int mciSendStringW(string command, StringBuilder ret, int retLen, IntPtr hwnd);
  public static void Send(string command) {
    var sb = new StringBuilder(256);
    int err = mciSendStringW(command, sb, 256, IntPtr.Zero);
    if (err != 0) throw new Exception("MCI error " + err + " on: " + command);
  }
}
'@

function Start-Rec {
  try { [Mci]::Send('close rec') } catch { }
  [Mci]::Send('open new type waveaudio alias rec')
  [Mci]::Send('set rec bitspersample 16 samplespersec 16000 channels 1 bytespersec 32000 alignment 2')
  [Mci]::Send('record rec')
}

function Save-Rec([string]$path) {
  [Mci]::Send('stop rec')
  [Mci]::Send(('save rec "{0}"' -f $path))
  [Mci]::Send('close rec')
}

New-Item -ItemType Directory -Force $OutDir | Out-Null
$casesPath = Join-Path $OutDir 'cases.json'
$cases = @{}
if (Test-Path $casesPath) {
  foreach ($c in (Get-Content $casesPath -Raw | ConvertFrom-Json)) { $cases[$c.file] = $c.text }
}

Write-Host ''
Write-Host ('Recording {0} phrases into {1}' -f $phrases.Count, $OutDir)
Write-Host 'For each: press Enter, say it the way you normally would, press Enter.'
Write-Host 'Type r then Enter to redo the last one, q then Enter to stop.'
Write-Host ''

$i = 0
while ($i -lt $phrases.Count) {
  $text = $phrases[$i]
  $file = 'p{0:D2}.wav' -f ($i + 1)
  $answer = Read-Host ('[{0}/{1}] "{2}"  (Enter to start)' -f ($i + 1), $phrases.Count, $text)
  if ($answer -eq 'q') { break }
  if ($answer -eq 'r') { if ($i -gt 0) { $i -= 1 }; continue }
  Start-Rec
  Read-Host '   recording... say it, then Enter' | Out-Null
  Save-Rec (Join-Path $OutDir $file)
  $cases[$file] = $text
  $list = $cases.GetEnumerator() | Sort-Object Name | ForEach-Object { [pscustomobject]@{ file = $_.Name; text = $_.Value } }
  $json = ConvertTo-Json @($list) -Depth 3
  [System.IO.File]::WriteAllText($casesPath, $json, (New-Object System.Text.UTF8Encoding($false)))
  $i += 1
}

Write-Host ''
Write-Host ('Done: {0} recordings saved in {1}. Tell Claude "recorded".' -f $cases.Count, $OutDir)
