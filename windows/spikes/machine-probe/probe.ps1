# Phase 0: what can a GitHub Windows machine do? Never fails the job for a "no" answer;
# results land in out/ as JSON + screenshots.
param([ValidateSet('desktop','package')][string]$Mode, [ValidateSet('x64','arm64')][string]$Arch)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$out = "$PSScriptRoot\out\results"; New-Item -ItemType Directory -Force $out | Out-Null
$facts = [ordered]@{ mode = $Mode; arch = $Arch; os = (Get-CimInstance Win32_OperatingSystem).Caption }
function Save { $facts | ConvertTo-Json -Depth 6 | Set-Content "$out\script.json" }
function Try-Step($name, [scriptblock]$step) {
  try { $facts[$name] = & $step } catch { $facts[$name] = "FAILED: $($_.Exception.Message)" }
  Write-Host "$name = $($facts[$name] | ConvertTo-Json -Compress -Depth 4)"; Save
}
function Shot($name) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $bmp = [System.Drawing.Bitmap]::new($b.Width, $b.Height)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save("$out\$name.png"); $g.Dispose(); $bmp.Dispose()
  "$($b.Width)x$($b.Height)"
}
function Wait-Json($path, $seconds) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) {
    if (Test-Path $path) { try { $j = Get-Content $path -Raw | ConvertFrom-Json; if ($j.finished) { return $j } } catch {} }
    Start-Sleep -Milliseconds 500
  }
  if (Test-Path $path) { Copy-Item $path "$out\probe-partial.json" }; throw "probe did not finish in $seconds s"
}
Try-Step 'session' { "id=$((Get-Process -Id $PID).SessionId) interactive=$([Environment]::UserInteractive) explorer=$([bool](Get-Process explorer -ErrorAction Ignore))" }
Try-Step 'widgetsApp' { (Get-AppxPackage *WebExperience*).PackageFullName }
Try-Step 'edge' { (Get-Item 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe').VersionInfo.ProductVersion }
Try-Step 'chrome' { (Get-Item 'C:\Program Files\Google\Chrome\Application\chrome.exe').VersionInfo.ProductVersion }

# The ARM image boots into Microsoft's first-run privacy screen, which covers the desktop.
Try-Step 'firstRunScreen' {
  $names = 'WWAHost','UserOOBEBroker','CloudExperienceHostBroker','WebExperienceHostApp'
  $found = Get-Process $names -ErrorAction Ignore
  $found | Stop-Process -Force -ErrorAction Ignore; Start-Sleep 2
  "closed: $($found.Name -join ', ')"
}
Try-Step 'windowsOnScreen' { @(Get-Process | Where-Object MainWindowTitle | ForEach-Object { "$($_.Name): $($_.MainWindowTitle)" }) }

if ($Mode -eq 'desktop') {
  $env:PROBE_OUT = "$out\app"
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9333'
  Try-Step 'launch' { $script:p = Start-Process "$PSScriptRoot\out\App\MachineProbe.exe" -PassThru; "pid $($p.Id)" }
  Try-Step 'probe' { Wait-Json "$out\app\probe.json" 45 }
  Try-Step 'cdp' { (Invoke-RestMethod 'http://127.0.0.1:9333/json/version' -TimeoutSec 5).Browser }
  Try-Step 'screenshot' { Shot 'desktop' }
  Stop-Process -Id $p.Id -Force -ErrorAction Ignore
} else {
  $layout = "$PSScriptRoot\out\layout"; New-Item -ItemType Directory -Force $layout | Out-Null
  Copy-Item "$PSScriptRoot\out\App" "$layout\App" -Recurse; Copy-Item "$PSScriptRoot\out\Bridge" "$layout\Bridge" -Recurse
  (Get-Content "$PSScriptRoot\package\AppxManifest.xml" -Raw).Replace('@ARCH@', $Arch) | Set-Content "$layout\AppxManifest.xml"
  Add-Type -AssemblyName System.Drawing
  $logo = [System.Drawing.Bitmap]::new(150,150); $logo.Save("$layout\logo.png"); $logo.Dispose()
  $sdk = Get-ChildItem "C:\Program Files (x86)\Windows Kits\10\bin\10.*\$Arch" -Directory | Sort-Object { [version]$_.Parent.Name } | Select-Object -Last 1
  $msix = "$PSScriptRoot\out\probe.msix"
  Try-Step 'makeappx' { $r = & "$sdk\makeappx.exe" pack /o /d $layout /p $msix 2>&1; if ($LASTEXITCODE) { throw ($r -join "`n") }; "$([math]::Round((Get-Item $msix).Length/1MB,1)) MB" }
  Try-Step 'sign' {
    $c = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Tokenomics Throwaway CI' -CertStoreLocation Cert:\CurrentUser\My
    Export-Certificate -Cert $c -FilePath "$PSScriptRoot\out\ci.cer" | Out-Null
    Import-Certificate -FilePath "$PSScriptRoot\out\ci.cer" -CertStoreLocation Cert:\LocalMachine\TrustedPeople | Out-Null
    $r = & "$sdk\signtool.exe" sign /fd SHA256 /sha1 $c.Thumbprint $msix 2>&1; if ($LASTEXITCODE) { throw ($r -join "`n") }; 'signed'
  }
  Try-Step 'install' { Add-AppxPackage $msix; $script:pkg = Get-AppxPackage Tokenomics.MachineProbe; $pkg.PackageFamilyName }
  if (-not $pkg) { throw 'install failed; the remaining steps would prove nothing' }
  $state = "$env:LOCALAPPDATA\Packages\$($pkg.PackageFamilyName)\LocalState"
  Try-Step 'launch' { Start-Process "shell:AppsFolder\$($pkg.PackageFamilyName)!App"; 'started' }
  Try-Step 'probe' { Wait-Json "$state\probe.json" 45 }
  Try-Step 'screenshot' { Shot 'package' }
  foreach ($h in 'com.tokenomics.probe','com.tokenomics.control') {
    Try-Step "seenFromOutside:$h" { [bool](Test-Path "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$h") }
  }
  Try-Step 'alias' {
    $exe = "$env:LOCALAPPDATA\Microsoft\WindowsApps\tokenomics-probe-bridge.exe"
    $body = [Text.Encoding]::UTF8.GetBytes('{"hello":1}'); $times = @()
    foreach ($i in 1..20) {
      $si = [Diagnostics.ProcessStartInfo]::new($exe); $si.RedirectStandardInput = $si.RedirectStandardOutput = $true; $si.UseShellExecute = $false
      $sw = [Diagnostics.Stopwatch]::StartNew(); $q = [Diagnostics.Process]::Start($si)
      $s = $q.StandardInput.BaseStream; $s.Write([BitConverter]::GetBytes($body.Length)); $s.Write($body); $s.Flush()
      $m = [IO.MemoryStream]::new(); $q.StandardOutput.BaseStream.CopyTo($m); $q.WaitForExit(); $times += $sw.ElapsedMilliseconds
      if ($q.ExitCode) { throw "exit $($q.ExitCode)" }
      $reply = [Text.Encoding]::UTF8.GetString($m.ToArray(), 4, $m.Length - 4)
    }
    $times = $times | Sort-Object; "$reply median=$($times[10])ms max=$($times[-1])ms"
  }
  Try-Step 'uninstall' {
    Get-Process MachineProbe -ErrorAction Ignore | Stop-Process -Force
    Remove-AppxPackage $pkg.PackageFullName
    "excluded key left behind: $(Test-Path 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.tokenomics.probe'); LocalState left: $(Test-Path $state)"
  }
}
