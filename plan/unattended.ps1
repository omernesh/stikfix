# Only for Windows Sandbox: installs and removes stikfix several times.
$dir = $PSScriptRoot
$app = "$env:ProgramFiles\Stikfix"
$edge = 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\ExtensionInstallForcelist'
$oldId = 'ccdfmbhdcafhmnnnfjpbhgebfkfgjgca'
$script:failed = 0
function Check($what, $ok) {
  if (-not $ok) { $script:failed++ }
  Write-Host "$(if ($ok) { 'ok  ' } else { 'FAIL' }) $what"
}
function Install($version) {
  Write-Host "`n== Install $version"
  $p = Start-Process "$dir\stikfix-setup-$version.exe" '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART' -PassThru
  if (-not $p.WaitForExit(240000)) { throw "the $version installer did not finish" }
  Check "the installer ends without an error ($($p.ExitCode))" ($p.ExitCode -eq 0)
  $running = $null
  foreach ($try in 1..30) {
    try { $running = (Invoke-RestMethod http://127.0.0.1:39240/status -TimeoutSec 2).version; break } catch { Start-Sleep 1 }
  }
  Check "the host runs as $version (found: $running)" ($running -eq $version)
  $ids = @()
  if (Test-Path $edge) { $k = Get-Item $edge; $ids = @($k.GetValueNames() | ForEach-Object { ($k.GetValue($_) -split ';')[0] }) }
  Check "Edge policy has one entry, for the $(if ($version -eq '1.7.1') { 'old' } else { 'new' }) extension" ($ids.Count -eq 1 -and ($ids[0] -eq $oldId) -eq ($version -eq '1.7.1'))
  if ($version -ne '1.7.1') {
    Check "the extension folder has $version" ((Get-Content "$app\extension\manifest.json" -Raw | ConvertFrom-Json).version -eq $version)
  }
  $script:notes = (Get-ItemProperty HKLM:\Software\Stikfix).NotesRoot
}
function CheckNote { Check 'the test note is unchanged' ((Get-Content "$script:notes\notes\0001-test.md" -ErrorAction SilentlyContinue) -eq 'keep me') }

Start-Transcript "$dir\result.txt" -Force | Out-Null
try {
  Install 1.7.1
  New-Item -ItemType Directory "$script:notes\notes" -Force | Out-Null
  Set-Content "$script:notes\notes\0001-test.md" 'keep me'
  Install 1.8.0
  CheckNote

  Write-Host "`n== The way back"
  Start-Process "$app\unins000.exe" '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART' -Wait
  foreach ($try in 1..60) { if (Test-Path "$app\unins000.exe") { Start-Sleep 1 } }
  Check 'the program is gone' (-not (Test-Path "$app\stikfix-host.exe"))
  Check 'the host is stopped' (-not (Get-Process stikfix-host -ErrorAction SilentlyContinue))
  CheckNote
  Install 1.7.1
  CheckNote

  Install 1.8.0
  Install 1.9.0
  CheckNote
  & "$app\stikfix-host.exe" doctor | Out-Host
} catch { Check "stopped: $_" $false }
Write-Host "`n$(if ($script:failed) { "$script:failed checks FAILED" } else { 'ALL CHECKS PASSED' })"
Stop-Transcript | Out-Null
