$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$toolRoot = Join-Path $project '.sdk'
$env:ANDROID_HOME = Join-Path $toolRoot 'android'
$env:ANDROID_USER_HOME = Join-Path $toolRoot 'user'
$env:ANDROID_AVD_HOME = Join-Path $env:ANDROID_USER_HOME 'avd'
$emulator = Join-Path $env:ANDROID_HOME 'emulator\emulator.exe'
if (!(Test-Path $emulator) -or !(Test-Path (Join-Path $env:ANDROID_AVD_HOME 'Zenecostura.ini'))) {
    throw 'O dispositivo virtual Zenecostura precisa estar instalado no SDK local do projeto.'
}
Start-Process -FilePath $emulator -ArgumentList @('-avd', 'Zenecostura', '-gpu', 'swiftshader', '-no-snapshot-save', '-no-audio')
