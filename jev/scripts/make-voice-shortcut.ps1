# Creates "Jev Voice" on the Desktop and in the Start menu: one click starts the launcher with voice control on
# (or turns voice control on in the launcher that is already running). Safe to run again: it rewrites the same two files.
# Run: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\make-voice-shortcut.ps1
$ErrorActionPreference = 'Stop'

$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$electron = Join-Path $repo 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path -LiteralPath $electron)) { throw "Electron not found at $electron. Run npm install in $repo first." }
if (-not (Test-Path -LiteralPath (Join-Path $repo 'dist\main.js'))) { throw "No build in $repo. Run npm run build there first." }

# GetFolderPath follows OneDrive when it has moved the Desktop.
$places = @(
  [Environment]::GetFolderPath('Desktop'),
  [Environment]::GetFolderPath('Programs')
)
$shell = New-Object -ComObject WScript.Shell
foreach ($dir in $places) {
  $file = Join-Path $dir 'Jev Voice.lnk'
  $link = $shell.CreateShortcut($file)
  $link.TargetPath = $electron
  $link.Arguments = "`"$repo`" --voice"
  $link.WorkingDirectory = $repo
  $link.IconLocation = "$electron,0"
  $link.Description = 'Jev launcher with voice control on'
  $link.Save()
  Write-Output "Made $file"
}
