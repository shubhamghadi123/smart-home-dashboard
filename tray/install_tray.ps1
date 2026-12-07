param(
    [string]$InstallDir = "C:\SmartHomeTray",
    [switch]$NoAutoStart,
    [switch]$Launch
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Drawing

$sourceDir = $PSScriptRoot
$trayScript = Join-Path $sourceDir "smarthome_tray.ps1"
$vbsScript  = Join-Path $sourceDir "start_tray.vbs"

if (-not (Test-Path -LiteralPath $trayScript)) {
    throw "Missing $trayScript"
}

New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
Copy-Item -LiteralPath $trayScript -Destination (Join-Path $InstallDir "smarthome_tray.ps1") -Force
if (Test-Path -LiteralPath $vbsScript) {
    Copy-Item -LiteralPath $vbsScript -Destination (Join-Path $InstallDir "start_tray.vbs") -Force
}

# Build a 64x64 SmartHome house logo (.ico)
$bmp = New-Object System.Drawing.Bitmap(64, 64)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias

$bg = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 243, 212, 124))
$path = New-Object System.Drawing.Drawing2D.GraphicsPath
$r = 14
$d = $r * 2
$path.AddArc(2, 2, $d, $d, 180, 90)
$path.AddArc(62 - $d, 2, $d, $d, 270, 90)
$path.AddArc(62 - $d, 62 - $d, $d, $d, 0, 90)
$path.AddArc(2, 62 - $d, $d, $d, 90, 90)
$path.CloseFigure()
$g.FillPath($bg, $path)

$pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 35, 44, 38), 4.8)
$pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$pen.EndCap   = [System.Drawing.Drawing2D.LineCap]::Round
$pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
$pts = [System.Drawing.PointF[]]@(
    (New-Object System.Drawing.PointF(11.0, 29.0)),
    (New-Object System.Drawing.PointF(32.0, 12.0)),
    (New-Object System.Drawing.PointF(53.0, 29.0)),
    (New-Object System.Drawing.PointF(53.0, 51.0)),
    (New-Object System.Drawing.PointF(11.0, 51.0))
)
$g.DrawPolygon($pen, $pts)
$g.DrawLine($pen, 24.0, 51.0, 24.0, 36.0)
$g.DrawLine($pen, 32.0, 51.0, 32.0, 29.0)
$g.DrawLine($pen, 40.0, 51.0, 40.0, 39.0)

$pen.Dispose()
$path.Dispose()
$bg.Dispose()
$g.Dispose()

$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
$png = $ms.ToArray()
$ms.Dispose()

$icoPath = Join-Path $InstallDir "smarthome.ico"
$fs = [System.IO.File]::Create($icoPath)
$bw = New-Object System.IO.BinaryWriter($fs)
$bw.Write([byte[]]@(0, 0, 1, 0, 1, 0, 64, 64, 0, 0, 1, 0, 32, 0))
$bw.Write([int]$png.Length)
$bw.Write([int]22)
$bw.Write($png)
$bw.Close()
$fs.Close()

# Compile native launcher EXE with SmartHome Dashboard metadata and icon
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path -LiteralPath $csc)) {
    $csc = Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe"
}
if (-not (Test-Path -LiteralPath $csc)) {
    throw "Could not find .NET Framework C# compiler (csc.exe)."
}

$exePath = Join-Path $InstallDir "SmartHome Dashboard.exe"
$csPath  = Join-Path $InstallDir "launcher.cs"
$csCode = @'
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;

[assembly: AssemblyTitle("SmartHome Dashboard")]
[assembly: AssemblyDescription("SmartHome Dashboard")]
[assembly: AssemblyProduct("SmartHome Dashboard")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

static class Program {
    static void Main(string[] args) {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        string script = Path.Combine(baseDir, "smarthome_tray.ps1");
        if (!File.Exists(script)) return;
        var psi = new ProcessStartInfo {
            FileName = "powershell.exe",
            Arguments = "-NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File \"" + script + "\"",
            WorkingDirectory = baseDir,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden
        };
        Process.Start(psi);
    }
}
'@
Set-Content -LiteralPath $csPath -Value $csCode -Encoding UTF8
try {
    & $csc /nologo /target:winexe /optimize+ "/win32icon:$icoPath" "/out:$exePath" $csPath
    if ($LASTEXITCODE -ne 0) {
        throw "csc.exe failed with exit code $LASTEXITCODE"
    }
} finally {
    Remove-Item -LiteralPath $csPath -Force -ErrorAction SilentlyContinue
}

if (-not $NoAutoStart) {
    $startupDir = [Environment]::GetFolderPath("Startup")
    if ($startupDir) {
        foreach ($legacy in @("SmartHome Tray.lnk", "SmartHome Dashboard.lnk")) {
            $oldLnk = Join-Path $startupDir $legacy
            if (Test-Path -LiteralPath $oldLnk) {
                Remove-Item -LiteralPath $oldLnk -Force
            }
        }
    }
    $runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
    Set-ItemProperty -Path $runKey -Name "SmartHome Dashboard" -Value "`"$exePath`""
}

Write-Output "Installed SmartHome Dashboard tray to $InstallDir"
Write-Output "Launcher: $exePath"
if (-not $NoAutoStart) {
    Write-Output "Autostart registered: HKCU:\Software\Microsoft\Windows\CurrentVersion\Run -> SmartHome Dashboard"
}

if ($Launch) {
    Start-Process -FilePath $exePath -WorkingDirectory $InstallDir
}
