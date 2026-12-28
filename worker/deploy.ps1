[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    function Invoke-Wrangler([string[]]$Arguments) {
        & npx.cmd --no-install wrangler @Arguments
        if ($LASTEXITCODE) { throw "Falha no Wrangler ($LASTEXITCODE)." }
    }

    $configFile = 'wrangler.production.json'
    if (Test-Path $configFile) {
        $id = (Get-Content -Raw -LiteralPath $configFile | ConvertFrom-Json).d1_databases[0].database_id
    } else {
        $databases = (Invoke-Wrangler @('d1', 'list', '--json') | Out-String) | ConvertFrom-Json
        $database = $databases | Where-Object { $_.name -eq 'zenecostura' } | Select-Object -First 1
        if (!$database) {
            Invoke-Wrangler @('d1', 'create', 'zenecostura', '--update-config=false')
            $databases = (Invoke-Wrangler @('d1', 'list', '--json') | Out-String) | ConvertFrom-Json
            $database = $databases | Where-Object { $_.name -eq 'zenecostura' } | Select-Object -First 1
        }
        $id = $database.uuid
    }
    if (!$id) { throw 'O Wrangler não retornou o ID do D1 zenecostura.' }
    $config = Get-Content -Raw wrangler.jsonc | ConvertFrom-Json
    $config.d1_databases[0].database_id = $id
    $config | ConvertTo-Json -Depth 8 | Set-Content -Encoding utf8 -LiteralPath $configFile

    $secretsFile = '.secrets.production.json'
    if (!(Test-Path $secretsFile)) {
        [ordered]@{
            APP_TOKEN = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
            ALEXA_TOKEN = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
        } | ConvertTo-Json | Set-Content -Encoding utf8 -LiteralPath $secretsFile
    }

    Invoke-Wrangler @('d1', 'migrations', 'apply', 'DB', '--remote', '--config', $configFile)
    Invoke-Wrangler @('deploy', '--config', $configFile, '--secrets-file', $secretsFile)
} finally {
    Pop-Location
}
