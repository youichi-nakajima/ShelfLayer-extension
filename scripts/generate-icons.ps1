param(
  [string]$OutDir = (Join-Path (Split-Path -Parent $PSScriptRoot) "icons")
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

if (-not (Test-Path $OutDir)) {
  New-Item -ItemType Directory -Path $OutDir | Out-Null
}

function New-RoundedRectPath {
  param(
    [float]$X,
    [float]$Y,
    [float]$Width,
    [float]$Height,
    [float]$Radius
  )
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $Radius * 2.0
  $path.AddArc($X, $Y, $d, $d, 180, 90)
  $path.AddArc($X + $Width - $d, $Y, $d, $d, 270, 90)
  $path.AddArc($X + $Width - $d, $Y + $Height - $d, $d, $d, 0, 90)
  $path.AddArc($X, $Y + $Height - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function Draw-MasterIcon {
  param([int]$MasterSize = 512)

  $bmp = New-Object System.Drawing.Bitmap($MasterSize, $MasterSize, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.Clear([System.Drawing.Color]::Transparent)

  # 背景角丸スクエア (#1e3a8a -> #2563eb)
  $bgRect = New-Object System.Drawing.RectangleF(16, 16, 480, 480)
  $bgPath = New-RoundedRectPath -X 16 -Y 16 -Width 480 -Height 480 -Radius 108
  $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    [System.Drawing.PointF]::new(16, 16),
    [System.Drawing.PointF]::new(496, 496),
    [System.Drawing.ColorTranslator]::FromHtml("#1e3a8a"),
    [System.Drawing.ColorTranslator]::FromHtml("#2563eb")
  )
  $g.FillPath($bgBrush, $bgPath)

  # 右上のしおりリボン (#fcd34d -> #f59e0b)
  $bookmarkPath = New-Object System.Drawing.Drawing2D.GraphicsPath
  $pts = [System.Drawing.PointF[]]@(
    [System.Drawing.PointF]::new(340, 60),
    [System.Drawing.PointF]::new(420, 60),
    [System.Drawing.PointF]::new(420, 228),
    [System.Drawing.PointF]::new(380, 194),
    [System.Drawing.PointF]::new(340, 228)
  )
  $bookmarkPath.AddPolygon($pts)
  $bookmarkBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    [System.Drawing.PointF]::new(380, 60),
    [System.Drawing.PointF]::new(380, 228),
    [System.Drawing.ColorTranslator]::FromHtml("#fcd34d"),
    [System.Drawing.ColorTranslator]::FromHtml("#f59e0b")
  )
  $g.FillPath($bookmarkBrush, $bookmarkPath)

  # 3層の棚板・本レイヤー
  $layers = @(
    @{ X = 92; Y = 336; W = 328; H = 68; R = 22; Color = "#93c5fd" },
    @{ X = 92; Y = 244; W = 292; H = 68; R = 22; Color = "#dbeafe" },
    @{ X = 92; Y = 152; W = 224; H = 68; R = 22; Color = "#ffffff" }
  )

  foreach ($layer in $layers) {
    $p = New-RoundedRectPath -X $layer.X -Y $layer.Y -Width $layer.W -Height $layer.H -Radius $layer.R
    $b = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml($layer.Color))
    $g.FillPath($b, $p)
    $b.Dispose()
    $p.Dispose()
  }

  $bookmarkBrush.Dispose()
  $bookmarkPath.Dispose()
  $bgBrush.Dispose()
  $bgPath.Dispose()
  $g.Dispose()

  return $bmp
}

$master = Draw-MasterIcon -MasterSize 512
try {
  foreach ($size in @(16, 32, 48, 128)) {
    $resized = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $rg = [System.Drawing.Graphics]::FromImage($resized)
    $rg.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $rg.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $rg.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $rg.Clear([System.Drawing.Color]::Transparent)
    $rg.DrawImage($master, 0, 0, $size, $size)
    $rg.Dispose()

    $outPath = Join-Path $OutDir "icon-$size.png"
    $resized.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $resized.Dispose()
    Write-Output "Generated: $outPath ($size x $size)"
  }
} finally {
  $master.Dispose()
}
