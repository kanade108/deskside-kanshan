param(
    [string]$CacheRoot = (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'KanshanDesk\runtime'),
    [switch]$PrepareOnly
)
$ErrorActionPreference = 'Stop'
# A launcher opened from PowerShell 7 can pass its module search path to Windows PowerShell.
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Utility\Microsoft.PowerShell.Utility.psd1')
$project = (Get-Location).Path
$runtime = Join-Path $project 'node_modules\electron\dist'
if (!(Test-Path -LiteralPath (Join-Path $runtime 'electron.exe'))) {
    $runtime = Join-Path $project '..\liu-kanshan-desktop\node_modules\electron\dist'
}
$version = (Get-Content -LiteralPath (Join-Path $runtime 'version') -Raw).Trim()
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid Electron runtime version.' }

# Windows can use the running EXE itself for grouped taskbar entries, even
# when the BrowserWindow and relaunch shortcut specify a separate icon.
$icon = Join-Path $project 'ui\mountain.ico'
$writer = Join-Path $project 'release\WindowsExecutableIcon.cs'
$sourceExe = Join-Path $runtime 'electron.exe'
$keys = foreach ($file in $sourceExe,$icon,$writer) {
    (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.Substring(0,16)
}
$cacheRoot = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($CacheRoot)).FullName
$family = "deskside-$version-" + ($keys -join '-')
$suffix = 0
while ($true) {
    $name = if ($suffix -eq 0) { $family } else { "$family-repair-$suffix" }
    $cache = [IO.Path]::GetFullPath((Join-Path $cacheRoot $name))
    $cachedExecutable = Join-Path $cache 'KanshanDesk.exe'
    if (![IO.Directory]::Exists($cache)) { break }
    $marker = Join-Path $cache 'executable.sha256'
    if ([IO.File]::Exists($marker) -and [IO.File]::Exists($cachedExecutable) -and
        [IO.File]::Exists((Join-Path $cache 'resources\default_app.asar')) -and
        [IO.File]::ReadAllText($marker) -eq (Get-FileHash -LiteralPath $cachedExecutable -Algorithm SHA256).Hash) { break }
    $suffix++
}
if (![IO.Directory]::Exists($cache)) {
    $stage = [IO.Path]::GetFullPath((Join-Path $cacheRoot ('.prepare-' + [Guid]::NewGuid().ToString('N'))))
    if ([IO.Path]::GetDirectoryName($stage) -ne $cacheRoot -or [IO.Path]::GetDirectoryName($cache) -ne $cacheRoot) {
        throw 'Runtime path must be a child of the cache directory.'
    }
    [void][IO.Directory]::CreateDirectory($stage)
    try {
        Get-ChildItem -LiteralPath $runtime | Copy-Item -Destination $stage -Recurse -Force
        Rename-Item -LiteralPath (Join-Path $stage 'electron.exe') -NewName 'KanshanDesk.exe'
        Rename-Item -LiteralPath (Join-Path $stage 'electron_wer.dll') -NewName 'KanshanDesk_wer.dll'
        $stagedExe = Join-Path $stage 'KanshanDesk.exe'
        if (-not ('WindowsExecutableIcon' -as [type])) { Add-Type -Path $writer }
        [WindowsExecutableIcon]::Write($stagedExe, $icon)
        [IO.File]::WriteAllText((Join-Path $stage 'executable.sha256'), (Get-FileHash -LiteralPath $stagedExe -Algorithm SHA256).Hash)
        try { [IO.Directory]::Move($stage, $cache) }
        catch [IO.IOException] {
            # A parallel first launch may have published the same complete directory.
            if (![IO.File]::Exists((Join-Path $cache 'executable.sha256'))) { throw }
        }
    } finally {
        if ([IO.Directory]::Exists($stage)) { Remove-Item -LiteralPath $stage -Recurse -Force }
    }
}
if ($PrepareOnly) { Write-Output $cachedExecutable; return }

$process = Start-Process -FilePath $cachedExecutable -ArgumentList ('"{0}"' -f $project) -WorkingDirectory $cache -PassThru
if ($process.WaitForExit(2000) -and $process.ExitCode -ne 0) {
    throw "Electron exited early: $($process.ExitCode)"
}
