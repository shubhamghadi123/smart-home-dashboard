param(
    [string]$Url = ""
)

$ErrorActionPreference = "Stop"

if ([System.Threading.Thread]::CurrentThread.ApartmentState -ne [System.Threading.ApartmentState]::STA) {
    $argsList = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-STA", "-WindowStyle", "Hidden", "-File", $PSCommandPath)
    if ($Url) { $argsList += @("-Url", $Url) }
    Start-Process -FilePath "powershell.exe" -ArgumentList $argsList
    exit 0
}

Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

[System.Windows.Forms.Application]::EnableVisualStyles()

$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, "Local\SmartHomeDashboardTray", [ref]$createdNew)
if (-not $createdNew) {
    $mutex.Dispose()
    exit 0
}

function New-SmartHomeIcon {
    $bmp = New-Object System.Drawing.Bitmap(32, 32)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias

    $bgBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 243, 212, 124))
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $r = 7
    $d = $r * 2
    $path.AddArc(1, 1, $d, $d, 180, 90)
    $path.AddArc(31 - $d, 1, $d, $d, 270, 90)
    $path.AddArc(31 - $d, 31 - $d, $d, $d, 0, 90)
    $path.AddArc(1, 31 - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    $g.FillPath($bgBrush, $path)

    $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(255, 35, 44, 38), 2.4)
    $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round

    $house = [System.Drawing.PointF[]]@(
        (New-Object System.Drawing.PointF(5.5, 14.5)),
        (New-Object System.Drawing.PointF(16.0, 6.0)),
        (New-Object System.Drawing.PointF(26.5, 14.5)),
        (New-Object System.Drawing.PointF(26.5, 25.5)),
        (New-Object System.Drawing.PointF(5.5, 25.5))
    )
    $g.DrawPolygon($pen, $house)
    $g.DrawLine($pen, 12.0, 25.5, 12.0, 18.0)
    $g.DrawLine($pen, 16.0, 25.5, 16.0, 14.5)
    $g.DrawLine($pen, 20.0, 25.5, 20.0, 19.5)

    $pen.Dispose()
    $path.Dispose()
    $bgBrush.Dispose()
    $g.Dispose()

    $hIcon = $bmp.GetHicon()
    $icon = [System.Drawing.Icon]::FromHandle($hIcon)
    $bmp.Dispose()
    return $icon
}

function Invoke-JsonRequest {
    param(
        [string]$RequestUrl,
        [string]$Method = "GET",
        [object]$Body = $null,
        [int]$TimeoutMs = 1500
    )
    $req = [System.Net.HttpWebRequest]::Create($RequestUrl)
    $req.Method = $Method
    $req.Timeout = $TimeoutMs
    $req.ReadWriteTimeout = $TimeoutMs
    $req.KeepAlive = $false
    if ($null -ne $Body) {
        $json = $Body | ConvertTo-Json -Compress
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
        $req.ContentType = "application/json"
        $req.ContentLength = $bytes.Length
        $reqStream = $req.GetRequestStream()
        try {
            $reqStream.Write($bytes, 0, $bytes.Length)
        } finally {
            $reqStream.Close()
        }
    }
    $resp = $req.GetResponse()
    try {
        $reader = New-Object System.IO.StreamReader($resp.GetResponseStream(), [System.Text.Encoding]::UTF8)
        try {
            $text = $reader.ReadToEnd()
            if ([string]::IsNullOrWhiteSpace($text)) { return $null }
            return $text | ConvertFrom-Json
        } finally {
            $reader.Close()
        }
    } finally {
        $resp.Close()
    }
}

$script:LastGoodUrl = ""

function Get-DashboardTarget {
    if (-not [string]::IsNullOrWhiteSpace($Url)) {
        $custom = $Url.TrimEnd("/")
        try {
            $st = Invoke-JsonRequest -RequestUrl "$custom/api/state" -TimeoutMs 1000
            return @{ Url = $custom; State = $st }
        } catch {
            return @{ Url = $custom; State = $null }
        }
    }

    $candidates = @("http://localhost:9001", "http://localhost:8080", "http://192.168.0.101:9001")
    if ($script:LastGoodUrl -and ($candidates -contains $script:LastGoodUrl)) {
        $candidates = @($script:LastGoodUrl) + ($candidates | Where-Object { $_ -ne $script:LastGoodUrl })
    }

    foreach ($base in $candidates) {
        try {
            $st = Invoke-JsonRequest -RequestUrl "$base/api/state" -TimeoutMs 650
            if ($null -ne $st) {
                $script:LastGoodUrl = $base
                return @{ Url = $base; State = $st }
            }
        } catch {
        }
    }

    $fallback = if ($script:LastGoodUrl) { $script:LastGoodUrl } else { "http://localhost:9001" }
    return @{ Url = $fallback; State = $null }
}

function Find-AppBrowser {
    $candidates = @(
        (Join-Path $env:ProgramFiles "Google\Chrome\Application\chrome.exe"),
        (Join-Path ${env:ProgramFiles(x86)} "Google\Chrome\Application\chrome.exe"),
        (Join-Path $env:LocalAppData "Google\Chrome\Application\chrome.exe"),
        (Join-Path ${env:ProgramFiles(x86)} "Microsoft\Edge\Application\msedge.exe"),
        (Join-Path $env:ProgramFiles "Microsoft\Edge\Application\msedge.exe")
    )
    foreach ($exe in $candidates) {
        if ($exe -and (Test-Path -LiteralPath $exe)) {
            return $exe
        }
    }
    foreach ($cmdName in @("chrome.exe", "msedge.exe")) {
        $cmd = Get-Command $cmdName -ErrorAction SilentlyContinue
        if ($cmd -and $cmd.Source) {
            return $cmd.Source
        }
    }
    return $null
}

function Open-Dashboard {
    param([string]$Hash = "")
    $targetInfo = Get-DashboardTarget
    $fullUrl = $targetInfo.Url + $Hash
    $browser = Find-AppBrowser
    if ($browser) {
        Start-Process -FilePath $browser -ArgumentList "--app=$fullUrl"
    } else {
        Start-Process -FilePath $fullUrl
    }
}

$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="SmartHome"
        Width="376"
        SizeToContent="Height"
        WindowStyle="None"
        AllowsTransparency="True"
        Background="Transparent"
        ResizeMode="NoResize"
        ShowInTaskbar="False"
        Topmost="True">
    <Window.Resources>
        <SolidColorBrush x:Key="PaperBrush" Color="#191e1b"/>
        <SolidColorBrush x:Key="SheetBrush" Color="#222923"/>
        <SolidColorBrush x:Key="SoftBrush" Color="#303a31"/>
        <SolidColorBrush x:Key="LineBrush" Color="#414c41"/>
        <SolidColorBrush x:Key="InkBrush" Color="#eff1e7"/>
        <SolidColorBrush x:Key="MuteBrush" Color="#b4c1b3"/>
        <SolidColorBrush x:Key="SunBrush" Color="#f3d47c"/>
        <SolidColorBrush x:Key="LeafBrush" Color="#a7c6a8"/>
        <SolidColorBrush x:Key="PowerInkBrush" Color="#302c1f"/>

        <Style x:Key="PillSwitchStyle" TargetType="CheckBox">
            <Setter Property="Cursor" Value="Hand"/>
            <Setter Property="Focusable" Value="True"/>
            <Setter Property="Template">
                <Setter.Value>
                    <ControlTemplate TargetType="CheckBox">
                        <Border x:Name="Track" Width="44" Height="26" CornerRadius="13"
                                Background="#455046" BorderBrush="#667367" BorderThickness="1">
                            <Border x:Name="Thumb" Width="20" Height="20" CornerRadius="10"
                                    Background="#eff1e7" HorizontalAlignment="Left" Margin="2,0,0,0"/>
                        </Border>
                        <ControlTemplate.Triggers>
                            <Trigger Property="IsChecked" Value="True">
                                <Setter TargetName="Track" Property="Background" Value="#455f49"/>
                                <Setter TargetName="Track" Property="BorderBrush" Value="#455f49"/>
                                <Setter TargetName="Thumb" Property="Background" Value="#f8dc89"/>
                                <Setter TargetName="Thumb" Property="Margin" Value="20,0,0,0"/>
                            </Trigger>
                            <Trigger Property="IsEnabled" Value="False">
                                <Setter TargetName="Track" Property="Opacity" Value="0.45"/>
                                <Setter TargetName="Track" Property="Background" Value="Transparent"/>
                            </Trigger>
                        </ControlTemplate.Triggers>
                    </ControlTemplate>
                </Setter.Value>
            </Setter>
        </Style>

        <Style x:Key="BrightnessSliderStyle" TargetType="Slider">
            <Setter Property="Minimum" Value="10"/>
            <Setter Property="Maximum" Value="100"/>
            <Setter Property="IsMoveToPointEnabled" Value="True"/>
            <Setter Property="Height" Value="26"/>
            <Setter Property="Cursor" Value="Hand"/>
            <Setter Property="Template">
                <Setter.Value>
                    <ControlTemplate TargetType="Slider">
                        <Grid VerticalAlignment="Center">
                            <Track x:Name="PART_Track">
                                <Track.DecreaseRepeatButton>
                                    <RepeatButton Command="Slider.DecreaseLarge" IsTabStop="False">
                                        <RepeatButton.Template>
                                            <ControlTemplate TargetType="RepeatButton">
                                                <Border Height="8" CornerRadius="4,0,0,4" Background="#a7c6a8"/>
                                            </ControlTemplate>
                                        </RepeatButton.Template>
                                    </RepeatButton>
                                </Track.DecreaseRepeatButton>
                                <Track.IncreaseRepeatButton>
                                    <RepeatButton Command="Slider.IncreaseLarge" IsTabStop="False">
                                        <RepeatButton.Template>
                                            <ControlTemplate TargetType="RepeatButton">
                                                <Border Height="8" CornerRadius="0,4,4,0" Background="#414c41"/>
                                            </ControlTemplate>
                                        </RepeatButton.Template>
                                    </RepeatButton>
                                </Track.IncreaseRepeatButton>
                                <Track.Thumb>
                                    <Thumb>
                                        <Thumb.Template>
                                            <ControlTemplate TargetType="Thumb">
                                                <Ellipse Width="20" Height="20" Fill="#222923" Stroke="#a7c6a8" StrokeThickness="2.5"/>
                                            </ControlTemplate>
                                        </Thumb.Template>
                                    </Thumb>
                                </Track.Thumb>
                            </Track>
                        </Grid>
                        <ControlTemplate.Triggers>
                            <Trigger Property="IsEnabled" Value="False">
                                <Setter Property="Opacity" Value="0.45"/>
                            </Trigger>
                        </ControlTemplate.Triggers>
                    </ControlTemplate>
                </Setter.Value>
            </Setter>
        </Style>

        <Style x:Key="SmallBtnStyle" TargetType="Button">
            <Setter Property="Background" Value="#303a31"/>
            <Setter Property="Foreground" Value="#eff1e7"/>
            <Setter Property="BorderBrush" Value="#414c41"/>
            <Setter Property="BorderThickness" Value="1"/>
            <Setter Property="Padding" Value="10,4"/>
            <Setter Property="FontSize" Value="12"/>
            <Setter Property="FontWeight" Value="SemiBold"/>
            <Setter Property="Cursor" Value="Hand"/>
            <Setter Property="Template">
                <Setter.Value>
                    <ControlTemplate TargetType="Button">
                        <Border x:Name="Bd" Background="{TemplateBinding Background}"
                                BorderBrush="{TemplateBinding BorderBrush}"
                                BorderThickness="{TemplateBinding BorderThickness}"
                                CornerRadius="7" Padding="{TemplateBinding Padding}">
                            <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
                        </Border>
                        <ControlTemplate.Triggers>
                            <Trigger Property="IsMouseOver" Value="True">
                                <Setter TargetName="Bd" Property="Background" Value="#3d493e"/>
                            </Trigger>
                            <Trigger Property="IsEnabled" Value="False">
                                <Setter TargetName="Bd" Property="Opacity" Value="0.45"/>
                            </Trigger>
                        </ControlTemplate.Triggers>
                    </ControlTemplate>
                </Setter.Value>
            </Setter>
        </Style>

        <Style x:Key="DangerBtnStyle" TargetType="Button" BasedOn="{StaticResource SmallBtnStyle}">
            <Setter Property="Background" Value="#963b2a"/>
            <Setter Property="BorderBrush" Value="#963b2a"/>
            <Setter Property="Foreground" Value="#ffffff"/>
        </Style>

        <Style x:Key="AcStepBtnStyle" TargetType="Button">
            <Setter Property="Width" Value="28"/>
            <Setter Property="Height" Value="28"/>
            <Setter Property="Background" Value="#303a31"/>
            <Setter Property="Foreground" Value="#eff1e7"/>
            <Setter Property="BorderBrush" Value="#414c41"/>
            <Setter Property="BorderThickness" Value="1"/>
            <Setter Property="FontSize" Value="15"/>
            <Setter Property="FontWeight" Value="Bold"/>
            <Setter Property="Cursor" Value="Hand"/>
            <Setter Property="Template">
                <Setter.Value>
                    <ControlTemplate TargetType="Button">
                        <Border x:Name="Bd" Background="{TemplateBinding Background}"
                                BorderBrush="{TemplateBinding BorderBrush}"
                                BorderThickness="{TemplateBinding BorderThickness}"
                                CornerRadius="8">
                            <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
                        </Border>
                        <ControlTemplate.Triggers>
                            <Trigger Property="IsMouseOver" Value="True">
                                <Setter TargetName="Bd" Property="Background" Value="#3d493e"/>
                            </Trigger>
                            <Trigger Property="IsEnabled" Value="False">
                                <Setter TargetName="Bd" Property="Opacity" Value="0.45"/>
                            </Trigger>
                        </ControlTemplate.Triggers>
                    </ControlTemplate>
                </Setter.Value>
            </Setter>
        </Style>

        <Style x:Key="TonnageBtnStyle" TargetType="Button">
            <Setter Property="Background" Value="#303a31"/>
            <Setter Property="Foreground" Value="#b4c1b3"/>
            <Setter Property="BorderBrush" Value="#414c41"/>
            <Setter Property="BorderThickness" Value="1"/>
            <Setter Property="Padding" Value="0,5"/>
            <Setter Property="Margin" Value="2,0"/>
            <Setter Property="FontSize" Value="11"/>
            <Setter Property="FontWeight" Value="SemiBold"/>
            <Setter Property="Cursor" Value="Hand"/>
            <Setter Property="Template">
                <Setter.Value>
                    <ControlTemplate TargetType="Button">
                        <Border x:Name="Bd" Background="{TemplateBinding Background}"
                                BorderBrush="{TemplateBinding BorderBrush}"
                                BorderThickness="{TemplateBinding BorderThickness}"
                                CornerRadius="7" Padding="{TemplateBinding Padding}">
                            <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
                        </Border>
                        <ControlTemplate.Triggers>
                            <Trigger Property="IsMouseOver" Value="True">
                                <Setter TargetName="Bd" Property="Background" Value="#3d493e"/>
                            </Trigger>
                            <Trigger Property="IsEnabled" Value="False">
                                <Setter TargetName="Bd" Property="Opacity" Value="0.45"/>
                            </Trigger>
                        </ControlTemplate.Triggers>
                    </ControlTemplate>
                </Setter.Value>
            </Setter>
        </Style>
    </Window.Resources>

    <Border Background="{StaticResource PaperBrush}" BorderBrush="{StaticResource LineBrush}"
            BorderThickness="1" CornerRadius="14" Padding="14">
        <StackPanel>
            <!-- Header -->
            <Grid Margin="2,0,2,10">
                <Grid.ColumnDefinitions>
                    <ColumnDefinition Width="Auto"/>
                    <ColumnDefinition Width="*"/>
                    <ColumnDefinition Width="Auto"/>
                    <ColumnDefinition Width="Auto"/>
                </Grid.ColumnDefinitions>
                <Border Width="28" Height="28" CornerRadius="8" Background="{StaticResource SunBrush}" Margin="0,0,9,0">
                    <Viewbox Width="18" Height="18">
                        <Canvas Width="24" Height="24">
                            <Path Data="M3,10 L12,3 L21,10 L21,20 L3,20 Z M8,20 L8,14 M12,20 L12,11 M16,20 L16,15"
                                  Stroke="#232c26" StrokeThickness="2" StrokeStartLineCap="Round" StrokeEndLineCap="Round" StrokeLineJoin="Round"/>
                        </Canvas>
                    </Viewbox>
                </Border>
                <StackPanel Grid.Column="1" VerticalAlignment="Center">
                    <TextBlock Text="SmartHome" Foreground="{StaticResource InkBrush}" FontSize="15" FontWeight="Bold"/>
                    <TextBlock x:Name="HeaderSummary" Text="Connecting..." Foreground="{StaticResource MuteBrush}" FontSize="11"/>
                </StackPanel>
                <Border Grid.Column="2" Background="#debf72" CornerRadius="7" Padding="9,4" Margin="0,0,8,0" VerticalAlignment="Center">
                    <TextBlock x:Name="TotalWattsText" Text="— W" Foreground="{StaticResource PowerInkBrush}" FontSize="12.5" FontWeight="Bold"/>
                </Border>
                <Button x:Name="OpenAppBtn" Grid.Column="3" Content="Open" Style="{StaticResource SmallBtnStyle}" VerticalAlignment="Center"/>
            </Grid>

            <!-- Offline / Error Banner -->
            <Border x:Name="OfflineBanner" Visibility="Collapsed" Background="#49312c" BorderBrush="#963b2a"
                    BorderThickness="1" CornerRadius="9" Padding="10,8" Margin="0,0,0,10">
                <TextBlock x:Name="OfflineText" Text="Server offline." Foreground="#f3a699" FontSize="12" TextWrapping="Wrap"/>
            </Border>

            <!-- Lights Card -->
            <Border x:Name="LightsCard" Background="{StaticResource SheetBrush}" BorderBrush="{StaticResource LineBrush}"
                    BorderThickness="1" CornerRadius="11" Padding="12,10" Margin="0,0,0,10">
                <StackPanel>
                    <Grid Margin="0,0,0,8">
                        <Grid.ColumnDefinitions>
                            <ColumnDefinition Width="*"/>
                            <ColumnDefinition Width="Auto"/>
                            <ColumnDefinition Width="Auto"/>
                        </Grid.ColumnDefinitions>
                        <TextBlock Text="Lights" Foreground="{StaticResource InkBrush}" FontSize="13.5" FontWeight="SemiBold" VerticalAlignment="Center"/>
                        <Button x:Name="AllOnBtn" Grid.Column="1" Content="All on" Style="{StaticResource SmallBtnStyle}" Margin="0,0,6,0"/>
                        <Button x:Name="AllOffBtn" Grid.Column="2" Content="All off" Style="{StaticResource SmallBtnStyle}"/>
                    </Grid>
                    <StackPanel x:Name="LightsHost"/>
                </StackPanel>
            </Border>

            <!-- Voltas AC Card -->
            <Border x:Name="AcCard" Visibility="Collapsed" Background="{StaticResource SheetBrush}" BorderBrush="{StaticResource LineBrush}"
                    BorderThickness="1" CornerRadius="11" Padding="12,10" Margin="0,0,0,10">
                <StackPanel>
                    <Grid>
                        <Grid.ColumnDefinitions>
                            <ColumnDefinition Width="*"/>
                            <ColumnDefinition Width="Auto"/>
                        </Grid.ColumnDefinitions>
                        <StackPanel>
                            <TextBlock x:Name="AcNameText" Text="Voltas AC" Foreground="{StaticResource InkBrush}" FontSize="13.5" FontWeight="SemiBold"/>
                            <TextBlock x:Name="AcStatusText" Text="Waiting..." Foreground="{StaticResource MuteBrush}" FontSize="11.5"/>
                        </StackPanel>
                        <CheckBox x:Name="AcPowerToggle" Grid.Column="1" Style="{StaticResource PillSwitchStyle}" VerticalAlignment="Center"/>
                    </Grid>

                    <StackPanel x:Name="AcControlsHost" Margin="0,6,0,0">
                        <Grid>
                            <Grid.ColumnDefinitions>
                                <ColumnDefinition Width="Auto"/>
                                <ColumnDefinition Width="*"/>
                                <ColumnDefinition Width="Auto"/>
                            </Grid.ColumnDefinitions>
                            <Button x:Name="AcTempDownBtn" Grid.Column="0" Content="&#x2212;" Style="{StaticResource AcStepBtnStyle}" VerticalAlignment="Center"/>
                            <Canvas x:Name="AcDialCanvas" Grid.Column="1" Width="200" Height="124" Background="Transparent" Cursor="Hand" HorizontalAlignment="Center">
                                <Path x:Name="AcTrackArc" Stroke="#414c41" StrokeThickness="10" StrokeStartLineCap="Round" StrokeEndLineCap="Round"/>
                                <Path x:Name="AcActiveArc" Stroke="#a7c6a8" StrokeThickness="10" StrokeStartLineCap="Round" StrokeEndLineCap="Round"/>
                                <Ellipse x:Name="AcKnob" Width="22" Height="22" Fill="#222923" Stroke="#a7c6a8" StrokeThickness="3"/>
                                <StackPanel Canvas.Left="40" Canvas.Top="44" Width="120" IsHitTestVisible="False">
                                    <TextBlock x:Name="AcTempText" Text="24&#x00B0;C" Foreground="{StaticResource InkBrush}" FontSize="23" FontWeight="Bold" HorizontalAlignment="Center"/>
                                    <TextBlock x:Name="AcRoomText" Text="Room &#x2014;&#x00B0;C" Foreground="{StaticResource MuteBrush}" FontSize="10.5" HorizontalAlignment="Center"/>
                                </StackPanel>
                                <TextBlock Text="16&#x00B0;" Canvas.Left="30" Canvas.Top="106" FontSize="10.5" FontWeight="SemiBold" Foreground="{StaticResource MuteBrush}" IsHitTestVisible="False"/>
                                <TextBlock Text="30&#x00B0;" Canvas.Left="150" Canvas.Top="106" FontSize="10.5" FontWeight="SemiBold" Foreground="{StaticResource MuteBrush}" IsHitTestVisible="False"/>
                            </Canvas>
                            <Button x:Name="AcTempUpBtn" Grid.Column="2" Content="+" Style="{StaticResource AcStepBtnStyle}" VerticalAlignment="Center"/>
                        </Grid>

                        <TextBlock Text="Tonnage" Foreground="{StaticResource MuteBrush}" FontSize="11" Margin="2,4,0,4"/>
                        <UniformGrid x:Name="AcTonnageGrid" Columns="6" Margin="-2,0,-2,0"/>
                    </StackPanel>
                </StackPanel>
            </Border>

            <!-- Sockets Card -->
            <Border x:Name="PlugsCard" Background="{StaticResource SheetBrush}" BorderBrush="{StaticResource LineBrush}"
                    BorderThickness="1" CornerRadius="11" Padding="12,10" Margin="0,0,0,10">
                <StackPanel>
                    <TextBlock Text="Sockets" Foreground="{StaticResource InkBrush}" FontSize="13.5" FontWeight="SemiBold" Margin="0,0,0,6"/>
                    <StackPanel x:Name="PlugsHost"/>
                    <!-- Inline Turn-Off Confirmation -->
                    <Border x:Name="ConfirmBar" Visibility="Collapsed" Background="{StaticResource SoftBrush}"
                            BorderBrush="{StaticResource LineBrush}" BorderThickness="1" CornerRadius="8" Padding="10,8" Margin="0,8,0,0">
                        <Grid>
                            <Grid.ColumnDefinitions>
                                <ColumnDefinition Width="*"/>
                                <ColumnDefinition Width="Auto"/>
                                <ColumnDefinition Width="Auto"/>
                            </Grid.ColumnDefinitions>
                            <TextBlock x:Name="ConfirmText" Text="Turn off socket?" Foreground="{StaticResource InkBrush}"
                                       FontSize="12" VerticalAlignment="Center" TextWrapping="Wrap" Margin="0,0,8,0"/>
                            <Button x:Name="ConfirmCancelBtn" Grid.Column="1" Content="Cancel" Style="{StaticResource SmallBtnStyle}" Margin="0,0,6,0"/>
                            <Button x:Name="ConfirmOffBtn" Grid.Column="2" Content="Turn off" Style="{StaticResource DangerBtnStyle}"/>
                        </Grid>
                    </Border>
                </StackPanel>
            </Border>

            <!-- AC Meter Row -->
            <Border x:Name="MeterCard" Background="{StaticResource SheetBrush}" BorderBrush="{StaticResource LineBrush}"
                    BorderThickness="1" CornerRadius="11" Padding="12,9" Cursor="Hand">
                <Grid>
                    <Grid.ColumnDefinitions>
                        <ColumnDefinition Width="*"/>
                        <ColumnDefinition Width="Auto"/>
                    </Grid.ColumnDefinitions>
                    <StackPanel>
                        <TextBlock x:Name="MeterNameText" Text="AC Meter" Foreground="{StaticResource InkBrush}" FontSize="13" FontWeight="SemiBold"/>
                        <TextBlock x:Name="MeterStatusText" Text="Waiting..." Foreground="{StaticResource MuteBrush}" FontSize="11.5"/>
                    </StackPanel>
                    <TextBlock x:Name="MeterWattsText" Grid.Column="1" Text="— W" Foreground="{StaticResource SunBrush}"
                               FontSize="14" FontWeight="Bold" VerticalAlignment="Center"/>
                </Grid>
            </Border>
        </StackPanel>
    </Border>
</Window>
'@

$window = [System.Windows.Markup.XamlReader]::Parse($xaml)
$HeaderSummary   = $window.FindName("HeaderSummary")
$TotalWattsText  = $window.FindName("TotalWattsText")
$OpenAppBtn      = $window.FindName("OpenAppBtn")
$OfflineBanner   = $window.FindName("OfflineBanner")
$OfflineText     = $window.FindName("OfflineText")
$LightsCard      = $window.FindName("LightsCard")
$AllOnBtn        = $window.FindName("AllOnBtn")
$AllOffBtn       = $window.FindName("AllOffBtn")
$LightsHost      = $window.FindName("LightsHost")
$AcCard          = $window.FindName("AcCard")
$AcNameText      = $window.FindName("AcNameText")
$AcStatusText    = $window.FindName("AcStatusText")
$AcPowerToggle   = $window.FindName("AcPowerToggle")
$AcControlsHost  = $window.FindName("AcControlsHost")
$AcTempDownBtn   = $window.FindName("AcTempDownBtn")
$AcTempUpBtn     = $window.FindName("AcTempUpBtn")
$AcDialCanvas    = $window.FindName("AcDialCanvas")
$AcTrackArc      = $window.FindName("AcTrackArc")
$AcActiveArc     = $window.FindName("AcActiveArc")
$AcKnob          = $window.FindName("AcKnob")
$AcTempText      = $window.FindName("AcTempText")
$AcRoomText      = $window.FindName("AcRoomText")
$AcTonnageGrid   = $window.FindName("AcTonnageGrid")
$PlugsCard       = $window.FindName("PlugsCard")
$PlugsHost       = $window.FindName("PlugsHost")
$ConfirmBar      = $window.FindName("ConfirmBar")
$ConfirmText     = $window.FindName("ConfirmText")
$ConfirmCancelBtn = $window.FindName("ConfirmCancelBtn")
$ConfirmOffBtn   = $window.FindName("ConfirmOffBtn")
$MeterCard       = $window.FindName("MeterCard")
$MeterNameText   = $window.FindName("MeterNameText")
$MeterStatusText = $window.FindName("MeterStatusText")
$MeterWattsText  = $window.FindName("MeterWattsText")

$pillStyle     = $window.Resources["PillSwitchStyle"]
$sliderStyle   = $window.Resources["BrightnessSliderStyle"]
$tonnageStyle  = $window.Resources["TonnageBtnStyle"]
$inkBrush      = $window.Resources["InkBrush"]
$muteBrush     = $window.Resources["MuteBrush"]
$leafBrush     = $window.Resources["LeafBrush"]
$lineBrush     = $window.Resources["LineBrush"]
$sunBrush      = $window.Resources["SunBrush"]
$tonActiveBg   = New-Object System.Windows.Media.SolidColorBrush([System.Windows.Media.ColorConverter]::ConvertFromString("#354538"))
$tonIdleBg     = New-Object System.Windows.Media.SolidColorBrush([System.Windows.Media.ColorConverter]::ConvertFromString("#303a31"))
$acDimArcBrush = New-Object System.Windows.Media.SolidColorBrush([System.Windows.Media.ColorConverter]::ConvertFromString("#5a675c"))

$script:ActiveBaseUrl      = "http://localhost:9001"
$script:DeviceSignature    = ""
$script:LightRows          = @()
$script:PlugRows           = @()
$script:DraggingLightId    = $null
$script:PendingBrightness  = @{}
$script:ConfirmPlugIndex   = $null
$script:LastHiddenAt       = [DateTime]::MinValue
$script:AcUpdating         = $false
$script:AcOnline           = $false
$script:AcPower            = $false
$script:AcTemp             = 24
$script:DraggingAcTemp     = $false
$script:PendingAcTemp      = $null
$script:AcTonnageButtons   = @()
$script:GeyserOnSince      = $null
$script:GeyserLastAlert    = $null
$script:GeyserRepeatMinutes = 5

function Show-TrayNotification {
    param(
        [string]$Title,
        [string]$Message
    )
    if ($null -ne $notifyIcon) {
        $notifyIcon.ShowBalloonTip(8000, $Title, $Message, [System.Windows.Forms.ToolTipIcon]::Warning)
    }
}

function Update-GeyserAlert {
    param([object]$State)
    if ($null -eq $State) { return }
    $plugs = if ($null -ne $State.plugs) { @($State.plugs) } elseif ($null -ne $State.plug -and $State.plug.name) { @($State.plug) } else { @() }
    $geyser = $null
    foreach ($p in $plugs) {
        if ($p -and ([string]$p.name -like "*geyser*")) {
            $geyser = $p
            break
        }
    }
    if ($null -eq $geyser -or $geyser.online -ne $true) { return }

    if ($geyser.on -eq $true) {
        $now = [DateTime]::UtcNow
        $watts = if ($null -ne $geyser.power) { " ($([Math]::Round([double]$geyser.power)) W)" } else { "" }
        if ($null -eq $script:GeyserOnSince) {
            $script:GeyserOnSince = $now
            $script:GeyserLastAlert = $now
            Show-TrayNotification -Title "Geyser is ON" -Message "Your geyser is ON$watts."
        } elseif (($now - $script:GeyserLastAlert).TotalMinutes -ge $script:GeyserRepeatMinutes) {
            $script:GeyserLastAlert = $now
            $mins = [Math]::Max(1, [int][Math]::Round(($now - $script:GeyserOnSince).TotalMinutes))
            Show-TrayNotification -Title "Geyser is still ON" -Message "Your geyser has been ON for $mins min$watts."
        }
    } else {
        $script:GeyserOnSince = $null
        $script:GeyserLastAlert = $null
    }
}

function Format-ShortCountdown {
    param([int]$Secs)
    if ($Secs -le 0) { return "" }
    if ($Secs -lt 60) { return "<1m left" }
    $h = [Math]::Floor($Secs / 3600)
    $m = [Math]::Ceiling(($Secs % 3600) / 60)
    if ($m -eq 60) { return "$($h + 1)h left" }
    if ($h -gt 0) { return "${h}h ${m}m left" }
    return "${m}m left"
}

function Send-Control {
    param(
        [string]$Target,
        [hashtable]$Action,
        [string]$Label
    )
    try {
        $null = Invoke-JsonRequest -RequestUrl "$($script:ActiveBaseUrl)/api/control" -Method "POST" -Body @{
            target = $Target
            action = $Action
        } -TimeoutMs 3500
        $OfflineBanner.Visibility = [System.Windows.Visibility]::Collapsed
        return $true
    } catch {
        $OfflineText.Text = "Could not update ${Label}: $($_.Exception.Message)"
        $OfflineBanner.Visibility = [System.Windows.Visibility]::Visible
        return $false
    }
}

$brightnessTimer = New-Object System.Windows.Threading.DispatcherTimer
$brightnessTimer.Interval = [TimeSpan]::FromMilliseconds(120)

function Flush-Brightness {
    $brightnessTimer.Stop()
    if ($script:PendingBrightness.Count -eq 0) { return }
    $items = @()
    foreach ($k in @($script:PendingBrightness.Keys)) {
        $items += @{ Id = $k; Value = [int]$script:PendingBrightness[$k] }
    }
    $script:PendingBrightness.Clear()
    foreach ($entry in $items) {
        $null = Send-Control -Target "light:$($entry.Id)" -Action @{ dimming = $entry.Value } -Label "Light"
    }
    Refresh-Flyout
}

$brightnessTimer.add_Tick({ Flush-Brightness })

function New-ArcGeometry {
    param(
        [double]$CenterX,
        [double]$CenterY,
        [double]$Radius,
        [double]$StartDeg,
        [double]$EndDeg
    )
    $startRad = $StartDeg * [Math]::PI / 180.0
    $endRad = $EndDeg * [Math]::PI / 180.0
    $p0 = New-Object System.Windows.Point(($CenterX + $Radius * [Math]::Cos($startRad)), ($CenterY + $Radius * [Math]::Sin($startRad)))
    $p1 = New-Object System.Windows.Point(($CenterX + $Radius * [Math]::Cos($endRad)), ($CenterY + $Radius * [Math]::Sin($endRad)))

    $fig = New-Object System.Windows.Media.PathFigure
    $fig.StartPoint = $p0
    $fig.IsClosed = $false

    $seg = New-Object System.Windows.Media.ArcSegment
    $seg.Point = $p1
    $seg.Size = New-Object System.Windows.Size($Radius, $Radius)
    $seg.IsLargeArc = (($EndDeg - $StartDeg) -gt 180.0)
    $seg.SweepDirection = [System.Windows.Media.SweepDirection]::Clockwise
    [void]$fig.Segments.Add($seg)

    $geom = New-Object System.Windows.Media.PathGeometry
    [void]$geom.Figures.Add($fig)
    return $geom
}

$AcTrackArc.Data = New-ArcGeometry -CenterX 100 -CenterY 78 -Radius 62 -StartDeg 165 -EndDeg 375

function Update-AcDialVisual {
    param(
        [int]$Temp,
        [bool]$IsOn
    )
    $t = [Math]::Max(16, [Math]::Min(30, $Temp))
    $frac = ($t - 16) / 14.0
    $angleDeg = 165.0 + 210.0 * $frac
    $rad = $angleDeg * [Math]::PI / 180.0

    if ($frac -le 0.001) {
        $AcActiveArc.Visibility = [System.Windows.Visibility]::Collapsed
    } else {
        $AcActiveArc.Visibility = [System.Windows.Visibility]::Visible
        $AcActiveArc.Data = New-ArcGeometry -CenterX 100 -CenterY 78 -Radius 62 -StartDeg 165 -EndDeg $angleDeg
    }

    [System.Windows.Controls.Canvas]::SetLeft($AcKnob, 100.0 + 62.0 * [Math]::Cos($rad) - 11.0)
    [System.Windows.Controls.Canvas]::SetTop($AcKnob, 78.0 + 62.0 * [Math]::Sin($rad) - 11.0)

    if ($IsOn) {
        $AcActiveArc.Stroke = $leafBrush
        $AcKnob.Stroke = $leafBrush
        $AcTempText.Foreground = $inkBrush
    } else {
        $AcActiveArc.Stroke = $acDimArcBrush
        $AcKnob.Stroke = $acDimArcBrush
        $AcTempText.Foreground = $muteBrush
    }
    $AcTempText.Text = "$t°C"
}

function Get-TempFromPoint {
    param([System.Windows.Point]$Point)
    $dx = $Point.X - 100.0
    $dy = $Point.Y - 78.0
    $deg = [Math]::Atan2($dy, $dx) * (180.0 / [Math]::PI)
    if ($deg -lt 0) { $deg += 360.0 }
    if ($deg -lt 90.0) { $deg += 360.0 }
    $clamped = [Math]::Max(165.0, [Math]::Min(375.0, $deg))
    return [int][Math]::Round(16 + (($clamped - 165.0) / 210.0) * 14)
}

$acTempTimer = New-Object System.Windows.Threading.DispatcherTimer
$acTempTimer.Interval = [TimeSpan]::FromMilliseconds(150)

function Flush-AcTemp {
    $acTempTimer.Stop()
    if ($null -eq $script:PendingAcTemp) { return }
    $val = [int]$script:PendingAcTemp
    $script:PendingAcTemp = $null
    $null = Send-Control -Target "ac" -Action @{ temp = $val } -Label "AC"
    Refresh-Flyout
}

$acTempTimer.add_Tick({ Flush-AcTemp })

$tonnageClickHandler = {
    param($sender, $e)
    if (-not $script:AcOnline) { return }
    $cap = [string]$sender.Tag
    if ([string]::IsNullOrWhiteSpace($cap)) { return }
    $null = Send-Control -Target "ac" -Action @{ capacity = $cap } -Label "AC"
    Refresh-Flyout
}

foreach ($cap in @("1.6", "1.3", "1.2", "1.0", "0.7", "Off")) {
    $btn = New-Object System.Windows.Controls.Button
    $btn.Style = $tonnageStyle
    $btn.Content = if ($cap -eq "Off") { "Off" } else { "${cap}T" }
    $btn.Tag = $cap
    $btn.add_Click($tonnageClickHandler)
    [void]$AcTonnageGrid.Children.Add($btn)
    $script:AcTonnageButtons += $btn
}

Update-AcDialVisual -Temp 24 -IsOn $false

function Build-LightRows {
    param([array]$Lights)
    $LightsHost.Children.Clear()
    $script:LightRows = @()

    for ($idx = 0; $idx -lt $Lights.Count; $idx++) {
        $light = $Lights[$idx]
        $id = [int]$light.id

        $container = New-Object System.Windows.Controls.StackPanel
        if ($idx -gt 0) {
            $sep = New-Object System.Windows.Controls.Border
            $sep.Height = 1
            $sep.Background = $lineBrush
            $sep.Margin = New-Object System.Windows.Thickness(0, 8, 0, 8)
            [void]$container.Children.Add($sep)
        }

        $topGrid = New-Object System.Windows.Controls.Grid
        $col1 = New-Object System.Windows.Controls.ColumnDefinition
        $col1.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
        $col2 = New-Object System.Windows.Controls.ColumnDefinition
        $col2.Width = [System.Windows.GridLength]::Auto
        [void]$topGrid.ColumnDefinitions.Add($col1)
        [void]$topGrid.ColumnDefinitions.Add($col2)

        $textStack = New-Object System.Windows.Controls.StackPanel
        $nameBlock = New-Object System.Windows.Controls.TextBlock
        $nameBlock.Foreground = $inkBrush
        $nameBlock.FontSize = 13
        $nameBlock.FontWeight = [System.Windows.FontWeights]::SemiBold
        $statusBlock = New-Object System.Windows.Controls.TextBlock
        $statusBlock.Foreground = $muteBrush
        $statusBlock.FontSize = 11.5
        [void]$textStack.Children.Add($nameBlock)
        [void]$textStack.Children.Add($statusBlock)
        [System.Windows.Controls.Grid]::SetColumn($textStack, 0)
        [void]$topGrid.Children.Add($textStack)

        $toggle = New-Object System.Windows.Controls.CheckBox
        $toggle.Style = $pillStyle
        $toggle.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
        [System.Windows.Controls.Grid]::SetColumn($toggle, 1)
        [void]$topGrid.Children.Add($toggle)
        [void]$container.Children.Add($topGrid)

        $sliderGrid = New-Object System.Windows.Controls.Grid
        $sliderGrid.Margin = New-Object System.Windows.Thickness(0, 4, 0, 0)
        $sc1 = New-Object System.Windows.Controls.ColumnDefinition
        $sc1.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
        $sc2 = New-Object System.Windows.Controls.ColumnDefinition
        $sc2.Width = New-Object System.Windows.GridLength(38)
        [void]$sliderGrid.ColumnDefinitions.Add($sc1)
        [void]$sliderGrid.ColumnDefinitions.Add($sc2)

        $slider = New-Object System.Windows.Controls.Slider
        $slider.Style = $sliderStyle
        [System.Windows.Controls.Grid]::SetColumn($slider, 0)
        [void]$sliderGrid.Children.Add($slider)

        $pctBlock = New-Object System.Windows.Controls.TextBlock
        $pctBlock.Foreground = $muteBrush
        $pctBlock.FontSize = 11.5
        $pctBlock.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Right
        $pctBlock.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
        [System.Windows.Controls.Grid]::SetColumn($pctBlock, 1)
        [void]$sliderGrid.Children.Add($pctBlock)
        [void]$container.Children.Add($sliderGrid)

        $rowState = @{
            Id          = $id
            NameText    = $nameBlock
            StatusText  = $statusBlock
            Toggle      = $toggle
            SliderWrap  = $sliderGrid
            Slider      = $slider
            PctText     = $pctBlock
            Updating    = $false
        }
        $toggle.Tag = $rowState
        $slider.Tag = $rowState

        $toggleHandler = {
            param($sender, $e)
            $row = $sender.Tag
            if (-not $row -or $row.Updating) { return }
            $wantOn = ($row.Toggle.IsChecked -eq $true)
            $null = Send-Control -Target "light:$($row.Id)" -Action @{ state = $wantOn } -Label $row.NameText.Text
            Refresh-Flyout
        }
        $toggle.add_Checked($toggleHandler)
        $toggle.add_Unchecked($toggleHandler)

        $slider.add_PreviewMouseLeftButtonDown({
            param($sender, $e)
            $row = $sender.Tag
            if ($row) { $script:DraggingLightId = $row.Id }
        })
        $slider.add_PreviewMouseLeftButtonUp({
            param($sender, $e)
            $row = $sender.Tag
            $script:DraggingLightId = $null
            if ($row -and $script:PendingBrightness.ContainsKey($row.Id)) {
                Flush-Brightness
            }
        })
        $slider.add_LostMouseCapture({
            param($sender, $e)
            $row = $sender.Tag
            if ($row -and $script:DraggingLightId -eq $row.Id) {
                $script:DraggingLightId = $null
                if ($script:PendingBrightness.ContainsKey($row.Id)) {
                    Flush-Brightness
                }
            }
        })
        $slider.add_ValueChanged({
            param($sender, $e)
            $row = $sender.Tag
            if (-not $row -or $row.Updating) { return }
            $val = [int][Math]::Round($e.NewValue)
            $row.PctText.Text = "$val%"
            $script:PendingBrightness[$row.Id] = $val
            $brightnessTimer.Stop()
            $brightnessTimer.Start()
        })

        [void]$LightsHost.Children.Add($container)
        $script:LightRows += $rowState
    }
}

function Build-PlugRows {
    param([array]$Plugs)
    $PlugsHost.Children.Clear()
    $script:PlugRows = @()

    for ($i = 0; $i -lt $Plugs.Count; $i++) {
        $container = New-Object System.Windows.Controls.StackPanel
        if ($i -gt 0) {
            $sep = New-Object System.Windows.Controls.Border
            $sep.Height = 1
            $sep.Background = $lineBrush
            $sep.Margin = New-Object System.Windows.Thickness(0, 8, 0, 8)
            [void]$container.Children.Add($sep)
        }

        $grid = New-Object System.Windows.Controls.Grid
        $col1 = New-Object System.Windows.Controls.ColumnDefinition
        $col1.Width = New-Object System.Windows.GridLength(1, [System.Windows.GridUnitType]::Star)
        $col2 = New-Object System.Windows.Controls.ColumnDefinition
        $col2.Width = [System.Windows.GridLength]::Auto
        $col3 = New-Object System.Windows.Controls.ColumnDefinition
        $col3.Width = [System.Windows.GridLength]::Auto
        [void]$grid.ColumnDefinitions.Add($col1)
        [void]$grid.ColumnDefinitions.Add($col2)
        [void]$grid.ColumnDefinitions.Add($col3)

        $textStack = New-Object System.Windows.Controls.StackPanel
        $nameBlock = New-Object System.Windows.Controls.TextBlock
        $nameBlock.Foreground = $inkBrush
        $nameBlock.FontSize = 13
        $nameBlock.FontWeight = [System.Windows.FontWeights]::SemiBold
        $statusBlock = New-Object System.Windows.Controls.TextBlock
        $statusBlock.Foreground = $muteBrush
        $statusBlock.FontSize = 11.5
        [void]$textStack.Children.Add($nameBlock)
        [void]$textStack.Children.Add($statusBlock)
        [System.Windows.Controls.Grid]::SetColumn($textStack, 0)
        [void]$grid.Children.Add($textStack)

        $wattsBlock = New-Object System.Windows.Controls.TextBlock
        $wattsBlock.Foreground = $sunBrush
        $wattsBlock.FontSize = 13.5
        $wattsBlock.FontWeight = [System.Windows.FontWeights]::Bold
        $wattsBlock.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
        $wattsBlock.Margin = New-Object System.Windows.Thickness(0, 0, 12, 0)
        [System.Windows.Controls.Grid]::SetColumn($wattsBlock, 1)
        [void]$grid.Children.Add($wattsBlock)

        $toggle = New-Object System.Windows.Controls.CheckBox
        $toggle.Style = $pillStyle
        $toggle.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
        [System.Windows.Controls.Grid]::SetColumn($toggle, 2)
        [void]$grid.Children.Add($toggle)

        [void]$container.Children.Add($grid)

        $rowState = @{
            Index      = $i
            NameText   = $nameBlock
            StatusText = $statusBlock
            WattsText  = $wattsBlock
            Toggle     = $toggle
            Updating   = $false
        }
        $toggle.Tag = $rowState

        $toggle.add_Checked({
            param($sender, $e)
            $row = $sender.Tag
            if (-not $row -or $row.Updating) { return }
            $ConfirmBar.Visibility = [System.Windows.Visibility]::Collapsed
            $null = Send-Control -Target "plug:$($row.Index)" -Action @{ state = $true } -Label $row.NameText.Text
            Refresh-Flyout
        })

        $toggle.add_Unchecked({
            param($sender, $e)
            $row = $sender.Tag
            if (-not $row -or $row.Updating) { return }
            # Keep switch visually ON until the user confirms turning the socket off.
            $row.Updating = $true
            $row.Toggle.IsChecked = $true
            $row.Updating = $false
            $script:ConfirmPlugIndex = $row.Index
            $ConfirmText.Text = "Turn off $($row.NameText.Text)?"
            $ConfirmBar.Visibility = [System.Windows.Visibility]::Visible
        })

        [void]$PlugsHost.Children.Add($container)
        $script:PlugRows += $rowState
    }
}

function Refresh-Flyout {
    $info = Get-DashboardTarget
    $script:ActiveBaseUrl = $info.Url
    $st = $info.State

    if ($null -eq $st) {
        $HeaderSummary.Text = "Server unavailable"
        $TotalWattsText.Text = "— W"
        $OfflineText.Text = "Dashboard offline at $($info.Url). Start Docker or server.py."
        $OfflineBanner.Visibility = [System.Windows.Visibility]::Visible
        $AllOnBtn.IsEnabled = $false
        $AllOffBtn.IsEnabled = $false
        foreach ($r in $script:LightRows) {
            $r.Updating = $true
            $r.Toggle.IsEnabled = $false
            $r.Slider.IsEnabled = $false
            $r.StatusText.Text = "Unavailable"
            $r.Updating = $false
        }
        $script:AcOnline = $false
        $script:AcUpdating = $true
        $AcPowerToggle.IsEnabled = $false
        $AcStatusText.Text = "Unavailable"
        $AcStatusText.Foreground = $muteBrush
        $AcTempDownBtn.IsEnabled = $false
        $AcTempUpBtn.IsEnabled = $false
        $AcDialCanvas.IsEnabled = $false
        foreach ($btn in $script:AcTonnageButtons) { $btn.IsEnabled = $false }
        $script:AcUpdating = $false
        foreach ($r in $script:PlugRows) {
            $r.Updating = $true
            $r.Toggle.IsEnabled = $false
            $r.StatusText.Text = "Unavailable"
            $r.WattsText.Text = "— W"
            $r.Updating = $false
        }
        $MeterStatusText.Text = "Unavailable"
        $MeterWattsText.Text = "— W"
        return
    }

    if ($OfflineText.Text -like "Dashboard offline*") {
        $OfflineBanner.Visibility = [System.Windows.Visibility]::Collapsed
    }

    $lights = @($st.lights)
    $plugs = if ($null -ne $st.plugs) { @($st.plugs) } elseif ($null -ne $st.plug -and $st.plug.name) { @($st.plug) } else { @() }
    $sig = (($lights | ForEach-Object { "$($_.id):$($_.name)" }) -join ",") + "|" + (($plugs | ForEach-Object { "$($_.id):$($_.name)" }) -join ",")

    if ($sig -ne $script:DeviceSignature) {
        $script:DeviceSignature = $sig
        Build-LightRows -Lights $lights
        Build-PlugRows -Plugs $plugs
        $LightsCard.Visibility = if ($lights.Count -gt 0) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
        $PlugsCard.Visibility  = if ($plugs.Count -gt 0) { [System.Windows.Visibility]::Visible } else { [System.Windows.Visibility]::Collapsed }
    }

    $anyLightOnline = $false
    $lightsOnCount = 0
    for ($i = 0; $i -lt $lights.Count; $i++) {
        $l = $lights[$i]
        $r = $script:LightRows[$i]
        $online = ($l.online -eq $true)
        $isOn = $online -and ($l.state -eq $true)
        if ($online) { $anyLightOnline = $true }
        if ($isOn) { $lightsOnCount++ }

        $r.Updating = $true
        $r.NameText.Text = [string]$l.name
        $r.Toggle.IsEnabled = $online
        $r.Toggle.IsChecked = $isOn

        if (-not $online) {
            $r.StatusText.Text = "Offline"
            $r.StatusText.Foreground = $muteBrush
            $r.SliderWrap.Visibility = [System.Windows.Visibility]::Collapsed
        } elseif ($isOn) {
            $r.StatusText.Text = if ($null -ne $l.dimming) { "Online · $([int]$l.dimming)%" } else { "Online" }
            $r.StatusText.Foreground = $leafBrush
            $r.SliderWrap.Visibility = [System.Windows.Visibility]::Visible
            $r.Slider.IsEnabled = $true
            if ($script:DraggingLightId -ne $r.Id -and -not $script:PendingBrightness.ContainsKey($r.Id)) {
                $dim = if ($null -ne $l.dimming) { [Math]::Max(10, [Math]::Min(100, [int]$l.dimming)) } else { 100 }
                $r.Slider.Value = $dim
                $r.PctText.Text = "$dim%"
            }
        } else {
            $r.StatusText.Text = "Off"
            $r.StatusText.Foreground = $muteBrush
            $r.SliderWrap.Visibility = [System.Windows.Visibility]::Collapsed
        }
        $r.Updating = $false
    }
    $AllOnBtn.IsEnabled = $anyLightOnline
    $AllOffBtn.IsEnabled = $anyLightOnline

    if ($null -eq $st.ac) {
        $AcCard.Visibility = [System.Windows.Visibility]::Collapsed
        $script:AcOnline = $false
    } else {
        $AcCard.Visibility = [System.Windows.Visibility]::Visible
        $AcNameText.Text = if ($st.ac.name) { [string]$st.ac.name } else { "Voltas AC" }
        if ($st.ac.configured -ne $true) {
            $script:AcOnline = $false
            $script:AcPower = $false
            $script:AcUpdating = $true
            $AcPowerToggle.IsEnabled = $false
            $AcPowerToggle.IsChecked = $false
            $script:AcUpdating = $false
            $AcStatusText.Text = "Setup needed"
            $AcStatusText.Foreground = $muteBrush
            $AcControlsHost.Visibility = [System.Windows.Visibility]::Collapsed
        } else {
            $AcControlsHost.Visibility = [System.Windows.Visibility]::Visible
            $acOnline = ($st.ac.online -eq $true)
            $acOn = $acOnline -and ($st.ac.power -eq $true)
            $script:AcOnline = $acOnline
            $script:AcPower = $acOn

            $script:AcUpdating = $true
            $AcPowerToggle.IsEnabled = $acOnline
            $AcPowerToggle.IsChecked = $acOn
            $script:AcUpdating = $false

            if (-not $acOnline) {
                $AcStatusText.Text = "Offline"
                $AcStatusText.Foreground = $muteBrush
            } elseif ($acOn) {
                $parts = @("Online")
                if ($st.ac.mode) { $parts += [string]$st.ac.mode }
                if ($st.ac.capacity -and ([string]$st.ac.capacity -ne "Off")) { $parts += "$($st.ac.capacity)T" }
                $AcStatusText.Text = ($parts -join " · ")
                $AcStatusText.Foreground = $leafBrush
            } else {
                $AcStatusText.Text = "Off"
                $AcStatusText.Foreground = $muteBrush
            }

            $AcRoomText.Text = if ($null -ne $st.ac.room_temp) { "Room $($st.ac.room_temp)°C" } else { "Room —°C" }

            if (-not $script:DraggingAcTemp -and $null -eq $script:PendingAcTemp) {
                $t = if ($null -ne $st.ac.temp) { [int]$st.ac.temp } else { 24 }
                $script:AcTemp = [Math]::Max(16, [Math]::Min(30, $t))
                Update-AcDialVisual -Temp $script:AcTemp -IsOn $acOn
            } else {
                Update-AcDialVisual -Temp $script:AcTemp -IsOn $acOn
            }

            $AcDialCanvas.IsEnabled = $acOnline
            $AcTempDownBtn.IsEnabled = $acOnline -and ($script:AcTemp -gt 16)
            $AcTempUpBtn.IsEnabled = $acOnline -and ($script:AcTemp -lt 30)

            $curCap = if ($null -ne $st.ac.capacity) { [string]$st.ac.capacity } else { "" }
            foreach ($btn in $script:AcTonnageButtons) {
                $btn.IsEnabled = $acOnline
                $isActive = $acOnline -and ($curCap -eq [string]$btn.Tag)
                $btn.Background = if ($isActive) { $tonActiveBg } else { $tonIdleBg }
                $btn.BorderBrush = if ($isActive) { $leafBrush } else { $lineBrush }
                $btn.Foreground = if ($isActive) { $inkBrush } else { $muteBrush }
            }
        }
    }

    $totalWatts = 0.0
    $reportingCount = 0
    $totalPowerDevices = $plugs.Count + $(if ($null -ne $st.meter -and $st.meter.name) { 1 } else { 0 })

    for ($i = 0; $i -lt $plugs.Count; $i++) {
        $p = $plugs[$i]
        $r = $script:PlugRows[$i]
        $name = if ($p.name) { [string]$p.name } else { "Smart Socket $($i + 1)" }
        $online = ($p.online -eq $true)
        $isOn = $online -and ($p.on -eq $true)

        $r.Updating = $true
        $r.NameText.Text = $name
        $r.Toggle.IsEnabled = $online -and ($null -ne $p.on)
        $r.Toggle.IsChecked = $isOn

        if (-not $online) {
            $r.StatusText.Text = "Offline"
            $r.StatusText.Foreground = $muteBrush
            $r.WattsText.Text = "— W"
        } elseif ($isOn) {
            $cd = if ($null -ne $p.countdown -and [int]$p.countdown -gt 0) { Format-ShortCountdown -Secs ([int]$p.countdown) } else { "" }
            $r.StatusText.Text = if ($cd) { "Online · $cd" } else { "Online" }
            $r.StatusText.Foreground = $leafBrush
            if ($null -ne $p.power) {
                $w = [double]$p.power
                $totalWatts += $w
                $reportingCount++
                $r.WattsText.Text = "$([Math]::Round($w)) W"
            } else {
                $r.WattsText.Text = "— W"
            }
        } else {
            $r.StatusText.Text = "Off"
            $r.StatusText.Foreground = $muteBrush
            if ($null -ne $p.power) {
                $w = [double]$p.power
                $totalWatts += $w
                $reportingCount++
                $r.WattsText.Text = "$([Math]::Round($w)) W"
            } else {
                $r.WattsText.Text = "0 W"
            }
        }
        $r.Updating = $false
    }

    if ($null -ne $st.meter -and $st.meter.name) {
        $MeterCard.Visibility = [System.Windows.Visibility]::Visible
        $MeterNameText.Text = [string]$st.meter.name
        $mOnline = ($st.meter.online -eq $true)
        if (-not $mOnline) {
            $MeterStatusText.Text = "Offline"
            $MeterStatusText.Foreground = $muteBrush
            $MeterWattsText.Text = "— W"
        } elseif ($null -ne $st.meter.power) {
            $mw = [double]$st.meter.power
            $totalWatts += $mw
            $reportingCount++
            $MeterStatusText.Text = "Online · click to view details"
            $MeterStatusText.Foreground = $leafBrush
            $MeterWattsText.Text = "$([Math]::Round($mw)) W"
        } else {
            $MeterStatusText.Text = "Waiting for reading"
            $MeterStatusText.Foreground = $muteBrush
            $MeterWattsText.Text = "— W"
        }
    } else {
        $MeterCard.Visibility = [System.Windows.Visibility]::Collapsed
    }

    $TotalWattsText.Text = if ($reportingCount -gt 0) { "$([Math]::Round($totalWatts)) W" } else { "— W" }
    $HeaderSummary.Text = "$reportingCount of $totalPowerDevices reporting · $lightsOnCount $(if ($lightsOnCount -eq 1) { 'light' } else { 'lights' }) on"
    Update-GeyserAlert -State $st
}

$pollTimer = New-Object System.Windows.Threading.DispatcherTimer
$pollTimer.Interval = [TimeSpan]::FromSeconds(2)
$pollTimer.add_Tick({
    if ($window.IsVisible) {
        Refresh-Flyout
    }
})

function Position-Flyout {
    $wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $source = [System.Windows.PresentationSource]::FromVisual($window)
    $scaleX = 1.0
    $scaleY = 1.0
    if ($null -ne $source -and $null -ne $source.CompositionTarget) {
        $m = $source.CompositionTarget.TransformFromDevice
        $scaleX = $m.M11
        $scaleY = $m.M22
    }
    $rightDip  = $wa.Right * $scaleX
    $bottomDip = $wa.Bottom * $scaleY
    $window.Left = [Math]::Max(8, $rightDip - $window.ActualWidth - 12)
    $window.Top  = [Math]::Max(8, $bottomDip - $window.ActualHeight - 12)
}

function Show-Flyout {
    $ConfirmBar.Visibility = [System.Windows.Visibility]::Collapsed
    Refresh-Flyout
    $window.Opacity = 0
    $window.Show()
    $window.UpdateLayout()
    Position-Flyout
    $window.Opacity = 1
    $window.Activate() | Out-Null
    $pollTimer.Start()
}

function Hide-Flyout {
    $pollTimer.Stop()
    $ConfirmBar.Visibility = [System.Windows.Visibility]::Collapsed
    $script:LastHiddenAt = [DateTime]::UtcNow
    $window.Hide()
}

$OpenAppBtn.add_Click({
    Hide-Flyout
    Open-Dashboard
})

$AllOnBtn.add_Click({
    $null = Send-Control -Target "lights" -Action @{ state = $true } -Label "All Lights"
    Refresh-Flyout
})

$AllOffBtn.add_Click({
    $null = Send-Control -Target "lights" -Action @{ state = $false } -Label "All Lights"
    Refresh-Flyout
})

$acToggleHandler = {
    param($sender, $e)
    if ($script:AcUpdating) { return }
    $wantOn = ($AcPowerToggle.IsChecked -eq $true)
    $null = Send-Control -Target "ac" -Action @{ power = $wantOn } -Label "AC"
    Refresh-Flyout
}
$AcPowerToggle.add_Checked($acToggleHandler)
$AcPowerToggle.add_Unchecked($acToggleHandler)

$AcDialCanvas.add_MouseLeftButtonDown({
    param($sender, $e)
    if (-not $script:AcOnline) { return }
    $script:DraggingAcTemp = $true
    [void]$AcDialCanvas.CaptureMouse()
    $t = Get-TempFromPoint -Point $e.GetPosition($AcDialCanvas)
    $script:AcTemp = $t
    $script:PendingAcTemp = $t
    Update-AcDialVisual -Temp $t -IsOn $script:AcPower
    $AcTempDownBtn.IsEnabled = ($t -gt 16)
    $AcTempUpBtn.IsEnabled = ($t -lt 30)
})

$AcDialCanvas.add_MouseMove({
    param($sender, $e)
    if (-not $script:DraggingAcTemp) { return }
    $t = Get-TempFromPoint -Point $e.GetPosition($AcDialCanvas)
    if ($t -ne $script:AcTemp) {
        $script:AcTemp = $t
        $script:PendingAcTemp = $t
        Update-AcDialVisual -Temp $t -IsOn $script:AcPower
        $AcTempDownBtn.IsEnabled = ($t -gt 16)
        $AcTempUpBtn.IsEnabled = ($t -lt 30)
    }
})

$AcDialCanvas.add_MouseLeftButtonUp({
    param($sender, $e)
    if (-not $script:DraggingAcTemp) { return }
    $script:DraggingAcTemp = $false
    $AcDialCanvas.ReleaseMouseCapture()
    Flush-AcTemp
})

$AcDialCanvas.add_LostMouseCapture({
    param($sender, $e)
    if ($script:DraggingAcTemp) {
        $script:DraggingAcTemp = $false
        Flush-AcTemp
    }
})

$AcTempDownBtn.add_Click({
    if (-not $script:AcOnline) { return }
    $t = [Math]::Max(16, $script:AcTemp - 1)
    if ($t -eq $script:AcTemp) { return }
    $script:AcTemp = $t
    $script:PendingAcTemp = $t
    Update-AcDialVisual -Temp $t -IsOn $script:AcPower
    $AcTempDownBtn.IsEnabled = ($t -gt 16)
    $AcTempUpBtn.IsEnabled = ($t -lt 30)
    $acTempTimer.Stop()
    $acTempTimer.Start()
})

$AcTempUpBtn.add_Click({
    if (-not $script:AcOnline) { return }
    $t = [Math]::Min(30, $script:AcTemp + 1)
    if ($t -eq $script:AcTemp) { return }
    $script:AcTemp = $t
    $script:PendingAcTemp = $t
    Update-AcDialVisual -Temp $t -IsOn $script:AcPower
    $AcTempDownBtn.IsEnabled = ($t -gt 16)
    $AcTempUpBtn.IsEnabled = ($t -lt 30)
    $acTempTimer.Stop()
    $acTempTimer.Start()
})

$window.add_SizeChanged({
    if ($window.IsVisible) {
        Position-Flyout
    }
})

$ConfirmCancelBtn.add_Click({
    $ConfirmBar.Visibility = [System.Windows.Visibility]::Collapsed
    $script:ConfirmPlugIndex = $null
})

$ConfirmOffBtn.add_Click({
    $idx = $script:ConfirmPlugIndex
    $ConfirmBar.Visibility = [System.Windows.Visibility]::Collapsed
    $script:ConfirmPlugIndex = $null
    if ($null -ne $idx) {
        $null = Send-Control -Target "plug:$idx" -Action @{ state = $false } -Label "Socket"
        Refresh-Flyout
    }
})

$MeterCard.add_MouseLeftButtonUp({
    Hide-Flyout
    Open-Dashboard -Hash "#meter"
})

$window.add_Deactivated({
    if ($window.IsVisible) {
        Hide-Flyout
    }
})

$window.add_PreviewKeyDown({
    param($sender, $e)
    if ($e.Key -eq [System.Windows.Input.Key]::Escape) {
        Hide-Flyout
    }
})

$trayIconGraphic = New-SmartHomeIcon
$notifyIcon = New-Object System.Windows.Forms.NotifyIcon
$notifyIcon.Icon = $trayIconGraphic
$notifyIcon.Text = "SmartHome Dashboard"
$notifyIcon.Visible = $true

$trayMenu = New-Object System.Windows.Forms.ContextMenuStrip
$openMenuItem = New-Object System.Windows.Forms.ToolStripMenuItem("Open SmartHome")
$openMenuItem.Font = New-Object System.Drawing.Font($openMenuItem.Font, [System.Drawing.FontStyle]::Bold)
$openMenuItem.add_Click({ Open-Dashboard })
[void]$trayMenu.Items.Add($openMenuItem)

$wpfApp = [System.Windows.Application]::Current
if ($null -eq $wpfApp) {
    $wpfApp = New-Object System.Windows.Application
}
$wpfApp.ShutdownMode = [System.Windows.ShutdownMode]::OnExplicitShutdown
$wpfApp.add_DispatcherUnhandledException({
    param($s, $e)
    $e.Handled = $true
    $OfflineText.Text = "Tray error: $($e.Exception.Message)"
    $OfflineBanner.Visibility = [System.Windows.Visibility]::Visible
})

$exitMenuItem = New-Object System.Windows.Forms.ToolStripMenuItem("Exit")
$exitMenuItem.add_Click({
    $pollTimer.Stop()
    $geyserWatchTimer.Stop()
    $brightnessTimer.Stop()
    $acTempTimer.Stop()
    $notifyIcon.Visible = $false
    $wpfApp.Shutdown()
})
[void]$trayMenu.Items.Add($exitMenuItem)
$notifyIcon.ContextMenuStrip = $trayMenu

$notifyIcon.add_BalloonTipClicked({
    if (-not $window.IsVisible) {
        Show-Flyout
    } else {
        $window.Activate() | Out-Null
    }
})

$notifyIcon.add_MouseUp({
    if ($_.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
        if ($window.IsVisible) {
            Hide-Flyout
        } elseif (([DateTime]::UtcNow - $script:LastHiddenAt).TotalMilliseconds -gt 250) {
            Show-Flyout
        }
    }
})

$geyserWatchTimer = New-Object System.Windows.Threading.DispatcherTimer
$geyserWatchTimer.Interval = [TimeSpan]::FromSeconds(15)
$geyserWatchTimer.add_Tick({
    if (-not $window.IsVisible) {
        $info = Get-DashboardTarget
        if ($null -ne $info.State) {
            Update-GeyserAlert -State $info.State
        }
    }
})
$geyserWatchTimer.Start()

try {
    $null = $wpfApp.Run()
} finally {
    $pollTimer.Stop()
    $geyserWatchTimer.Stop()
    $brightnessTimer.Stop()
    $acTempTimer.Stop()
    $notifyIcon.Visible = $false
    $notifyIcon.Dispose()
    $trayMenu.Dispose()
    if ($trayIconGraphic) { $trayIconGraphic.Dispose() }
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
