param([int]$PgPort = 55432, [Parameter(Mandatory)][string]$Task, [string]$SecretsDir = $env:DESK_SECRETS_DIR)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. "$PSScriptRoot/secrets.ps1"
Import-DeskEnvironment (Get-DeskSecretsDir $SecretsDir)
$env:PUBLIC_ORIGIN = "https://sentineldesk.localhost:$($env:DESK_PORT)"
$env:DATABASE_URL = Get-DeskDatabaseUrl $env:DESK_DATABASE APP $PgPort 8
$env:MIGRATION_DATABASE_URL = Get-DeskDatabaseUrl $env:DESK_DATABASE MIGRATE $PgPort 3
$env:TEST_DATABASE_URL = Get-DeskDatabaseUrl sentineldesk_test APP $PgPort 8
$env:TEST_MIGRATION_DATABASE_URL = Get-DeskDatabaseUrl sentineldesk_test MIGRATE $PgPort 3
function Invoke-VerifiedBrowserTests {
    $certPath = Join-Path $env:DESK_TLS_DIR 'server.crt'
    $env:NODE_EXTRA_CA_CERTS = $certPath
    if (!$IsWindows) {
        npm run test:browser
        return
    }
    $cert = [Security.Cryptography.X509Certificates.X509Certificate2]::CreateFromPem((Get-Content -Raw -LiteralPath $certPath))
    if ($cert.GetNameInfo('DnsName', $false) -ne 'sentineldesk.localhost') {
        $cert.Dispose()
        throw 'Тестам нужен сертификат локального имени SentinelDesk.'
    }
    $store = [Security.Cryptography.X509Certificates.X509Store]::new('Root', 'CurrentUser')
    $added = $false
    try {
        $store.Open('ReadWrite')
        if (!$store.Certificates.Find('FindByThumbprint', $cert.Thumbprint, $false).Count) {
            $store.Add($cert)
            $added = $true
        }
        npm run test:browser
    } finally {
        if ($added) { $store.Remove($cert) }
        $store.Dispose()
        $cert.Dispose()
    }
}
Push-Location $root
try {
    switch ($Task) {
        'admin' { & node dist/backend/src/cli.js admin }
        'invite' { & node dist/backend/src/cli.js invite }
        'seed' { & node dist/backend/src/cli.js demo }
        'reset' { & node dist/backend/src/cli.js demo --reset }
        'rekey-totp' { & node dist/backend/src/cli.js rekey-totp }
        'test' { npm test }
        'transport' { & node ops/check-transport.mjs }
        'proxy-unavailable' { & node ops/check-transport.mjs --expect-unavailable }
        'auth-test' { npm test -- -t 'этап 2' }
        'tickets-test' { npm test -- -t 'этап 3' }
        'admin-test' { npm test -- -t 'этап 4' }
        'browser' { Invoke-VerifiedBrowserTests }
        default { throw "Неизвестная задача: $Task" }
    }
    exit $LASTEXITCODE
} finally { Pop-Location }
