[CmdletBinding()]
param([switch]$Emulator)

$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$tools = Join-Path $project '.sdk'
$sdk = $env:ANDROID_HOME
if (!$sdk) { $sdk = Join-Path $tools 'android' }
$jdk = $env:JAVA_HOME
if (!$jdk -or !(Test-Path (Join-Path $jdk 'bin\javac.exe'))) {
    $jdk = (Get-ChildItem $tools -Directory -Filter 'jdk-*' | Select-Object -First 1).FullName
}
if (!$jdk) { throw 'Configure JAVA_HOME para um JDK 17 ou 21.' }
$env:JAVA_HOME = $jdk
$buildTools = Join-Path $sdk 'build-tools\35.0.0'
$platform = Join-Path $sdk 'platforms\android-35\android.jar'
$variant = if ($Emulator) { 'emulador' } else { 'android' }
$output = Join-Path $project "build\$variant"
$classes = Join-Path $output 'classes'
New-Item -ItemType Directory -Force $classes | Out-Null

function Invoke-BuildTool([string]$Tool, [string[]]$Arguments) {
    & $Tool @Arguments
    if ($LASTEXITCODE) { throw "Falha no comando $Tool ($LASTEXITCODE)." }
}

$manifest = Join-Path $PSScriptRoot 'AndroidManifest.xml'
if ($Emulator) {
    $manifest = Join-Path $output 'AndroidManifest.xml'
    (Get-Content -Raw (Join-Path $PSScriptRoot 'AndroidManifest.xml')).Replace('<application ', '<application android:usesCleartextTraffic="true" ') |
        Set-Content -Encoding utf8 -LiteralPath $manifest
}

$resources = Join-Path $output 'resources.zip'
$unsignedResources = Join-Path $output 'resources.apk'
$classesJar = Join-Path $output 'classes.jar'
$unsigned = Join-Path $output 'unsigned.apk'
$aligned = Join-Path $output 'aligned.apk'
$apk = Join-Path $output "Zenecostura-$variant.apk"
$keystore = Join-Path $tools 'debug.keystore'

Invoke-BuildTool (Join-Path $buildTools 'aapt2.exe') @('compile', '--dir', (Join-Path $PSScriptRoot 'res'), '-o', $resources)
Invoke-BuildTool (Join-Path $buildTools 'aapt2.exe') @('link', '-I', $platform, '--manifest', $manifest, '-o', $unsignedResources, $resources)
$sources = @(Get-ChildItem (Join-Path $PSScriptRoot 'src') -Recurse -File -Filter '*.java' | ForEach-Object FullName)
Invoke-BuildTool (Join-Path $jdk 'bin\javac.exe') (@('--release', '8', '-encoding', 'UTF-8', '-cp', $platform, '-d', $classes) + $sources)
Invoke-BuildTool (Join-Path $jdk 'bin\jar.exe') @('--create', '--file', $classesJar, '-C', $classes, '.')
Invoke-BuildTool (Join-Path $buildTools 'd8.bat') @('--lib', $platform, '--min-api', '26', '--output', $output, $classesJar)
Copy-Item -LiteralPath $unsignedResources -Destination $unsigned -Force
Invoke-BuildTool (Join-Path $jdk 'bin\jar.exe') @('--update', '--file', $unsigned, '-C', $output, 'classes.dex')
Invoke-BuildTool (Join-Path $buildTools 'zipalign.exe') @('-f', '4', $unsigned, $aligned)
if (!(Test-Path $keystore)) {
    New-Item -ItemType Directory -Force $tools | Out-Null
    Invoke-BuildTool (Join-Path $jdk 'bin\keytool.exe') @('-genkeypair', '-keystore', $keystore,
        '-storepass', 'android', '-keypass', 'android', '-alias', 'androiddebugkey', '-keyalg', 'RSA',
        '-keysize', '2048', '-validity', '10000', '-dname', 'CN=Zenecostura Development')
}
Invoke-BuildTool (Join-Path $buildTools 'apksigner.bat') @('sign', '--ks', $keystore, '--ks-pass', 'pass:android', '--out', $apk, $aligned)
Invoke-BuildTool (Join-Path $buildTools 'apksigner.bat') @('verify', $apk)
Get-Item -LiteralPath $apk | Select-Object FullName, Length
