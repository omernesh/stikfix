# Installs 1.7.1, upgrades to the installer in dist\installer, and uninstalls it, checking the
# result of each step. It changes the machine it runs on: meant for CI or a throwaway Windows.
param(
  [Parameter(Mandatory)] [string] $Version
)
$ErrorActionPreference = 'Stop'

$root = Split-Path $PSScriptRoot
$setup = "$root\dist\installer\stikfix-setup-$Version.exe"
$app = "$env:ProgramFiles\Stikfix"
$newId = (Get-Content "$root\.keys\extension-id.txt" -Raw).Trim()
$oldId = 'ccdfmbhdcafhmnnnfjpbhgebfkfgjgca'
$otherEntry = 'aaaabbbbccccddddeeeeffffgggghhhh;https://example.com/update.xml'
# Setup only adds the extension to browsers it finds; the GitHub runners have these two.
$policies = 'Google\Chrome', 'Microsoft\Edge' |
  ForEach-Object { "HKLM:\SOFTWARE\Policies\$_\ExtensionInstallForcelist" }
$bravePolicy = 'HKLM:\SOFTWARE\Policies\BraveSoftware\Brave\ExtensionInstallForcelist'
$script:failed = 0

function Check([string] $what, [bool] $ok) {
  Write-Host "$(if ($ok) { 'ok  ' } else { 'FAIL' }) $what"
  if (-not $ok) { $script:failed++ }
}

function Invoke-Setup([string] $file, [string[]] $more = @()) {
  $process = Start-Process $file (@('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART') + $more) -PassThru
  if (-not $process.WaitForExit(240000)) { throw "$file did not finish" }
  Check "$(Split-Path $file -Leaf) ends without an error (exit code $($process.ExitCode))" ($process.ExitCode -eq 0)
}

function Get-Entries([string] $key) {
  if (-not (Test-Path $key)) { return @() }
  $item = Get-Item $key
  @($item.GetValueNames() | ForEach-Object { $item.GetValue($_) })
}

function Get-HostVersion {
  foreach ($try in 1..20) {
    foreach ($port in 39240..39249) {
      try { return (Invoke-RestMethod "http://127.0.0.1:$port/status" -TimeoutSec 1).version } catch { }
    }
    Start-Sleep 1
  }
}

function Check-Program([string] $file) {
  $name = Split-Path $file -Leaf
  $info = (Get-Item $file).VersionInfo
  Check "$name is '$($info.ProductName)' '$($info.ProductVersion)'" ($info.ProductName.Trim() -eq 'Stikfix' -and $info.ProductVersion.Trim() -eq $Version)
}

Write-Host "`n== 1.7.1, beside another extension's policy entry"
New-Item $policies[0] -Force | Out-Null
New-ItemProperty $policies[0] -Name '1' -Value $otherEntry | Out-Null
$old = "$env:TEMP\stikfix-setup-1.7.1.exe"
Invoke-WebRequest 'https://github.com/omernesh/stikfix/releases/download/v1.7.1/stikfix-setup-1.7.1.exe' -OutFile $old
Invoke-Setup $old
foreach ($key in $policies) { Check "old extension in $key" ([bool] ((Get-Entries $key) -like "$oldId;*")) }
Check 'the 1.7.1 host runs' ((Get-HostVersion) -eq '1.7.1')
$notes = (Get-ItemProperty HKLM:\Software\Stikfix).NotesRoot
New-Item -ItemType Directory "$notes\notes" -Force | Out-Null
Set-Content "$notes\notes\0001-test.md" 'keep me'

Write-Host "`n== Upgrade to $Version"
Check-Program $setup
$log = "$env:TEMP\stikfix-setup.log"
Invoke-Setup $setup "/LOG=$log"
Check 'setup sees that it runs for the account that started it' ([bool] (Select-String 'Account check: 0$' $log))
foreach ($key in $policies) {
  $entries = Get-Entries $key
  Check "new extension once in $key" (@($entries -like "$newId;*").Count -eq 1)
  Check "old extension gone from $key" (-not ($entries -like "$oldId;*"))
}
Check 'nothing added for Brave, which is not installed' (-not (Get-Entries $bravePolicy))
Check "the other extension's entry is still there" ((Get-Entries $policies[0]) -contains $otherEntry)
Check "the $Version host runs" ((Get-HostVersion) -eq $Version)
Check-Program "$app\stikfix-host.exe"
Check-Program "$app\unins000.exe"
Check 'the extension folder has the new version' ((Get-Content "$app\extension\manifest.json" | ConvertFrom-Json).version -eq $Version)
Check 'the unused .crx is gone' (-not (Test-Path "$app\stikfix.crx"))
Check 'the notes folder is remembered' ((Get-ItemProperty HKLM:\Software\Stikfix).NotesRoot -eq $notes)
$menu = "$env:ProgramData\Microsoft\Windows\Start Menu\Programs"
Check 'the Start menu has a Stikfix folder' (Test-Path "$menu\Stikfix\Stikfix Host.lnk")
Check 'the "(Default)" folder of 1.7.1 has no stikfix entry left' (-not (Test-Path "$menu\(Default)\*Stikfix*"))
function Get-IconCount { @("$env:PUBLIC\Desktop", [Environment]::GetFolderPath('Desktop') | Where-Object { Test-Path "$_\Stikfix Host.lnk" }).Count }
$icons = Get-IconCount
Check "one Stikfix icon on the desktop (found: $icons)" ($icons -eq 1)
& "$app\stikfix-host.exe" doctor | Out-Host

Write-Host "`n== Again, without the desktop icon"
Invoke-Setup $setup '/MERGETASKS=!desktopicon'
$icons = Get-IconCount
Check "no Stikfix icon on the desktop (found: $icons)" ($icons -eq 0)
Check "the $Version host runs again" ((Get-HostVersion) -eq $Version)

Write-Host "`n== Uninstall"
Invoke-Setup "$app\unins000.exe"
# The uninstaller continues in a copy of itself.
foreach ($try in 1..30) { if (Test-Path "$app\unins000.exe") { Start-Sleep 1 } }
foreach ($key in $policies) { Check "no stikfix entry in $key" (-not ((Get-Entries $key) -match "^($newId|$oldId);")) }
Check "the other extension's entry is still there" ((Get-Entries $policies[0]) -contains $otherEntry)
Check 'the host is stopped' (-not (Get-Process stikfix-host -ErrorAction SilentlyContinue))
Check 'the host program is gone' (-not (Test-Path "$app\stikfix-host.exe"))
Check 'the note is untouched' ((Get-Content "$notes\notes\0001-test.md") -eq 'keep me')

if ($script:failed) { throw "$script:failed checks failed" }
Write-Host "`nAll checks passed."
