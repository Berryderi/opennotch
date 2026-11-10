# Makes the keyword-spotter fixtures in tests/fixtures with Windows' built-in offline text-to-speech
# (no recording of a person, nothing leaves the PC): gaze mode's phrases ("open it"; cursor mode's "click it", "double click", "right click", "scroll down", "scroll up") and phrases that must not trigger them. 16 kHz mono 16-bit PCM, ~0.3 s of
# silence before and after.
param(
  [string]$Out = (Join-Path $PSScriptRoot "..\tests\fixtures"),
  # The voice the committed fixtures were made with; any installed voice works if it is missing.
  [string]$Voice = "Microsoft David Desktop"
)

$fixtures = [ordered]@{
  "open-it.wav"       = "open it"
  "open.wav"          = "open"
  "hello-there.wav"   = "hello there"
  "happen.wav"        = "happen"
  "open-the-door.wav" = "open the door"
  "hope-it.wav"       = "hope it"
  "click-it.wav"      = "click it"
  "double-click.wav"  = "double click"
  "right-click.wav"   = "right click"
  "scroll-down.wav"   = "scroll down"
  "scroll-up.wav"     = "scroll up"
  "click.wav"         = "click"
  "scroll.wav"        = "scroll"
  "kick-it.wav"       = "kick it"
  "trick-it.wav"      = "trick it"
  "write-it.wav"      = "write it"
  "right-quick.wav"   = "right quick"
  "roll-down.wav"     = "roll down"
  "double.wav"        = "double"
  "sick-of-it.wav"    = "sick of it"
  "quick-fit.wav"     = "quick fit"
}

Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$installed = $synth.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name }
if ($installed -contains $Voice) { $synth.SelectVoice($Voice) }
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
foreach ($file in $fixtures.Keys) {
  $ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>" +
    "<break time='300ms'/>$($fixtures[$file])<break time='300ms'/></speak>"
  $synth.SetOutputToWaveFile((Join-Path $Out $file), $format)
  $synth.SpeakSsml($ssml)
  $synth.SetOutputToNull()
}
$used = $synth.Voice.Name
$synth.Dispose()
Write-Output "Wrote $($fixtures.Count) fixtures to $Out with $used"
