param([string] $Mode)
$ErrorActionPreference = 'Stop'
$V = '1.10.1'; $script:failed = 0
$up = $env:USERPROFILE; $data = "$up\.local\share\stikfix"; $vbs = "$data\stikfix-host.vbs"
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
function Check($what, [bool] $ok) { Write-Host "$(if ($ok) { 'ok  ' } else { 'FAIL' }) $what"; if (-not $ok) { $script:failed++ } }
function Step($t) { Write-Host "`n== $t" }
function Files {
  # Everything in the user's folder but AppData, and what is named like stikfix elsewhere
  $mine = Get-ChildItem $up -Recurse -Force -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notlike "$up\AppData\*" -and $_.FullName -notlike "$up\NTUSER*" }
  $else = "$up\AppData", $env:ProgramData, $env:ProgramFiles, ${env:ProgramFiles(x86)}, "$env:PUBLIC" | ForEach-Object { Get-ChildItem $_ -Recurse -Force -Filter '*stikfix*' -ErrorAction SilentlyContinue }
  @($mine) + @($else) | ForEach-Object FullName | Sort-Object -Unique
}
function Reg { foreach ($h in 'HKCU\Software', 'HKLM\SOFTWARE') { reg query $h /f stikfix /s 2>$null | Where-Object { $_ -match 'stikfix|^HKEY' } } }
function Status { foreach ($t in 1..20) { foreach ($p in 39240..39243) { try { $s = Invoke-RestMethod "http://127.0.0.1:$p/status" -TimeoutSec 1; $s | Add-Member port $p; return $s } catch { } }; Start-Sleep 1 } }
function Note($s, $text) {
  $token = (Get-Content "$($s.root)\.stikfix-token" -Raw).Trim()
  $r = Invoke-RestMethod "http://127.0.0.1:$($s.port)/annotation" -Method Post -ContentType 'application/json' -Headers @{ 'x-stikfix-token' = $token } -Body (@{ url = 'http://localhost:3000/'; comment = $text } | ConvertTo-Json)
  Check "a note is saved: $($r.file)" ([bool] (Select-String -SimpleMatch $text -Path (Get-ChildItem "$($s.root)\notes\*.md") -Quiet))
}
function Pairing($want) {
  # Asks like the browser does: through the registered program, with a length and JSON.
  foreach ($b in 'Google\Chrome', 'Microsoft\Edge') {
    $m = (Get-Item "HKCU:\Software\$b\NativeMessagingHosts\com.stikfix.host" -ErrorAction SilentlyContinue)
    if (-not $m) { Check "$b knows the pairing program" $false; continue }
    $j = Get-Content $m.GetValue('') -Raw | ConvertFrom-Json
    $env:NM = $j.path
    $answer = node -e "const c=require('child_process');const m=Buffer.from('{\""type\"":\""GET_TOKEN\""}');const h=Buffer.alloc(4);h.writeUInt32LE(m.length);const r=c.spawnSync('cmd.exe',['/d','/s','/c','\""\""'+process.env.NM+'\"" chrome-extension://nkphiaodpgdecafclafbimjhjidjflkk/ --parent-window=0\""'],{input:Buffer.concat([h,m]),windowsVerbatimArguments:true,timeout:20000});const o=r.stdout.length>4?JSON.parse(r.stdout.subarray(4).toString()):{};console.log(o.type+' '+(o.port||o.error||r.stderr))"
    Check "pairing works for $b ($answer)" ($answer -like 'TOKEN *')
  }
}
function Icon { "$env:PUBLIC\Desktop", [Environment]::GetFolderPath('Desktop') | ForEach-Object { "$_\Stikfix Host.lnk" } | Where-Object { Test-Path $_ } }
function Setup($file, $more = @()) { $p = Start-Process $file (@('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART') + $more) -PassThru; if (-not $p.WaitForExit(240000)) { throw 'setup hangs' }; Check "$(Split-Path $file -Leaf) exit code $($p.ExitCode)" ($p.ExitCode -eq 0) }
function Npx { Write-Host "> npx $args"; $ErrorActionPreference = 'Continue'; & npx.cmd @args 2>&1 | ForEach-Object { "$_" } | Tee-Object -Variable script:text | Write-Host; Check "npx exit code $LASTEXITCODE" ($LASTEXITCODE -eq 0) }
function StopAll { Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'stikfix-host|stikfix.*index\.js' -and $_.Name -match '^(node|stikfix-host)\.exe$' } | ForEach-Object { Stop-Process -Force -Id $_.ProcessId } }
function Restart-ByIcon {
  Step 'Stop it, then start it with the desktop icon, twice'
  StopAll; Start-Sleep 2; $i = @(Icon); Check "one desktop icon: $i" ($i.Count -eq 1)
  Start-Process $i[0]; $s = Status; Check "the icon starts $($s.version)" ($s.version -eq $V)
  Start-Process $i[0]; Start-Sleep 5; $n = @(foreach ($p in 39240..39245) { try { Invoke-RestMethod "http://127.0.0.1:$p/status" -TimeoutSec 1 } catch { } }).Count
  Check "still one host after a second double-click ($n)" ($n -eq 1)
  Get-Process wscript -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  box: '$($_.MainWindowTitle)'"; Stop-Process -Force $_ }
}

npm config get cache | Out-Null; npx.cmd --yes semver 1.0.0 | Out-Null   # npm's own first-use files
Step 'Before'; $f0 = Files; $r0 = Reg; Write-Host "$($f0.Count) files, $(@($r0).Count) registry lines"
Get-ComputerInfo -Property OsName, OsVersion | Format-List | Out-String | Write-Host

if ($Mode -like 'setup*') {
  if ($Mode -like '*1.7.1') {
    Step 'Install the real 1.7.1'; Invoke-WebRequest https://github.com/omernesh/stikfix/releases/download/v1.7.1/stikfix-setup-1.7.1.exe -OutFile C:\old.exe
    Setup C:\old.exe; $s = Status; Check "1.7.1 runs ($($s.version))" ($s.version -eq '1.7.1'); Note $s 'written with 1.7.1'
  }
  Step "Download and install $V"
  $l = Invoke-RestMethod https://github.com/omernesh/stikfix/releases/latest/download/latest.json
  Check "latest is $($l.version)" ($l.version -eq $V); Invoke-WebRequest $l.url -OutFile C:\new.exe
  Check 'checksum' ((Get-FileHash C:\new.exe).Hash -eq $l.sha256)
  Write-Host "  signature: $((Get-AuthenticodeSignature C:\new.exe).Status)"
  Setup C:\new.exe "/LOG=C:\setup.log"
  $app = "$env:ProgramFiles\Stikfix"
  Check 'extension folder' ((Get-Content "$app\extension\manifest.json" -Raw | ConvertFrom-Json).version -eq $V)
  Check 'starts with Windows' ([bool] (Get-Item $run).GetValueNames().Where({ $_ -match 'stikfix' }))
  & "$app\stikfix-host.exe" doctor | Out-Host
} else {
  Set-Location (New-Item -ItemType Directory C:\somewhere -Force)
  if ($Mode -like '*1.7.1') {
    Step 'Install the real 1.7.1'; Npx --yes stikfix@1.7.1 init --root C:\somewhere
    Start-Process wscript.exe "//Nologo `"$vbs`""; $s = Status; Check "1.7.1 runs ($($s.version))" ($s.version -eq '1.7.1'); Note $s 'written with 1.7.1'
    Get-Process wscript -ErrorAction SilentlyContinue | Stop-Process -Force
  }
  Step 'The one command from the README'; Npx --yes stikfix@latest init
  Check 'extension folder' ((Get-Content "$up\stikfix-extension\manifest.json" -Raw | ConvertFrom-Json).version -eq $V)
  if ($Mode -eq 'npx') { Step 'First start with the desktop icon'; Start-Process (@(Icon)[0]) }
}
$s = Status; Check "$V runs ($($s.version)), folder $($s.root)" ($s.version -eq $V)
Note $s 'my first note'; if ($Mode -like '*1.7.1') { Check 'the old note is still there' ([bool] (Select-String -SimpleMatch 'written with 1.7.1' -Path "$($s.root)\notes\*.md" -Quiet)) }
Pairing; Check 'the skill for Claude Code is there' (Test-Path "$up\.claude\skills\review-notes\SKILL.md")
Restart-ByIcon
if ($Mode -like 'npx*') { Step 'The command again'; Npx --yes stikfix@latest init; Check 'says that it already runs' ([bool] ($text -match 'already running')) }
$root = $s.root

Step 'Uninstall while the host runs'
if ($Mode -like 'setup*') {
  Setup "$app\unins000.exe"; foreach ($t in 1..30) { if (Test-Path "$app\unins000.exe") { Start-Sleep 1 } }
} else {
  Npx --yes stikfix@latest uninstall
  $c = @($text | Where-Object { $_ -match '^\s+(taskkill|powershell)' }); Check "it names the command to stop the host: $c" ($c.Count -eq 1)
  if ($c) { cmd /d /c $c[0].Trim() }
}
Start-Sleep 3
$left = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'stikfix' -and $_.ProcessId -ne $PID -and $_.CommandLine -notmatch 'published\.ps1' })
Check "nothing is running" ($left.Count -eq 0); $left | ForEach-Object { Write-Host "  $($_.CommandLine)" }
Check 'the notes are still there' ([bool] (Select-String -SimpleMatch 'my first note' -Path "$root\notes\*.md" -Quiet))
Step 'What is new on the computer, compared with before'
Files | Where-Object { $f0 -notcontains $_ } | ForEach-Object { Write-Host "  file  $_" }
Compare-Object @($r0) @(Reg) | Where-Object SideIndicator -eq '=>' | ForEach-Object { Write-Host "  reg   $($_.InputObject)" }
if ($failed) { throw "$failed checks failed" }; Write-Host "`nAll checks passed."
