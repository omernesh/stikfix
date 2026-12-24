New-Item -ItemType Directory C:\stikfix-test -Force | Out-Null
Set-Location C:\stikfix-test
gh run download 51573305103 --repo omernesh/stikfix --dir C:\stikfix-test
gh run download 51631587969 --repo omernesh/stikfix --dir C:\stikfix-test
gh release download v1.7.1 --repo omernesh/stikfix --pattern stikfix-setup-1.7.1.exe --clobber
gh release download v1.7.1 --repo omernesh/stikfix --pattern stikfix.crx --output stikfix-1.7.1.crx --clobber
Copy-Item stikfix-1.8.0\stikfix-setup-1.8.0.exe, stikfix-1.9.0\stikfix-setup-1.9.0.exe .
Get-FileHash *.exe, *.crx | Format-Table Hash, @{ n = 'File'; e = { Split-Path $_.Path -Leaf } } -AutoSize
