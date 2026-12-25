param([string] $New)
$ErrorActionPreference = 'Stop'
$bad = 0
function Check($what, $ok) { Write-Host "$(if ($ok) { 'ok  ' } else { 'FAIL' }) $what"; if (-not $ok) { $script:bad++ } }
function Setup($file) { $p = Start-Process $file '/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART' -PassThru; if (-not $p.WaitForExit(240000)) { throw 'setup hangs' }; Check "$(Split-Path $file -Leaf) ends with $($p.ExitCode)" ($p.ExitCode -eq 0) }
function Find-Host($tries = 20) { foreach ($t in 1..$tries) { foreach ($port in 39240..39245) { try { $s = Invoke-RestMethod "http://127.0.0.1:$port/status" -TimeoutSec 1; $s | Add-Member port $port -Force; return $s } catch { } }; Start-Sleep 1 } }
$drive = "$env:USERPROFILE\Cloud"; $root = "$drive\Documents2\stikfix-notes"
New-Item -ItemType Directory "$root\notes" -Force | Out-Null
Set-Content "$root\notes\0001-20260101-100000.md" 'old note'
New-Item HKLM:\Software\Stikfix -Force | Out-Null
Set-ItemProperty HKLM:\Software\Stikfix NotesRoot $root
$old = "$env:TEMP\stikfix-setup-1.10.1.exe"
Invoke-WebRequest https://github.com/omernesh/stikfix/releases/download/v1.10.1/stikfix-setup-1.10.1.exe -OutFile $old
Write-Host '== 1.10.1'
Setup $old
$h = Find-Host; Write-Host ($h | ConvertTo-Json -Compress)
Check '1.10.1 runs in the cloud folder' ($h.version -eq '1.10.1' -and $h.root -eq $root)
Stop-Process -Name stikfix-host -Force; Start-Sleep 5
Get-ChildItem $root -Force | ForEach-Object Name | Out-Host

Write-Host '== the cloud program is not running'
& "$PSScriptRoot\cloud-folder.ps1" disconnect $drive
$vbs = (Get-ChildItem "$env:USERPROFILE\.local\share\stikfix" -Filter *.vbs).FullName
$log = "$env:USERPROFILE\.local\share\stikfix\stikfix-launch.log"
$run = Start-Process wscript.exe "`"$vbs`"" -PassThru; Start-Sleep 15
Write-Host "   1.10.1 says: $(Get-Content $log -Encoding Unicode)"
Check 'the reported fault happens with 1.10.1' ((Get-Content $log -Raw -Encoding Unicode) -match 'Cannot read .*stikfix-port')
if (-not $run.HasExited) { Stop-Process $run.Id }

Write-Host '== 1.10.2 over it'
Setup $New
$h = Find-Host; Write-Host ($h | ConvertTo-Json -Compress)
Check '1.10.2 runs in the same folder' ($h.version -eq '1.10.2' -and $h.root -eq $root)
Stop-Process -Name stikfix-host -Force; Start-Sleep 3
$run = Start-Process wscript.exe "`"$vbs`"" -PassThru; Start-Sleep 12
Write-Host "   1.10.2 says: $(Get-Content $log -Encoding Unicode)"
Check 'the desktop icon starts it' ((Get-Content $log -Raw -Encoding Unicode) -match 'started on port')
$h = Find-Host
$token = Get-Content (Get-ChildItem "$env:USERPROFILE\.local\share\stikfix\projects" -Recurse -Filter token).FullName
$body = @{ mode = 'free'; comment = 'offline'; page = @{ url = 'http://localhost/'; title = 't' }; viewport = @{ width = 1; height = 1; devicePixelRatio = 1 } } | ConvertTo-Json
$answer = Invoke-RestMethod "http://127.0.0.1:$($h.port)/annotation" -Method Post -Body $body -ContentType application/json -Headers @{ 'x-stikfix-token' = $token }
Write-Host ($answer | ConvertTo-Json -Compress)
Check 'a note is saved' (@(Get-ChildItem "$root\notes" -Filter 0002-*).Count -eq 1)
if ($bad) { exit 1 }
Write-Host 'ALL OK'; exit 0
