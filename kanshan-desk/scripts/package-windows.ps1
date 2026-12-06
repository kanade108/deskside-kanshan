[CmdletBinding()]
param(
    [string]$RuntimeZip,
    [string]$OutputPath,
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$manifest = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if (Test-Path -LiteralPath (Join-Path $root '../kanshan-showcase/index.html')) {
    & node (Join-Path $PSScriptRoot 'check-release-ui.cjs')
    if ($LASTEXITCODE -ne 0) { throw 'Desktop and web release verification failed.' }
}
$version = $manifest.devDependencies.electron
$expectedHash = '20155c8b8aa5b1f575f3757bdf21490e0bac2f19a65a26ce9ba99bcf9f2c69bd'
if ($version -ne '45.5.0') { throw 'Update the pinned official Windows x64 archive checksum before building.' }
$runtimeName = "electron-v$version-win32-x64.zip"
if (!$RuntimeZip) {
    $cache = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'electron\Cache'
    $candidate = Get-ChildItem -LiteralPath $cache -File -Recurse -Filter $runtimeName -ErrorAction SilentlyContinue | Select-Object -First 1
    if (!$candidate) { throw "Pass -RuntimeZip with the official $runtimeName from https://github.com/electron/electron/releases/tag/v$version" }
    $RuntimeZip = $candidate.FullName
}
$RuntimeZip = (Resolve-Path -LiteralPath $RuntimeZip).ProviderPath
if ((Get-FileHash -LiteralPath $RuntimeZip -Algorithm SHA256).Hash -ne $expectedHash) { throw 'Electron archive checksum did not match.' }
$bundle = "KanshanDesk-$($manifest.version)-Windows-x64"
if (!$OutputPath) { $OutputPath = Join-Path $root "dist\$bundle.zip" }
$OutputPath = [IO.Path]::GetFullPath($OutputPath)
if ([IO.Path]::GetExtension($OutputPath) -ne '.zip') { throw 'OutputPath must name a .zip file.' }

# Only ship runtime modules reachable from the app/preload entry points.
$appFiles = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
$pending = [Collections.Generic.Queue[string]]::new()
foreach ($entry in 'main.cjs','preload.cjs','selection-preload.cjs','watch-preload.cjs') { $pending.Enqueue($entry) }
while ($pending.Count) {
    $name = $pending.Dequeue()
    if (!$appFiles.Add("src/$name")) { continue }
    $body = Get-Content -LiteralPath (Join-Path $root "src/$name") -Raw -Encoding UTF8
    foreach ($match in [regex]::Matches($body, 'require\(\s*[''"]\./([A-Za-z0-9_.-]+\.cjs)[''"]\s*\)')) {
        $dependency = $match.Groups[1].Value
        if ($dependency -ne 'smoke.cjs') { $pending.Enqueue($dependency) }
    }
}
foreach ($page in 'index','quick','pet','goal-poster','selection','watch') {
    [void]$appFiles.Add("ui/$page.html")
    $body = Get-Content -LiteralPath (Join-Path $root "ui/$page.html") -Raw -Encoding UTF8
    foreach ($match in [regex]::Matches($body, '(?:href|src)\s*=\s*[''"]([A-Za-z0-9_.-]+\.(?:css|js|png))[''"]')) {
        [void]$appFiles.Add("ui/$($match.Groups[1].Value)")
    }
}
foreach ($file in 'package.json','reference/view-3.jpg','ui/mountain.ico','src/foreground.ps1','src/watch-window.ps1') { [void]$appFiles.Add($file) }
$localFiles = [ordered]@{}
foreach ($file in ($appFiles | Sort-Object)) { $localFiles["resources/app/$file"] = Join-Path $root $file }
foreach ($file in $localFiles.Values) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing application file: $file" }
}

$runtimeFiles = @(
    'LICENSE','LICENSES.chromium.html','electron.exe','electron_wer.dll','version',
    'chrome_100_percent.pak','chrome_200_percent.pak','resources.pak','icudtl.dat',
    'snapshot_blob.bin','v8_context_snapshot.bin','ffmpeg.dll','d3dcompiler_47.dll',
    'dxcompiler.dll','vk_swiftshader.dll','vk_swiftshader_icd.json','vulkan-1.dll'
)
$source = [IO.Compression.ZipFile]::OpenRead($RuntimeZip)
try {
    foreach ($file in ($runtimeFiles + 'locales/en-US.pak' + 'locales/zh-CN.pak')) {
        if (!$source.GetEntry($file)) { throw "Missing official runtime component: $file" }
    }
    $official = [ordered]@{}
    foreach ($entry in $source.Entries) {
        $name = $entry.FullName
        if ($name -notin $runtimeFiles -and $name -notmatch '^locales/[a-zA-Z0-9-]+\.pak$') { continue }
        if ($name -eq 'electron.exe') { $name = 'KanshanDesk.exe' }
        if ($name -eq 'electron_wer.dll') { $name = 'KanshanDesk_wer.dll' }
        $official.Add($name, $entry)
    }
    Write-Output "Verified SHA256 $expectedHash for $runtimeName"
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'Windows .NET Framework 4 compiler is required to build the per-user launcher.' }
    $launcherSource = Join-Path $root 'release/Launcher.cs'
    $readme = Join-Path $root 'release/README.txt'
    $iconWriter = Join-Path $root 'release/WindowsExecutableIcon.cs'
    $launcherIcon = Join-Path $root 'ui/mountain.ico'
    foreach ($file in $launcherSource,$readme,$iconWriter,$launcherIcon) {
        if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing launcher input: $file" }
    }
    if ($manifest.version -notmatch '^\d+\.\d+\.\d+$') { throw 'A numeric three-part Windows release version is required.' }
    Write-Output "Release plan: $($appFiles.Count) application files, $($official.Count) official runtime files, 1 native launcher, 1 readme."
    if ($CheckOnly) { return }
    if ([IO.File]::Exists($OutputPath)) { throw "Output already exists. Select another -OutputPath: $OutputPath" }
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($OutputPath))
    $temporary = "$OutputPath.$([Guid]::NewGuid().ToString('N')).tmp"
    $build = [IO.Directory]::CreateDirectory((Join-Path ([IO.Path]::GetTempPath()) ("kanshan-build-" + [Guid]::NewGuid().ToString("N"))))
    $stream = $null
    try {
        $engine = Join-Path $build.FullName 'KanshanDesk.exe'
        [IO.Compression.ZipFileExtensions]::ExtractToFile($official['KanshanDesk.exe'], $engine)
        if (-not ('WindowsExecutableIcon' -as [type])) { Add-Type -Path $iconWriter }
        [WindowsExecutableIcon]::Write($engine, $launcherIcon)
        # Both the launcher's integrity inventory and the ZIP must use these exact branded bytes.
        $official['KanshanDesk.exe'] = $engine
        $inventory = [Collections.Generic.List[string]]::new()
        foreach ($collection in @($official, $localFiles)) {
            foreach ($name in $collection.Keys) {
                $value = $collection[$name]
                if ($value -is [IO.Compression.ZipArchiveEntry]) { $inputStream = $value.Open(); $length = $value.Length }
                else { $inputStream = [IO.File]::OpenRead($value); $length = $inputStream.Length }
                $sha = [Security.Cryptography.SHA256]::Create()
                try { $hash = [BitConverter]::ToString($sha.ComputeHash($inputStream)).Replace('-','') }
                finally { $sha.Dispose(); $inputStream.Dispose() }
                $inventory.Add("$hash" + [char]9 + "$length" + [char]9 + $name)
            }
        }
        $listFile = Join-Path $build.FullName 'inventory.txt'
        [IO.File]::WriteAllLines($listFile, $inventory.ToArray(), [Text.UTF8Encoding]::new($false))
        $assemblyInfo = Join-Path $build.FullName 'version.cs'
        [IO.File]::WriteAllText($assemblyInfo, ('[assembly:System.Reflection.AssemblyVersion("{0}.0")]' -f $manifest.version))
        $launcher = Join-Path $build.FullName 'launcher.exe'
        & $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /r:System.Windows.Forms.dll "/win32icon:$launcherIcon" "/resource:$listFile,runtime-files" "/out:$launcher" $assemblyInfo $launcherSource
        if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $launcher -PathType Leaf)) { throw 'Compiling the Windows launcher failed.' }
        $topLevel = [ordered]@{'README.txt'=$readme}
        $topLevel["$($manifest.productName).exe"] = $launcher
        $stream = [IO.File]::Open($temporary, [IO.FileMode]::CreateNew)
        # Windows PowerShell 5.1 only marks names as UTF-8 reliably with the
        # canonical encoding. A BOM-less instance can leave zip bit 11 unset.
        $output = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create, $true, [Text.Encoding]::UTF8)
        try {
            foreach ($collection in @($official, $localFiles, $topLevel)) {
                foreach ($name in $collection.Keys) {
                    $value = $collection[$name]
                    $archiveName = if ([object]::ReferenceEquals($collection,$topLevel)) { "$bundle/$name" } else { "$bundle/runtime/$name" }
                    $item = $output.CreateEntry($archiveName, [IO.Compression.CompressionLevel]::Optimal)
                    $destination = $item.Open()
                    try {
                        if ($value -is [IO.Compression.ZipArchiveEntry]) { $inputStream = $value.Open() }
                        else { $inputStream = [IO.File]::OpenRead($value) }
                        try { $inputStream.CopyTo($destination) } finally { $inputStream.Dispose() }
                    } finally { $destination.Dispose() }
                }
            }
        } finally { $output.Dispose() }
        # Emulate an unzipper that uses the standard CP437 fallback when bit
        # 11 is missing. The launcher and its runtime must round-trip before publish.
        $stream.Position = 0
        $check = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Read, $true, [Text.Encoding]::GetEncoding(437))
        try {
            foreach ($name in "$($manifest.productName).exe", 'README.txt','runtime/KanshanDesk.exe','runtime/KanshanDesk_wer.dll','runtime/resources/app/src/main.cjs') {
                if (!$check.GetEntry("$bundle/$name")) { throw "Unreadable ZIP entry name: $name" }
            }
        } finally { $check.Dispose() }
        $stream.Dispose()
        [IO.File]::Move($temporary, $OutputPath)
        Write-Output "Created $OutputPath"
    } finally {
        if ($stream) { $stream.Dispose() }
        if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
        foreach ($name in 'inventory.txt','version.cs','launcher.exe','KanshanDesk.exe') {
            $artifact = Join-Path $build.FullName $name
            if ([IO.File]::Exists($artifact)) { [IO.File]::Delete($artifact) }
        }
        $build.Delete()
    }
} finally { $source.Dispose() }
