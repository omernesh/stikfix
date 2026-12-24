$crx = 'C:\stikfix-test\stikfix-1.7.1.crx'
$b = [IO.File]::ReadAllBytes($crx)
$start = 12 + [BitConverter]::ToUInt32($b, 8)
[IO.File]::WriteAllBytes("$crx.zip", $b[$start..($b.Length - 1)])
Expand-Archive "$crx.zip" C:\stikfix-test\extension-1.7.1 -Force
(Get-Content C:\stikfix-test\extension-1.7.1\manifest.json -Raw | ConvertFrom-Json).version
