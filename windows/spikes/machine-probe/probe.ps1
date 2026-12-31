# Phase 0: what can a GitHub Windows machine do? Never fails the job for a "no" answer;
# results land in out/ as JSON + screenshots.
param([ValidateSet('desktop','package','browser','soak-direct','soak-alias','flyout','cli','widget')][string]$Mode, [ValidateSet('x64','arm64')][string]$Arch)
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
  # Closing it opens the Start menu, which would cover the screenshots.
  if ($found.Name -contains 'WWAHost') { (New-Object -ComObject WScript.Shell).SendKeys('{ESC}'); Start-Sleep 1 }
  "closed: $($found.Name -join ', ')"
}
Try-Step 'windowsOnScreen' { @(Get-Process | Where-Object MainWindowTitle | ForEach-Object { "$($_.Name): $($_.MainWindowTitle)" }) }

if ($Mode -eq 'desktop') {
  $env:PROBE_OUT = "$out\app"
  $env:PROBE_BROWSER_ARGS = '--remote-debugging-port=9333'
  Try-Step 'launch' { $script:p = Start-Process "$PSScriptRoot\out\App\MachineProbe.exe" -PassThru; "pid $($p.Id)" }
  Try-Step 'probe' { Wait-Json "$out\app\probe.json" 45 }
  Try-Step 'cdp' { (Invoke-RestMethod 'http://127.0.0.1:9333/json/version' -TimeoutSec 5).Browser }
  Try-Step 'screenshot' { Shot 'desktop' }
  Stop-Process -Id $p.Id -Force -ErrorAction Ignore
} elseif ($Mode -eq 'flyout') {
  $env:PROBE_OUT = "$out\app"
  Try-Step 'graphics' { @(Get-CimInstance Win32_VideoController | ForEach-Object Name) }
  Try-Step 'transparencyEffects' { (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize').EnableTransparency }
  foreach ($theme in 'light','dark') {
    Try-Step "flyout:$theme" {
      Remove-Item "$out\app\probe.json" -ErrorAction Ignore
      $p = Start-Process "$PSScriptRoot\out\App\MachineProbe.exe" -ArgumentList 'flyout', $theme -PassThru
      $r = Wait-Json "$out\app\probe.json" 40; Shot "flyout-$theme" | Out-Null
      # Whole tree: our process plus the WebView2 processes it started.
      $all = Get-CimInstance Win32_Process; $ids = @($p.Id)
      do { $n = $ids.Count; $ids = @($ids + ($all | Where-Object { $_.ParentProcessId -in $ids }).ProcessId | Select-Object -Unique) } while ($ids.Count -gt $n)
      $mb = [int]((Get-Process -Id $ids -ErrorAction Ignore | Measure-Object PrivateMemorySize64 -Sum).Sum / 1MB)
      Stop-Process -Id $p.Id -Force; Start-Sleep 1
      [ordered]@{ privateMB = $mb; processes = $ids.Count; result = $r }
    }
  }
} else {
  $layout = "$PSScriptRoot\out\layout"; New-Item -ItemType Directory -Force $layout | Out-Null
  Copy-Item "$PSScriptRoot\out\App" "$layout\App" -Recurse; Copy-Item "$PSScriptRoot\out\Bridge" "$layout\Bridge" -Recurse; Copy-Item "$PSScriptRoot\out\Widget" "$layout\Widget" -Recurse
  Copy-Item "$layout\Widget\Microsoft.Windows.Widgets.winmd" $layout # Windows looks for it in the package root
  (Get-Content "$PSScriptRoot\package\AppxManifest.xml" -Raw).Replace('@ARCH@', $Arch) | Set-Content "$layout\AppxManifest.xml"
  Add-Type -AssemblyName System.Drawing
  $logo = [System.Drawing.Bitmap]::new(150,150); $logo.Save("$layout\logo.png"); $logo.Dispose()
  $ring = [System.Drawing.Bitmap]::new(128,128); $g = [System.Drawing.Graphics]::FromImage($ring); $g.SmoothingMode = 'AntiAlias'
  $g.DrawArc([System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(60,128,128,128), 14), 10, 10, 108, 108, 0, 360)
  $g.DrawArc([System.Drawing.Pen]::new([System.Drawing.Color]::FromArgb(255,217,119,87), 14), 10, 10, 108, 108, -90, 151); $g.Dispose()
  $ring.Save("$layout\Widget\ring.png"); $ring.Dispose(); New-Item -ItemType Directory -Force "$layout\Public" | Out-Null; Copy-Item "$layout\logo.png" "$layout\Public"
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
  if ($Mode -eq 'cli') { New-Item -ItemType Directory -Force $state | Out-Null; Set-Content "$state\mode.txt" cli }
  Try-Step 'launch' { Start-Process "shell:AppsFolder\$($pkg.PackageFamilyName)!App"; 'started' }
  Try-Step 'probe' { Wait-Json "$state\probe.json" 45 }
  Try-Step 'screenshot' { Shot 'package' }
  foreach ($h in 'com.tokenomics.probe','com.tokenomics.control') {
    Try-Step "seenFromOutside:$h" { [bool](Test-Path "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$h") }
  }
  if ($Mode -eq 'browser') {
    # A fresh public key per run gives the unpacked extension a known ID without committing a key.
    $der = [Security.Cryptography.RSA]::Create(2048).ExportSubjectPublicKeyInfo()
    $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($der)).Substring(0, 32)
    $eid = -join ($hash.ToCharArray() | ForEach-Object { [char](97 + [Convert]::ToInt32("$_", 16)) })
    $mf = "$PSScriptRoot\extension\manifest.json"; $m = Get-Content $mf -Raw | ConvertFrom-Json
    $m | Add-Member key ([Convert]::ToBase64String($der)) -Force; $m | ConvertTo-Json -Depth 5 | Set-Content $mf
    # The packaged app writes this file itself in the real product; the probe only needs it to exist there.
    @{ name = 'com.tokenomics.probe'; description = 'probe'; type = 'stdio'
       path = "$env:LOCALAPPDATA\Microsoft\WindowsApps\tokenomics-probe-bridge.exe"
       allowed_origins = @("chrome-extension://$eid/") } | ConvertTo-Json | Set-Content "$state\host.json"
    Try-Step 'getTestChrome' {
      # npx.cmd, not npx: the PowerShell wrapper re-evaluates its arguments and loses $PSScriptRoot.
      $log = & npx.cmd --yes '@puppeteer/browsers' install chrome@stable --path "$PSScriptRoot\out\cft" 2>&1; if ($LASTEXITCODE) { throw ($log -join ' ') }
      $script:cft = (Get-ChildItem "$PSScriptRoot\out\cft" -Recurse -Filter chrome.exe | Select-Object -First 1).FullName; $cft
    }
    $http = [Net.HttpListener]::new(); $http.Prefixes.Add('http://127.0.0.1:8123/'); $http.Start()
    foreach ($b in @(@('chromeForTesting', $cft), @('edge', 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'))) {
      Try-Step "roundTrip:$($b[0])" {
        $ask = $http.GetContextAsync()
        $proc = Start-Process $b[1] -PassThru -ArgumentList "--user-data-dir=$env:TEMP\probe-$($b[0])", "--load-extension=$PSScriptRoot\extension", '--no-first-run', '--no-default-browser-check', 'about:blank'
        try {
          if (-not $ask.Wait(25000)) { throw 'the extension never reported (did it load?)' }
          $text = [IO.StreamReader]::new($ask.Result.Request.InputStream).ReadToEnd(); $ask.Result.Response.Close()
          $j = $text | ConvertFrom-Json; if ($j.error) { throw $j.error }
          $t = $j.times | Sort-Object; "reply=$($j.reply | ConvertTo-Json -Compress) first=$($j.times[0])ms median=$($t[10])ms max=$($t[-1])ms"
        } finally { Shot $b[0] | Out-Null; taskkill /T /F /PID $proc.Id 2>&1 | Out-Null; $global:LASTEXITCODE = 0 } # it complains if a helper process closed first
      }
      if ($facts["roundTrip:$($b[0])"] -like 'FAILED*') { $http.Stop(); $http = [Net.HttpListener]::new(); $http.Prefixes.Add('http://127.0.0.1:8123/'); $http.Start() }
    }
  }
  if ($Mode -like 'soak-*') {
    # Checkpoints show the shape: a leak climbs by the same amount each time, noise doesn't.
    $names = 'sections','events','semaphores','pool nonpaged bytes','pool paged bytes','handle count'
    function Snapshot { Start-Sleep 2; $c = (Get-Counter '\Objects\*','\Memory\Pool Nonpaged Bytes','\Memory\Pool Paged Bytes','\Process(_Total)\Handle Count').CounterSamples; $h = @{}; $c | ForEach-Object { $h[($_.Path -split '\\')[-1]] = $_.CookedValue }; $h }
    $exe = if ($Mode -eq 'soak-direct') { "$PSScriptRoot\out\Bridge\ProbeBridge.exe" } else { "$env:LOCALAPPDATA\Microsoft\WindowsApps\tokenomics-probe-bridge.exe" }
    Get-Process MachineProbe -ErrorAction Ignore | Stop-Process -Force; Start-Sleep 5
    Try-Step 'soak' {
      $body = [Text.Encoding]::UTF8.GetBytes('{"hello":1}'); $len = [BitConverter]::GetBytes($body.Length)
      $si = [Diagnostics.ProcessStartInfo]::new($exe); $si.RedirectStandardInput = $si.RedirectStandardOutput = $true; $si.UseShellExecute = $false
      $first = Snapshot; $rows = [ordered]@{}; $bad = 0
      foreach ($point in 250,500,750,1000) {
        foreach ($i in 1..250) {
          $q = [Diagnostics.Process]::Start($si); $w = $q.StandardInput.BaseStream; $w.Write($len); $w.Write($body); $w.Flush()
          $q.StandardOutput.ReadToEnd() | Out-Null; $q.WaitForExit(); if ($q.ExitCode) { $bad++ }; $q.Dispose()
        }
        [GC]::Collect(); [GC]::WaitForPendingFinalizers(); $now = Snapshot
        $rows["after $point"] = ($names | ForEach-Object { "$_ $($now[$_] - $first[$_])" }) -join '; '
      }
      Start-Sleep 5; $now = Snapshot
      $rows['after resting'] = ($names | ForEach-Object { "$_ $($now[$_] - $first[$_])" }) -join '; '
      $rows['failures'] = $bad; $rows['leftover'] = @(Get-Process ProbeBridge -ErrorAction Ignore).Count; $rows
    }
  }
  if ($Mode -eq 'cli') {
    $d = "$env:APPDATA\tokenomics-probe"
    Try-Step 'installsFinished' {
      $end = (Get-Date).AddSeconds(150); while ((Get-Date) -lt $end -and -not (Test-Path "$d\codex-done.txt")) { Start-Sleep 2 }
      Shot 'cli' | Out-Null
      "claude exit=$(Get-Content "$d\claude-done.txt" -ErrorAction Ignore) codex exit=$(Get-Content "$d\codex-done.txt" -ErrorAction Ignore)"
    }
    foreach ($way in 'direct','viaCmdStart') { Try-Step "realPC:$way" { "file=$(Test-Path "$d\$way.txt") registry=$(Test-Path "HKCU:\Software\tokenomics-probe-$way")" } }
    Try-Step 'userPath' { [Environment]::GetEnvironmentVariable('Path','User') }
    # A new terminal reads PATH from the registry, so that is what decides whether the tool is found.
    Try-Step 'newTerminal' {
      $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
      $r = [ordered]@{}; foreach ($t in 'claude','codex') { $c = Get-Command $t -ErrorAction Ignore | Select-Object -First 1; $r[$t] = if ($c) { "$($c.Source) -> $(& $c.Source --version 2>&1)" } else { 'not on PATH' } }
      $r['claude at its install path'] = if (Test-Path "$HOME\.local\bin\claude.exe") { "$(& "$HOME\.local\bin\claude.exe" --version 2>&1)" } else { 'missing' }; $r
    }
  }
  if ($Mode -eq 'widget') {
    Try-Step 'widgetRuntime' {
      $job = Start-Job { winget install --id 9N3RK8ZV2ZR8 --source msstore --accept-package-agreements --accept-source-agreements --disable-interactivity 2>&1 | Where-Object { $_ -match '[a-z]{3}' } }
      if (-not (Wait-Job $job -Timeout 60)) { Stop-Job $job; throw 'still installing after 60 s' }; (Receive-Job $job | Select-Object -Last 4) -join ' | '
    }
    Try-Step 'widgetPackages' { @(Get-AppxPackage | Where-Object Name -match 'Widget|WebExperience' | ForEach-Object PackageFullName) }
    Try-Step 'activate' { $o = [Activator]::CreateInstance([Type]::GetTypeFromCLSID('7B0C5E0A-3C0F-4B53-9E0B-52C1D2F0A6E1')); "$($o.GetType().Name)" }
    Start-Sleep 5; Try-Step 'providerLog' { @(Get-Content "$state\widget.log") }
    Get-Process MachineProbe -ErrorAction Ignore | Stop-Process -Force
    Try-Step 'openPanel' {
      Add-Type -Namespace Probe -Name Keys -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, nint extra);'
      foreach ($k in @(0x5B,0),@(0x57,0),@(0x57,2),@(0x5B,2)) { [Probe.Keys]::keybd_event($k[0], 0, $k[1], 0) }
      foreach ($n in 1..3) { Start-Sleep 12; Shot "panel-$n" | Out-Null }
      Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
      $all = [System.Windows.Automation.AutomationElement]::RootElement.FindAll('Children', [System.Windows.Automation.Condition]::TrueCondition)
      @($all | ForEach-Object { "$($_.Current.ClassName): $($_.Current.Name)" })
    }
    Try-Step 'providerLogAfterPanel' { @(Get-Content "$state\widget.log") }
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
    Get-Process MachineProbe, ProbeWidget -ErrorAction Ignore | Stop-Process -Force
    Remove-AppxPackage $pkg.PackageFullName
    "excluded key left behind: $(Test-Path 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.tokenomics.probe'); LocalState left: $(Test-Path $state)"
  }
}
