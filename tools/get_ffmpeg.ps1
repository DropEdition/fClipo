# Downloads the official FFmpeg "release essentials" build (gyan.dev) into ..\bin
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$bin = Join-Path $root 'bin'
New-Item -ItemType Directory -Force -Path $bin | Out-Null
$zip = Join-Path $env:TEMP 'ffmpeg_fclipo.zip'
$dir = Join-Path $env:TEMP 'ffmpeg_fclipo'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Write-Host '   downloading ffmpeg-release-essentials.zip ...'
Invoke-WebRequest -Uri 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' -OutFile $zip -UseBasicParsing
if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }
Expand-Archive -Path $zip -DestinationPath $dir
Get-ChildItem $dir -Recurse -Include 'ffmpeg.exe', 'ffprobe.exe' | Copy-Item -Destination $bin -Force
Remove-Item $zip -Force
Write-Host '   ffmpeg ready'
