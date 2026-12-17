param([string]$Dist = (Join-Path $PSScriptRoot '..\cloud\dist'))
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot 'package'
$target = Join-Path $Dist 'api\revit'
[IO.Directory]::CreateDirectory($target) | Out-Null
foreach ($year in 2021,2024,2027) {
    dotnet build (Join-Path $PSScriptRoot 'MglReview.csproj') -c Release "-p:RevitYear=$year" -p:NuGetAudit=false --nologo
    if ($LASTEXITCODE -ne 0) { throw "Revit $year build failed" }
    $framework = if ($year -eq 2027) { 'net10.0-windows' } else { 'net48' }
    $folder = Join-Path $root $year
    [IO.Directory]::CreateDirectory($folder) | Out-Null
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot "bin\$year\$framework\MglReviewBridge.dll") -Destination $folder
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Install.ps1') -Destination $root
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /platform:x64 "/out:$root\MglReviewLauncher.exe" "$PSScriptRoot\Launcher.cs"
if ($LASTEXITCODE -ne 0) { throw 'Launcher build failed' }
$archive = Join-Path $PSScriptRoot 'MglReviewBridge.zip'
Compress-Archive -LiteralPath @("$root\Install.ps1","$root\MglReviewLauncher.exe","$root\2021","$root\2024","$root\2027") -DestinationPath $archive -Force
Copy-Item -LiteralPath $archive -Destination $target
Get-FileHash -LiteralPath $archive
