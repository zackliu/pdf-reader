#requires -Version 7.2
<#
.SYNOPSIS
Builds a Windows release of Lumen: an installer (Setup.exe) and a portable zip, optionally published to GitHub.
.DESCRIPTION
The version is the "version" in package.json; bump it with `npm version <x.y.z> --no-git-tag-version` first.
Steps, each skippable for re-runs:
  1. Build    npm run typecheck, npm test, npm run build, then electron-builder packs
              dist\win-unpacked (Lumen.exe with the app in resources\app.asar).        -SkipBuild reuses dist\win-unpacked
  2. Stage    Copies dist\win-unpacked plus README.txt to dist\release\<ver>\Lumen-<ver>.
  3. Package  Portable zip, then an Inno Setup installer (Tools\Installer\Lumen.iss).
              -ZipOnly skips the installer.
  4. Publish  -Publish creates the GitHub release v<ver> on the current commit and uploads both files.
              The commit must be clean and pushed to origin/main. The token comes from GITHUB_TOKEN
              or from the git credential already used to push to GitHub.
Installer: per-user by default (no admin prompt), Start-menu entry, optional desktop shortcut,
"Open with" entries for the book formats, uninstaller; the library in %APPDATA%\Lumen is kept
across upgrades and uninstall.
.EXAMPLE
.\Tools\Release.ps1
.\Tools\Release.ps1 -SkipBuild -ZipOnly
.\Tools\Release.ps1 -InstallInnoSetup -Publish
#>
[CmdletBinding()]
param(
    [switch]$SkipBuild,
    [switch]$ZipOnly,
    # Installs Inno Setup 6 for the current user with winget when ISCC.exe is missing.
    [switch]$InstallInnoSetup,
    [switch]$Publish
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$unpacked = Join-Path $root 'dist\win-unpacked'
$exeName = 'Lumen.exe'

function Write-Step([string]$text) { Write-Host "== $text" -ForegroundColor Cyan }

function Invoke-Native([string]$file, [string[]]$arguments) {
    & $file @arguments
    if ($LASTEXITCODE -ne 0) { throw "$file $($arguments -join ' ') failed (exit $LASTEXITCODE)." }
}

function Find-Iscc {
    $command = Get-Command ISCC.exe -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    foreach ($base in ${env:ProgramFiles(x86)}, $env:ProgramFiles, (Join-Path $env:LOCALAPPDATA 'Programs')) {
        if (-not $base) { continue }
        $candidate = Join-Path $base 'Inno Setup 6\ISCC.exe'
        if (Test-Path -LiteralPath $candidate -PathType Leaf) { return $candidate }
    }
    $null
}

function Get-GitHubToken {
    if ($env:GITHUB_TOKEN) { return $env:GITHUB_TOKEN }
    $credential = "protocol=https`nhost=github.com`n`n" | git credential fill
    $password = $credential | Where-Object { $_ -like 'password=*' } | Select-Object -First 1
    if (-not $password) { throw 'No GitHub credential found. Set GITHUB_TOKEN or sign in to GitHub with git.' }
    $password.Substring('password='.Length)
}

function Get-GitHubRepository {
    $url = git -C $root remote get-url origin
    if ($url -notmatch 'github\.com[/:]([^/]+/[^/]+?)(\.git)?$') { throw "origin is not a GitHub repository: $url" }
    $Matches[1]
}

Push-Location $root
try {
    $Version = (Get-Content -Raw -LiteralPath (Join-Path $root 'package.json') | ConvertFrom-Json).version
    $tag = "v$Version"
    $releaseDir = Join-Path $root "dist\release\$Version"
    $stage = Join-Path $releaseDir "Lumen-$Version"
    $logDir = Join-Path $root 'dist\logs'
    New-Item -ItemType Directory -Force -Path $releaseDir, $logDir | Out-Null
    Write-Host "Lumen release $Version -> $releaseDir"

    if ($Publish) {
        if ($ZipOnly) { throw '-Publish uploads the installer too; run it without -ZipOnly.' }
        if (git status --porcelain) { throw '-Publish needs a clean working tree so the release matches its commit.' }
        Invoke-Native git @('fetch', '--quiet', 'origin', 'main')
        $commit = git rev-parse HEAD
        git merge-base --is-ancestor $commit origin/main
        if ($LASTEXITCODE -ne 0) { throw "Push $commit to origin/main before publishing." }
        $repository = Get-GitHubRepository
        $headers = @{ Authorization = "Bearer $(Get-GitHubToken)"; Accept = 'application/vnd.github+json'; 'X-GitHub-Api-Version' = '2022-11-28' }
        $existing = Invoke-RestMethod -Uri "https://api.github.com/repos/$repository/releases/tags/$tag" -Headers $headers -SkipHttpErrorCheck -StatusCodeVariable status
        if ($status -eq 200) { throw "Release $tag already exists ($($existing.html_url)). Bump the version in package.json." }
    }

    $iscc = $null
    if (-not $ZipOnly) {
        $iscc = Find-Iscc
        if (-not $iscc -and $InstallInnoSetup) {
            Write-Step 'Installing Inno Setup 6 (winget, current user)'
            winget install --id JRSoftware.InnoSetup --exact --scope user --silent --accept-package-agreements --accept-source-agreements
            if ($LASTEXITCODE -ne 0) { throw "winget could not install Inno Setup (exit $LASTEXITCODE)." }
            $iscc = Find-Iscc
        }
        if (-not $iscc) {
            throw 'Inno Setup 6 (ISCC.exe) was not found. Re-run with -InstallInnoSetup, install it from https://jrsoftware.org/isdl.php, or use -ZipOnly.'
        }
    }

    if ($SkipBuild) {
        Write-Step 'Build skipped (-SkipBuild); packaging the existing dist\win-unpacked'
    }
    else {
        Write-Step 'Checking and building'
        Invoke-Native npm @('run', 'typecheck')
        Invoke-Native npm @('test')
        Invoke-Native npm @('run', 'build')
        if (Test-Path -LiteralPath $unpacked) { Remove-Item -LiteralPath $unpacked -Recurse -Force }
        Invoke-Native npx @('--no-install', 'electron-builder', '--win', '--x64', '--publish', 'never')
    }
    foreach ($required in $exeName, 'resources\app.asar') {
        if (-not (Test-Path -LiteralPath (Join-Path $unpacked $required))) { throw "Missing app file: dist\win-unpacked\$required" }
    }

    Write-Step 'Staging'
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
    Copy-Item -LiteralPath $unpacked -Destination $stage -Recurse
    $notes = @"
Lumen $Version
A PDF and e-book reader with notes and a built-in MCP server.

Requirements
  Windows 10 / 11, 64-bit. Everything Lumen needs is included.

Starting Lumen
  Installer: from the Start menu or the desktop shortcut.
  Portable zip: unzip anywhere and run $exeName.

Opening books
  PDF, EPUB, MOBI, AZW3, AZW, FB2, FBZ and CBZ. Drop files on the library, or
  right-click a book in File Explorer and choose Open with > Lumen (installer).

Your library
  Books, reading positions, notes and covers are kept in %APPDATA%\Lumen\library,
  or in the folder you choose on the library screen (for example on OneDrive).
  Upgrading or uninstalling Lumen keeps the library.

MCP server
  While Lumen is running, AI assistants can read your books and notes at
  http://127.0.0.1:47615/mcp
"@
    [IO.File]::WriteAllText((Join-Path $stage 'README.txt'), $notes, [Text.UTF8Encoding]::new($true))
    $stageBytes = (Get-ChildItem -LiteralPath $stage -Recurse -File | Measure-Object Length -Sum).Sum
    Write-Host ("Staged {0:N0} MB" -f ($stageBytes / 1MB))

    Write-Step 'Portable zip'
    $zip = Join-Path $releaseDir "Lumen-$Version-win-x64.zip"
    if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [IO.Compression.CompressionLevel]::Optimal, $true)
    $archive = [IO.Compression.ZipFile]::OpenRead($zip)
    try {
        if ($null -eq $archive.GetEntry("Lumen-$Version/$exeName")) { throw "Zip is missing $exeName" }
    }
    finally { $archive.Dispose() }

    $outputs = @($zip)
    if (-not $ZipOnly) {
        Write-Step 'Installer (Inno Setup)'
        $setupName = "Lumen-$Version-Setup"
        $setup = Join-Path $releaseDir "$setupName.exe"
        if (Test-Path -LiteralPath $setup) { Remove-Item -LiteralPath $setup }
        $isccLog = Join-Path $logDir "iscc-$Version.log"
        & $iscc "/DAppVersion=$Version" "/DStageDir=$stage" "/DOutputDir=$releaseDir" "/DOutputName=$setupName" `
            (Join-Path $PSScriptRoot 'Installer\Lumen.iss') *> $isccLog
        if ($LASTEXITCODE -ne 0) {
            Get-Content -LiteralPath $isccLog -Tail 30
            throw "Inno Setup failed (exit $LASTEXITCODE). Log: $isccLog"
        }
        if (-not (Test-Path -LiteralPath $setup)) { throw "Inno Setup reported success but $setup is missing." }
        $outputs = @($setup) + $outputs
    }

    if ($Publish) {
        Write-Step "Publishing GitHub release $tag"
        $body = @{
            tag_name = $tag
            target_commitish = $commit
            name = "Lumen $Version"
            body = "**Lumen-$Version-Setup.exe** installs Lumen for the current user. **Lumen-$Version-win-x64.zip** is the portable version: unzip and run $exeName. Windows 10 / 11, 64-bit."
            generate_release_notes = $true
        } | ConvertTo-Json
        $release = Invoke-RestMethod -Method Post -Uri "https://api.github.com/repos/$repository/releases" -Headers $headers -Body $body -ContentType 'application/json'
        foreach ($file in $outputs) {
            $name = Split-Path $file -Leaf
            Write-Host "Uploading $name"
            Invoke-RestMethod -Method Post -Uri "https://uploads.github.com/repos/$repository/releases/$($release.id)/assets?name=$([uri]::EscapeDataString($name))" `
                -Headers $headers -InFile $file -ContentType 'application/octet-stream' | Out-Null
        }
        Write-Host "Published $($release.html_url)"
    }

    Write-Step 'Release ready'
    foreach ($file in $outputs) {
        [pscustomobject]@{ Version = $Version; File = $file; MB = [math]::Round((Get-Item -LiteralPath $file).Length / 1MB, 1); Result = 'CREATED' } | Out-Host
    }
}
finally { Pop-Location }
