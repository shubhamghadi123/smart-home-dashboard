param(
    [string]$OutPath = ""
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Drawing

$sourceDir = $PSScriptRoot
$repoRoot  = Split-Path $sourceDir -Parent
$trayScript = Join-Path $sourceDir "smarthome_tray.ps1"

if (-not (Test-Path -LiteralPath $trayScript)) {
    throw "Missing $trayScript"
}

if ([string]::IsNullOrWhiteSpace($OutPath)) {
    $OutPath = Join-Path $repoRoot "SmartHome Dashboard.exe"
}

$outDir = Split-Path $OutPath -Parent
if ($outDir -and -not (Test-Path -LiteralPath $outDir)) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}

# Build a 64x64 SmartHome house logo (.ico) into a temporary directory
$tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("SmartHomeBuild_" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

$icoPath = Join-Path $tmpDir "smarthome.ico"
$csPath  = Join-Path $tmpDir "launcher.cs"

try {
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

    $fs = [System.IO.File]::Create($icoPath)
    $bw = New-Object System.IO.BinaryWriter($fs)
    $bw.Write([byte[]]@(0, 0, 1, 0, 1, 0, 64, 64, 0, 0, 1, 0, 32, 0))
    $bw.Write([int]$png.Length)
    $bw.Write([int]22)
    $bw.Write($png)
    $bw.Close()
    $fs.Close()

    $csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    if (-not (Test-Path -LiteralPath $csc)) {
        $csc = Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe"
    }
    if (-not (Test-Path -LiteralPath $csc)) {
        throw "Could not find .NET Framework C# compiler (csc.exe)."
    }

    $csCode = @'
using System;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Reflection;
using System.Threading;
using Microsoft.Win32;

[assembly: AssemblyTitle("SmartHome Dashboard")]
[assembly: AssemblyDescription("SmartHome Dashboard")]
[assembly: AssemblyProduct("SmartHome Dashboard")]
[assembly: AssemblyCompany("SmartHome")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

static class Program {
    const string AppName = "SmartHome Dashboard";
    const string ScriptName = "smarthome_tray.ps1";

    static void StopRunningTray() {
        try {
            using (var searcher = new ManagementObjectSearcher(
                "SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'powershell.exe'")) {
                foreach (ManagementObject obj in searcher.Get()) {
                    object cmdObj = obj["CommandLine"];
                    string cmd = cmdObj != null ? cmdObj.ToString() : "";
                    if (cmd.IndexOf("-File", StringComparison.OrdinalIgnoreCase) >= 0 &&
                        cmd.IndexOf(ScriptName, StringComparison.OrdinalIgnoreCase) >= 0 &&
                        cmd.IndexOf("-Command", StringComparison.OrdinalIgnoreCase) < 0) {
                        int pid = Convert.ToInt32(obj["ProcessId"]);
                        try {
                            Process proc = Process.GetProcessById(pid);
                            proc.Kill();
                            proc.WaitForExit(3000);
                        } catch {
                        }
                    }
                }
            }
        } catch {
        }
    }

    static void ExtractEmbeddedScript(string destPath) {
        Assembly asm = Assembly.GetExecutingAssembly();
        using (Stream src = asm.GetManifestResourceStream(ScriptName)) {
            if (src == null) {
                throw new InvalidOperationException("Missing embedded tray script resource.");
            }
            using (FileStream dst = new FileStream(destPath, FileMode.Create, FileAccess.Write, FileShare.Read)) {
                src.CopyTo(dst);
            }
        }
    }

    static void RegisterStartup(string exePath) {
        try {
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run")) {
                if (key != null) {
                    key.SetValue(AppName, "\"" + exePath + "\"", RegistryValueKind.String);
                }
            }
        } catch {
        }

        try {
            string startupDir = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
            if (!string.IsNullOrEmpty(startupDir) && Directory.Exists(startupDir)) {
                string[] legacyLinks = new[] { "SmartHome Tray.lnk", "SmartHome Dashboard.lnk" };
                foreach (string name in legacyLinks) {
                    string lnk = Path.Combine(startupDir, name);
                    if (File.Exists(lnk)) {
                        try { File.Delete(lnk); } catch { }
                    }
                }
            }
        } catch {
        }
    }

    static void TryDeleteDir(string path) {
        try {
            if (!string.IsNullOrEmpty(path) && Directory.Exists(path)) {
                Directory.Delete(path, true);
            }
        } catch {
        }
    }

    static void CleanupLegacyFolders(string installDir) {
        string normalizedInstall = Path.GetFullPath(installDir).TrimEnd('\\');
        string[] fixedLegacy = new[] { @"C:\SmartHomeTray" };
        foreach (string dir in fixedLegacy) {
            if (!string.Equals(Path.GetFullPath(dir).TrimEnd('\\'), normalizedInstall, StringComparison.OrdinalIgnoreCase)) {
                TryDeleteDir(dir);
            }
        }

        try {
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (!string.IsNullOrEmpty(localAppData) && Directory.Exists(localAppData)) {
                foreach (string dir in Directory.GetDirectories(localAppData, "SmartHome*")) {
                    if (!string.Equals(Path.GetFullPath(dir).TrimEnd('\\'), normalizedInstall, StringComparison.OrdinalIgnoreCase)) {
                        TryDeleteDir(dir);
                    }
                }
            }
        } catch {
        }
    }

    static void CopyWithRetry(string src, string dst) {
        for (int attempt = 0; attempt < 10; attempt++) {
            try {
                File.Copy(src, dst, true);
                return;
            } catch (IOException) {
                if (attempt >= 9) throw;
                Thread.Sleep(250);
            } catch (UnauthorizedAccessException) {
                if (attempt >= 9) throw;
                Thread.Sleep(250);
            }
        }
    }

    static void Main(string[] args) {
        string programData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
        string installDir = Path.Combine(programData, AppName);
        string installedExe = Path.Combine(installDir, AppName + ".exe");
        string installedScript = Path.Combine(installDir, ScriptName);
        string selfExe = Assembly.GetExecutingAssembly().Location;

        bool runningFromInstall = string.Equals(
            Path.GetFullPath(selfExe),
            Path.GetFullPath(installedExe),
            StringComparison.OrdinalIgnoreCase
        );

        if (!runningFromInstall) {
            Directory.CreateDirectory(installDir);
            StopRunningTray();
            CopyWithRetry(selfExe, installedExe);
            ExtractEmbeddedScript(installedScript);
            RegisterStartup(installedExe);
            CleanupLegacyFolders(installDir);

            Process.Start(new ProcessStartInfo {
                FileName = installedExe,
                WorkingDirectory = installDir,
                UseShellExecute = true
            });
            return;
        }

        if (!File.Exists(installedScript)) {
            ExtractEmbeddedScript(installedScript);
        }
        RegisterStartup(installedExe);
        StopRunningTray();

        var psi = new ProcessStartInfo {
            FileName = "powershell.exe",
            Arguments = "-NoProfile -ExecutionPolicy Bypass -STA -WindowStyle Hidden -File \"" + installedScript + "\"",
            WorkingDirectory = installDir,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden
        };
        Process.Start(psi);
    }
}
'@

    Set-Content -LiteralPath $csPath -Value $csCode -Encoding UTF8

    & $csc /nologo /target:winexe /optimize+ "/r:System.Management.dll" "/win32icon:$icoPath" "/resource:$trayScript,smarthome_tray.ps1" "/out:$OutPath" $csPath
    if ($LASTEXITCODE -ne 0) {
        throw "csc.exe failed with exit code $LASTEXITCODE"
    }

    Write-Output "Built standalone executable: $OutPath"
} finally {
    Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
