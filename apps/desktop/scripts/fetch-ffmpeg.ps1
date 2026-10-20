# 下载并校验 FFmpeg 静态版（gyan.dev essentials），解压 ffmpeg.exe / ffprobe.exe 到 resources/bin
# 用法：pwsh apps/desktop/scripts/fetch-ffmpeg.ps1 [-Version 9.0.2] [-Sha256 <hash>]
# 升级版本时：同时修改 Version 与 Sha256（见 https://github.com/GyanD/codexffmpeg/releases 资产 digest，
# 或 https://www.gyan.dev/ffmpeg/builds/ 上的 .sha256 文件）
param(
  [string]$Version = '9.0.2',
  [string]$Sha256 = '60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba'
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$binDir = Join-Path $PSScriptRoot '..\resources\bin'
New-Item -ItemType Directory -Force -Path $binDir | Out-Null
if ((Test-Path (Join-Path $binDir 'ffmpeg.exe')) -and (Test-Path (Join-Path $binDir 'ffprobe.exe'))) {
  Write-Host "ffmpeg 已存在，跳过下载"
  & (Join-Path $binDir 'ffmpeg.exe') -hide_banner -version | Select-Object -First 1
  exit 0
}

$name = "ffmpeg-$Version-essentials_build"
$url = "https://github.com/GyanD/codexffmpeg/releases/download/$Version/$name.zip"
$tmp = Join-Path ([System.IO.Path]::GetTempPath()) "ffmpeg-$([guid]::NewGuid())"
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
$zip = Join-Path $tmp "$name.zip"

Write-Host "下载 $url"
for ($i = 1; $i -le 3; $i++) {
  try { Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing; break }
  catch { if ($i -eq 3) { throw }; Write-Warning "下载失败，重试 $i/3：$_"; Start-Sleep -Seconds 5 }
}

$actual = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLower()
if ($actual -ne $Sha256.ToLower()) { throw "SHA256 校验失败：期望 $Sha256，实际 $actual" }
Write-Host "SHA256 校验通过：$actual"

Expand-Archive -Path $zip -DestinationPath $tmp -Force
$src = Join-Path $tmp "$name\bin"
foreach ($exe in 'ffmpeg.exe', 'ffprobe.exe') { Copy-Item (Join-Path $src $exe) $binDir -Force }
# GPL 许可要求随附许可证
Copy-Item (Join-Path $tmp "$name\LICENSE") (Join-Path $binDir 'FFMPEG-LICENSE.txt') -Force -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force $tmp

& (Join-Path $binDir 'ffmpeg.exe') -hide_banner -version | Select-Object -First 1
Get-ChildItem $binDir | Format-Table Name, Length
