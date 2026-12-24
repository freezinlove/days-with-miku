$ErrorActionPreference = 'Stop'
if ($env:USERNAME -ne 'WDAGUtilityAccount') {
  throw 'Only run on a clean local Windows Sandbox.'
}
$installer = @(Get-ChildItem -LiteralPath release -Filter 'Days-with-Miku-Setup-*-x64.exe')
if ($installer.Count -ne 1) { throw 'Expected a single Windows installer.' }
$parent = Join-Path $env:TEMP ('Days with Miku QA ' + [Guid]::NewGuid().ToString('N'))
$target = Join-Path $parent 'Days with Miku'
$profile = Join-Path $env:LOCALAPPDATA 'Days with Miku'
if (Test-Path -LiteralPath $profile) { throw 'Expected a clean profile.' }
$cache = Join-Path $env:LOCALAPPDATA 'days-with-miku-updater'
if (Test-Path -LiteralPath $cache) { throw 'Expected a clean updater cache.' }
function Install($selected = $target) {
  $process = Start-Process -FilePath $installer[0].FullName -ArgumentList '/S',('/D=' + $selected) -WindowStyle Hidden -PassThru -Wait
  if ($process.ExitCode -ne 0 -or !(Test-Path -LiteralPath (Join-Path $target 'Days with Miku.exe'))) {
    throw "Installation failed: $($process.ExitCode)"
  }
  if ((Test-Path -LiteralPath (Join-Path $parent 'Days with Miku.exe')) -or
      (Test-Path -LiteralPath (Join-Path $target 'Days with Miku'))) { throw 'Incorrect install directory.' }
}
function Uninstall {
  $file = Get-ChildItem -LiteralPath $target -Filter 'Uninstall*.exe' | Select-Object -First 1
  $process = Start-Process -FilePath $file.FullName -ArgumentList '/S' -WindowStyle Hidden -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw "Uninstall failed: $($process.ExitCode)" }
  for ($attempt = 0; $attempt -lt 60 -and (Test-Path -LiteralPath (Join-Path $target 'Days with Miku.exe')); $attempt++) {
    Start-Sleep -Milliseconds 500
  }
  if (Test-Path -LiteralPath (Join-Path $target 'Days with Miku.exe')) { throw 'App still present.' }
  if (Test-Path -LiteralPath $cache) { throw 'Uninstall left updater files behind.' }
}
Install $parent
if (!(Test-Path -LiteralPath (Join-Path $cache 'installer.exe'))) { throw 'Missing differential update base.' }
$data = New-Item -ItemType Directory -Path (Join-Path $profile 'Data')
$marker = Join-Path $data.FullName 'preserve.txt'
Set-Content -LiteralPath $marker -Value 'keep'
if ((Get-Command node -ErrorAction SilentlyContinue) -and (Test-Path -LiteralPath 'scripts/check-windows-package.mjs')) {
  node scripts/check-windows-package.mjs $target
  if ($LASTEXITCODE -ne 0) { throw 'Installed runtime smoke check failed.' }
}
# Replacing an installation invokes the old uninstaller with --updated.
$pending = New-Item -ItemType Directory -Path (Join-Path $cache 'pending') -Force
$download = Join-Path $pending.FullName $installer[0].Name
Set-Content -LiteralPath $download -Value 'pending'
Set-Content -LiteralPath (Join-Path $pending.FullName 'update-info.json') -Value '{}'
Set-Content -LiteralPath (Join-Path $cache 'current.blockmap') -Value 'map'
Install
if ((Get-Content -LiteralPath $download) -ne 'pending') { throw 'Replacement removed the pending update.' }
Uninstall
if ((Get-Content -LiteralPath $marker) -ne 'keep') { throw 'Private data was removed.' }
Install
if ((Get-Content -LiteralPath $marker) -ne 'keep') { throw 'Private data was replaced.' }
Uninstall
Write-Output 'Install, reinstall and uninstall checks passed.'
