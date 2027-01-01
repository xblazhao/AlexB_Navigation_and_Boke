# Run on the Windows release machine. Only the public parameters and signed
# artifacts go into the blog tree. Private material is protected by user DPAPI.
param([string]$Version, [string]$Notes, [switch]$InitKey)
$ErrorActionPreference='Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$web = (Resolve-Path -LiteralPath ../frontend).Path
$pin = Join-Path $web 'server/alexnote-key.json'
$signDir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'AlexNote/Publishing'
$keyFile = Join-Path $signDir 'release-v1.dpapi'
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
$hashAlg = [Security.Cryptography.HashAlgorithmName]::SHA256
$padding = [Security.Cryptography.RSASignaturePadding]::Pkcs1
function Get-PublicParameters($Rsa) {
    $info = $Rsa.ExportParameters($false)
    return [ordered]@{modulus=[Convert]::ToBase64String($info.Modulus); exponent=[Convert]::ToBase64String($info.Exponent)}
}
if ($InitKey) {
    if ((Test-Path -LiteralPath $pin) -or (Test-Path -LiteralPath $keyFile)) {throw '已存在发布密钥或公钥，禁止直接覆盖。'}
    [IO.Directory]::CreateDirectory($signDir) | Out-Null
    $rsa=[Security.Cryptography.RSA]::Create(3072)
    $privateBytes=$rsa.ExportPkcs8PrivateKey()
    try {
        $protected=[Security.Cryptography.ProtectedData]::Protect($privateBytes,$null,$scope)
        [IO.File]::WriteAllBytes($keyFile,$protected)
        Get-PublicParameters $rsa | ConvertTo-Json | Set-Content -LiteralPath $pin -Encoding utf8
    } finally {
        [Array]::Clear($privateBytes,0,$privateBytes.Length)
        $rsa.Dispose()
    }
    Write-Output '发布密钥已由 Windows 当前用户保护。请妥善备份发布用户配置。'
    exit 0
}
if (!(Test-Path -LiteralPath $keyFile) -or !(Test-Path -LiteralPath $pin)) {
    throw '缺少与客户端公钥匹配的发布密钥，请在原发布电脑的 Windows 用户下运行。'
}
$feed = Join-Path $web 'public/static/alexnote/windows-x64'
$manifest = Join-Path $feed 'latest.json'
if (!$Version) {$Version = (Get-Content package.json -Raw | ConvertFrom-Json).version}
if ($Version -notmatch '^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$' -or
    ($Version.Split('.') | Where-Object {[int]$_ -gt 65534})) {throw '请使用三段数字版本号，例如 2.4.1'}
if (!$Notes) {$Notes = Get-Content -LiteralPath desktop/release-notes.txt -Raw -Encoding utf8}
$Notes=$Notes.Trim()
if (!$Notes -or $Notes.Length -gt 1000) {throw '请提供 1 到 1000 字的更新说明。'}
$previous=$null
if (Test-Path -LiteralPath $manifest) {
    $old = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
    $previous = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($old.payload)) | ConvertFrom-Json
    if ([version]$Version -le [version]$previous.version) {throw "请指定高于 $($previous.version) 的新版本号。"}
}
$current = (Get-Content package.json -Raw | ConvertFrom-Json).version
if ([version]$Version -lt [version]$current) {throw '发布版本不能低于源码版本。'}
$rsa=[Security.Cryptography.RSA]::Create()
$privateBytes=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($keyFile),$null,$scope)
try {
    $consumed=0
    $rsa.ImportPkcs8PrivateKey($privateBytes,[ref]$consumed)
    $expected=Get-Content -LiteralPath $pin -Raw | ConvertFrom-Json
    $actual=Get-PublicParameters $rsa
    if ($expected.modulus -cne $actual.modulus -or $expected.exponent -cne $actual.exponent) {throw '发布密钥与客户端信任的公钥不匹配。'}
    if ($Version -ne $current) {
        npm.cmd version $Version --no-git-tag-version --ignore-scripts
        if ($LASTEXITCODE) {throw '更新源码版本失败'}
    }
    & "$PSScriptRoot/build.ps1" -Zip
    if ($LASTEXITCODE) {throw '客户端打包失败'}
    $archive=Get-Item -LiteralPath '发行包/AlexNote-Windows-x64.zip'
    $hash=(Get-FileHash -LiteralPath $archive.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    $fileName="AlexNote-$Version-$hash.zip"
    $signed=[ordered]@{
        product='AlexNote'; platform='windows-x64'; schema=1; version=$Version;
        publishedAt=[DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ'); notes=$Notes;
        size=$archive.Length; sha256=$hash
    }
    $payload=[Text.Encoding]::UTF8.GetBytes(($signed|ConvertTo-Json -Compress))
    $signature=$rsa.SignData($payload,$hashAlg,$padding)
    $envelope=[ordered]@{payload=[Convert]::ToBase64String($payload);signature=[Convert]::ToBase64String($signature)}
    $stage=Join-Path $PSScriptRoot ('cache/publish-'+[guid]::NewGuid().ToString('N'))
    [IO.Directory]::CreateDirectory($stage) | Out-Null
    Copy-Item -LiteralPath $archive.FullName -Destination (Join-Path $stage $fileName)
    $envelope | ConvertTo-Json -Compress | Set-Content -LiteralPath (Join-Path $stage 'latest.json') -Encoding utf8
    & ./runtime/node.exe ../frontend/server/check-alexnote.js $stage
    if ($LASTEXITCODE) {throw '发布文件校验失败'}
    [IO.Directory]::CreateDirectory($feed) | Out-Null
    # Commit the manifest last, after the archive is fully present.
    [IO.File]::Move((Join-Path $stage $fileName),(Join-Path $feed $fileName),$true)
    [IO.File]::Move((Join-Path $stage 'latest.json'),$manifest,$true)
    [IO.Directory]::Delete($stage)
    if ($previous -and $previous.version -match '^\d+\.\d+\.\d+$' -and $previous.sha256 -cmatch '^[a-f0-9]{64}$') {
        $oldZip=Join-Path $feed ("AlexNote-"+$previous.version+"-"+$previous.sha256+".zip")
        if(Test-Path -LiteralPath $oldZip){Remove-Item -LiteralPath $oldZip}
    }
    Write-Output "AlexNote $Version 已签名并放入博客发布目录。下次构建和部署博客时生效。"
} finally {
    [Array]::Clear($privateBytes,0,$privateBytes.Length)
    $rsa.Dispose()
}
