param([string]$Source = $PSScriptRoot, [switch]$Update)
$ErrorActionPreference = 'Stop'
$installed = 0
$launcher = Join-Path $env:LOCALAPPDATA 'MglReviewBridge\MglReviewLauncher.exe'
if (Get-Process -Name Revit -ErrorAction SilentlyContinue) { throw 'Close Revit before installing the bridge.' }
foreach ($year in 2021,2024,2027) {
    $assembly = Join-Path $Source "$year\MglReviewBridge.dll"
    if (!(Test-Path -LiteralPath $assembly -PathType Leaf)) { continue }
    if (!(Test-Path -LiteralPath "$env:ProgramW6432\Autodesk\Revit $year\Revit.exe")) { continue }
    $dir = Join-Path $env:APPDATA "Autodesk\Revit\Addins\$year"
    $dll = Join-Path $dir 'MglReviewBridge\MglReviewBridge.dll'
    $manifest = Join-Path $dir 'MglReviewBridge.addin'
    if (!$Update -and ((Test-Path -LiteralPath $dll) -or (Test-Path -LiteralPath $manifest))) {
        throw "Bridge $year already exists. Close Revit and run Install.ps1 -Update to replace it."
    }
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dll)) | Out-Null
    [IO.File]::Copy($assembly, $dll, $Update.IsPresent)
    $escaped = [Security.SecurityElement]::Escape($dll)
    $xml = @"
<?xml version="1.0" encoding="utf-8"?>
<RevitAddIns>
  <AddIn Type="Application">
    <Name>MGL Review Live Bridge</Name>
    <Assembly>$escaped</Assembly>
    <AddInId>A98AD367-C496-4042-91D9-427C042E9DE1</AddInId>
    <FullClassName>MglReviewBridge.Bridge</FullClassName>
    <VendorId>MGLE</VendorId>
    <VendorDescription>MGL E&amp;C</VendorDescription>
  </AddIn>
</RevitAddIns>
"@
    [IO.File]::WriteAllText($manifest,$xml,[Text.UTF8Encoding]::new($false))
    if ((Get-FileHash -LiteralPath $assembly).Hash -ne (Get-FileHash -LiteralPath $dll).Hash -or
        ([xml][IO.File]::ReadAllText($manifest)).RevitAddIns.AddIn.Assembly -ne $dll) { throw 'Add-in verification failed' }
    if (!$installed) {
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($launcher)) | Out-Null
        [IO.File]::Copy((Join-Path $Source 'MglReviewLauncher.exe'), $launcher, $true)
    }
    # No %1 substitution. Only an installed version number is passed to the launcher.
    $protocol = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("Software\Classes\mglreview-revit-$year")
    try {
        $protocol.SetValue('', "URL:MGL Review Revit $year")
        $protocol.SetValue('URL Protocol', '')
        $command = $protocol.CreateSubKey('shell\open\command')
        try {
            $value = '"' + $launcher + '" ' + $year
            $command.SetValue('', $value)
            if ($command.GetValue('') -ne $value) { throw 'Protocol verification failed' }
        } finally { $command.Dispose() }
    } finally { $protocol.Dispose() }
    Write-Output "Verified MGL Review Live Bridge and launch protocol for Revit $year. It loads on the next start."
    $installed++
}
if (!$installed) { throw 'No matching Revit 2021, 2024 or 2027 installation was found.' }
