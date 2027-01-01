param([switch]$Smoke, [switch]$Zip)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
New-Item -ItemType Directory -Path desktop/cache,runtime -Force | Out-Null
if (Test-Path -LiteralPath '../frontend/src/task-list.js') {
    Copy-Item -LiteralPath '../frontend/src/task-list.js' -Destination src/task-list.js -Force
}
$version=(Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json).version
if($version -notmatch '^\d+[.]\d+[.]\d+$'){throw '需要三段版本号'}
@"
[assembly:System.Reflection.AssemblyVersion("$version.0")]
[assembly:System.Reflection.AssemblyFileVersion("$version.0")]
"@ | Set-Content -LiteralPath desktop/cache/version.cs -Encoding utf8
$manifest=(Get-Content -LiteralPath desktop/app.manifest -Raw) -replace 'assemblyIdentity version="[^"]+"', "assemblyIdentity version=`"$version.0`""
Set-Content -LiteralPath desktop/cache/app.manifest -Value $manifest -Encoding utf8
$pin='/resource:../frontend/server/alexnote-key.json,alexnote-key.json'
function Copy-DesktopLibraries([string[]]$Paths) {
    foreach ($source in $Paths) {
        $target=Split-Path -Leaf $source
        if(!(Test-Path -LiteralPath $target) -or (Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $target).Hash) {
            Copy-Item -LiteralPath $source -Destination $target -Force
        }
    }
}
function Get-VerifiedDependency($Path, $Uri, $Digest) {
    if (!(Test-Path -LiteralPath $Path)) { Invoke-WebRequest -UseBasicParsing -Uri $Uri -OutFile $Path }
    if ((Get-FileHash -LiteralPath $Path).Hash -ne $Digest) { throw "Checksum mismatch for $Path" }
}
Get-VerifiedDependency 'desktop/cache/webview.zip' 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4402.50/microsoft.web.webview2.1.0.4402.50.nupkg' 'CE932A5FC2E49A050839434EEC3D31F8FF0B7CB8E2FFCC79CB541B256F4B1F2B'
Get-VerifiedDependency 'desktop/cache/node-license.txt' 'https://raw.githubusercontent.com/nodejs/node/v24.24.0/LICENSE' '0D3371E921EA91519C5FB046F169EB2FB3AC3A9CEE53D06A7E87604425DC491B'
function Get-Library($Name, $Version, $Hash) {
    $target = "desktop/cache/$Name"
    Get-VerifiedDependency "$target.zip" "https://api.nuget.org/v3-flatcontainer/$Name/$Version/$Name.$Version.nupkg" $Hash
    if (!(Test-Path $target)) { Expand-Archive "$target.zip" $target }
}
Get-Library 'avalonedit' '6.3.1.120' '8AC3E5AA2BB6178D92CBE72C7900A683FAB0AEE66A8EAFA481611C444DBEE3E3'
Get-Library 'exceldatareader' '3.9.0' 'A59DF6B86A01CF67E45A6680F288A6CCC91B5A473232F76F00CB5104DAA1543B'
Get-Library 'bblanchon.pdfium.win32' '162.0.8244' 'F9EA01BD4BC963993CDE2A69C9FE745EB5A86EF767A6FDCF5E34099DEFC234D0'
Copy-DesktopLibraries @('desktop/cache/avalonedit/lib/net462/ICSharpCode.AvalonEdit.dll','desktop/cache/exceldatareader/lib/net462/ExcelDataReader.dll','desktop/cache/bblanchon.pdfium.win32/runtimes/win-x64/native/pdfium.dll')
Copy-Item desktop/licenses/* -Destination runtime -Force
$wv = 'desktop/cache/webview'
if (!(Test-Path "$wv/lib/net462")) { Expand-Archive desktop/cache/webview.zip $wv -Force }
Copy-DesktopLibraries @("$wv/lib/net462/Microsoft.Web.WebView2.Core.dll","$wv/lib/net462/Microsoft.Web.WebView2.Wpf.dll","$wv/runtimes/win-x64/native/WebView2Loader.dll")
Copy-Item "$wv/LICENSE.txt","$wv/NOTICE.txt","desktop/cache/node-license.txt" -Destination runtime -Force
$nodeSource = 'node_modules/node-win-x64/bin/node.exe'
if (!(Test-Path 'runtime/node.exe') -or (Get-FileHash $nodeSource).Hash -ne (Get-FileHash 'runtime/node.exe').Hash) {
    Copy-Item $nodeSource -Destination runtime -Force
}
$newest = (Get-Item desktop/assets.mjs,public/lake.svg,public/mark.svg | Sort-Object LastWriteTime -Descending | Select-Object -First 1)
if (!(Test-Path 'desktop/cache/mark.ico') -or !(Test-Path 'runtime/glyphs/mark.png') -or $newest.LastWriteTime -gt (Get-Item 'runtime/glyphs/mark.png').LastWriteTime) {
    & ./runtime/node.exe desktop/assets.mjs
    if ($LASTEXITCODE) { throw 'Asset build failed' }
}
$exe = if ($Smoke) { 'AlexNote.Test.exe' } else { 'AlexNote.exe' }
$define = if ($Smoke) { 'SMOKE' } else { 'RELEASE' }
$wpf = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\WPF"
$refs = @("/r:$wpf\WindowsBase.dll","/r:$wpf\PresentationCore.dll","/r:$wpf\PresentationFramework.dll","/r:$wpf\WindowsFormsIntegration.dll","/r:System.Xaml.dll","/r:System.Web.Extensions.dll","/r:System.Net.Http.dll","/r:ICSharpCode.AvalonEdit.dll","/r:ExcelDataReader.dll","/r:System.IO.Compression.dll","/r:System.IO.Compression.FileSystem.dll","/r:System.Xml.Linq.dll")
$csc="$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
& $csc /nologo /utf8output /codepage:65001 /platform:x64 /target:winexe /optimize+ /out:runtime\AlexNote.Update.exe /win32icon:desktop\cache\mark.ico $pin /r:System.Web.Extensions.dll /r:System.IO.Compression.dll /r:System.Windows.Forms.dll desktop\ReleaseFeed.cs desktop\cache\version.cs desktop\updater\Apply.cs
if ($LASTEXITCODE) { throw 'Updater compile failed' }
& $csc /nologo /utf8output /codepage:65001 /platform:x64 /target:winexe /optimize+ "/define:$define" "/out:desktop/cache/$exe" /win32icon:desktop\cache\mark.ico /win32manifest:desktop\cache\app.manifest $pin /reference:Microsoft.Web.WebView2.Core.dll /reference:Microsoft.Web.WebView2.Wpf.dll @refs .\desktop\cache\version.cs .\desktop\*.cs
if ($LASTEXITCODE) { throw 'Compile failed' }
$output=Join-Path (Get-Location).Path $exe
$newExe=(Resolve-Path -LiteralPath "desktop/cache/$exe").Path
if(Test-Path -LiteralPath $output){
    $previous=Join-Path $PSScriptRoot ("cache/previous-"+[guid]::NewGuid().ToString('N')+".exe")
    [IO.File]::Move($output,$previous)
    try {[IO.File]::Move($newExe,$output)}catch{[IO.File]::Move($previous,$output);throw}
    if(-not (Get-Process -Name 'AlexNote' -ErrorAction SilentlyContinue)) {Remove-Item -LiteralPath $previous -Force}
}else{[IO.File]::Move($newExe,$output)}
if ($Zip -and !$Smoke) {
    New-Item -ItemType Directory -Force -Path '发行包' | Out-Null
    New-Item -ItemType Directory -Path desktop/cache/production -Force | Out-Null
    Copy-Item package.json,package-lock.json -Destination desktop/cache/production -Force
    npm.cmd ci --prefix desktop/cache/production --prefer-offline --omit=dev --no-fund --no-audit
    if ($LASTEXITCODE) { throw 'Failed to prepare production dependencies' }
    Compress-Archive -Path AlexNote.exe,Microsoft.Web.WebView2.Core.dll,Microsoft.Web.WebView2.Wpf.dll,WebView2Loader.dll,ICSharpCode.AvalonEdit.dll,ExcelDataReader.dll,pdfium.dll,runtime,src,public,vendor,package.json,使用说明.md,desktop/cache/production/node_modules -DestinationPath '发行包/AlexNote-Windows-x64.zip' -Force
}
