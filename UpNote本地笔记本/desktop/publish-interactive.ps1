$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$current = (Get-Content -Raw -LiteralPath package.json | ConvertFrom-Json).version
Write-Host "当前客户端版本 $current"
$next = Read-Host "请输入更高的新版本号，例如 2.4.2"
if ([string]::IsNullOrWhiteSpace($next)) {throw '已取消发布'}
$notes = Read-Host "请输入更新说明。直接回车会使用 desktop/release-notes.txt"
& "$PSScriptRoot/publish.ps1" -Version $next.Trim() -Notes $notes
