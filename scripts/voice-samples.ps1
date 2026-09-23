# Makes a voice test set for `npm run eval:voice` with Windows' built-in text-to-speech:
# every phrase below in every installed voice, as 16 kHz mono WAVs plus cases.json.
# Synthetic speech is cleaner than a real microphone, so treat the results as a best case.
# To test your own voice instead, record WAVs in the same format and list them in cases.json.
param([string]$Out = (Join-Path $env:APPDATA "jev-launcher\voice-samples"))

$phrases = @(
  "chrome on my school account, spotify, discord and rocket league",
  "open obsidian and my downloads folder",
  "spotify discord rocket league",
  "gmail on school and google classroom",
  "visual studio code, file explorer, and steam",
  "claude and youtube",
  "the video editor and notepad",
  "epic games launcher then minecraft"
)

Add-Type -AssemblyName System.Speech
New-Item -ItemType Directory -Force $Out | Out-Null
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$cases = @()
$v = 0
foreach ($voice in ($synth.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name })) {
  $synth.SelectVoice($voice)
  for ($p = 0; $p -lt $phrases.Count; $p++) {
    $file = "v$v-p$p.wav"
    $synth.SetOutputToWaveFile((Join-Path $Out $file), $format)
    $synth.Speak($phrases[$p])
    $synth.SetOutputToNull()
    $cases += [pscustomobject]@{ file = $file; text = $phrases[$p] }
  }
  $v++
}
ConvertTo-Json @($cases) | Out-File -Encoding utf8 (Join-Path $Out "cases.json")
Write-Output "Wrote $($cases.Count) phrases to $Out"
